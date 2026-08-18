}
import { app, crashReporter, BrowserWindow, WebContents } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";
import log from "electron-log/main";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";
import { getLastMetricsSnapshot } from "./processMetrics";
import {
  uploadCrashDump,
  isS3UploadInitialized,
  type UploadContext,
  type UploadOwnerContext,
} from "./s3UploadService";

const getIapConfigUrl = (): string | undefined => {
  try {
    const mainModule = require("../main") as {
      getIapConfig?: () => { url?: string } | null;
    };
    return mainModule.getIapConfig?.()?.url;
  } catch {
    return undefined;
  }
};

let crashReportingInitialized = false;
let sidecarPath: string | null = null;
let uploadedDumps: Set<string> = new Set();

// Records WHICH exam session owns crash dumps produced from now until a clean
// exam end. Written at exam start, deleted at clean exam end. Because it is only
// deleted on a graceful finish, after a crash/hard-kill it survives to the next
// launch and identifies the crashed session — so its dumps are attributed to
// that session, never to the next candidate on a shared machine. This record is
// deliberately auth-free; credentials stay in memory only.
let ownerSidecarPath: string | null = null;
const OWNER_FILE = "session-owner.json";

// Guard against overlapping scans (startup backfill racing a crash-event scan).
// A scan requested while one is in flight sets rescanRequested so a follow-up
// run observes the latest disk state instead of being silently dropped.
let scanInFlight = false;
let rescanRequested = false;

/**
 * Persist the current exam session as the owner of any crash dump produced
 * until clearSessionOwner() is called. Called at exam start. Stamps the session
 * start time (to bind dumps to this session by creation time) and the live
 * tenant origin (so owner-scoped uploads use the right host when matching live
 * credentials are safely available).
 */
export function writeSessionOwner(ctx: UploadContext): void {
  if (!ownerSidecarPath) return;
  try {
    const record: UploadOwnerContext = {
      rootOrg: ctx.rootOrg,
      org: ctx.org,
      eventId: ctx.eventId,
      attemptId: ctx.attemptId,
      candidateId: ctx.candidateId,
      sessionStartTime: Date.now(),
      baseUrl: ctx.baseUrl ?? getIapConfigUrl(),
    };
    fs.writeFileSync(ownerSidecarPath, JSON.stringify(record), "utf-8");
  } catch (err) {
    log.warn("[crashHandlers] failed to write session owner:", err);
  }
}

/**
 * Drop the session-owner record. Called at clean exam end so any dump produced
 * afterwards is treated as an orphan (quarantined) rather than attributed to a
 * finished session.
 */
export function clearSessionOwner(): void {
  if (!ownerSidecarPath) return;
  try {
    if (fs.existsSync(ownerSidecarPath)) fs.unlinkSync(ownerSidecarPath);
  } catch (err) {
    log.warn("[crashHandlers] failed to clear session owner:", err);
  }
}

function readSessionOwner(): UploadOwnerContext | null {
  if (!ownerSidecarPath) return null;
  try {
    if (!fs.existsSync(ownerSidecarPath)) return null;
    const parsed = JSON.parse(
      fs.readFileSync(ownerSidecarPath, "utf-8"),
    ) as Partial<UploadOwnerContext> & { authorization?: unknown };
    if (
      parsed &&
      parsed.rootOrg &&
      parsed.org &&
      parsed.eventId &&
      parsed.attemptId &&
      parsed.candidateId
    ) {
      const record: UploadOwnerContext = {
        rootOrg: parsed.rootOrg,
        org: parsed.org,
        eventId: parsed.eventId,
        attemptId: parsed.attemptId,
        candidateId: parsed.candidateId,
        sessionStartTime: parsed.sessionStartTime,
        baseUrl: parsed.baseUrl,
      };
      if (Object.prototype.hasOwnProperty.call(parsed, "authorization")) {
        fs.writeFileSync(ownerSidecarPath, JSON.stringify(record), "utf-8");
      }
      return record;
    }
    return null;
  } catch (err) {
    log.warn("[crashHandlers] failed to read session owner:", err);
    return null;
  }
}

/**
 * Move an un-attributable (or upload-failed) dump into crashDumps/orphans/ so it
 * is preserved on disk but never uploaded under the wrong candidate and never
 * re-scanned. orphans/ is outside the scanned dirs, so the move takes it out of
 * the scan path; we also record the name in the sidecar as belt-and-suspenders.
 */
function quarantineDump(name: string, full: string): void {
  // Mark as handled FIRST so a failed physical move can never leave the dump in
  // the scan path to be re-attributed to another candidate later. Even if the
  // rename below throws (e.g. the .dmp is transiently locked by Crashpad/AV on
  // Windows), the name is already in the sidecar and will be skipped on re-scan.
  uploadedDumps.add(name);
  persistSidecar();
  try {
    const orphansDir = path.join(app.getPath("crashDumps"), "orphans");
    if (!fs.existsSync(orphansDir)) {
      fs.mkdirSync(orphansDir, { recursive: true });
    }
    fs.renameSync(full, path.join(orphansDir, name));
    log.warn("[crashHandlers] quarantined unattributed crash dump:", name);
  } catch (err) {
    log.warn(
      "[crashHandlers] could not move dump to orphans (kept out of scan path):",
      name,
      err,
    );
  }
}

function loadSidecar(): void {
  if (!sidecarPath) return;
  try {
    if (fs.existsSync(sidecarPath)) {
      const raw = fs.readFileSync(sidecarPath, "utf-8");
      const arr = JSON.parse(raw) as string[];
      uploadedDumps = new Set(Array.isArray(arr) ? arr : []);
    }
  } catch (err) {
    log.warn("[crashHandlers] failed to load sidecar:", err);
    uploadedDumps = new Set();
  }
}

function persistSidecar(): void {
  if (!sidecarPath) return;
  try {
    fs.writeFileSync(sidecarPath, JSON.stringify([...uploadedDumps]), "utf-8");
  } catch (err) {
    log.warn("[crashHandlers] failed to persist sidecar:", err);
  }
}

/**
 * Initialize crash reporting. Call once, as early as possible in the main process
 * (after app is imported, before any windows are created).
 *
 * - Starts crashReporter so native crashes (segfault, OOM kill, GPU process death,
 *   etc.) produce .dmp files in app.getPath('crashDumps').
 * - Hooks app-level child/render-process-gone events.
 * - Hooks main-process uncaught exceptions and unhandled rejections.
 */
export function initializeCrashReporting(): void {
  if (crashReportingInitialized) return;
  crashReportingInitialized = true;

  try {
    // uploadToServer: false — we ship .dmp files via the existing S3 presigned-URL
    // flow in scanAndUploadDumps() because Electron's crashReporter POSTs multipart,
    // which is not compatible with a single PUT-presigned S3 URL.
    crashReporter.start({
      productName: "Infosys Wingspan",
      companyName: "Infosys",
      uploadToServer: false,
      ignoreSystemCrashHandler: true,
    });
    log.info(
      "[crashHandlers] crashReporter started. dumps:",
      app.getPath("crashDumps"),
    );
  } catch (err) {
    log.error("[crashHandlers] crashReporter.start failed:", err);
  }

  sidecarPath = path.join(app.getPath("crashDumps"), "uploaded.json");
  ownerSidecarPath = path.join(app.getPath("crashDumps"), OWNER_FILE);
  loadSidecar();

  app.on("render-process-gone", (_event, webContents, details) => {
    const payload = buildCrashPayload(
      "render",
      details.reason,
      details.exitCode,
      webContents,
    );
    log.error("[crashHandlers] render-process-gone:", payload);

    const anomalyLogger = getAnomalyLogger();
    if (anomalyLogger.isActive()) {
      anomalyLogger.logAnomaly(AnomalyType.RENDERER_CRASH, payload);
    }

    // A renderer crash produces a .dmp without killing main. Capture the owner
    // NOW (synchronously) so that even if the exam finishes cleanly and clears
    // the owner within the next 2s, the dump is still attributed to the session
    // that produced it rather than quarantined. The delay lets Crashpad finish
    // writing the file.
    const ownerAtCrash = readSessionOwner();
    setTimeout(() => void scanAndUploadDumps(ownerAtCrash ?? undefined), 2000);
  });

  app.on("child-process-gone", (_event, details) => {
    const payload = {
      processType: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      serviceName: details.serviceName,
      name: details.name,
      lastMetrics: getLastMetricsSnapshot(),
      timestamp: new Date().toISOString(),
    };
    log.error("[crashHandlers] child-process-gone:", payload);

    const anomalyLogger = getAnomalyLogger();
    if (anomalyLogger.isActive()) {
      anomalyLogger.logAnomaly(AnomalyType.RENDERER_CRASH, payload);
    }

    // GPU/utility child crash also yields a .dmp while main survives — capture
    // the owner now and attribute it to the live session, same as the
    // renderer-crash path above.
    const ownerAtCrash = readSessionOwner();
    setTimeout(() => void scanAndUploadDumps(ownerAtCrash ?? undefined), 2000);
  });

  process.on("uncaughtException", (error) => {
    const payload = {
      name: error.name,
      message: error.message,
      stack: error.stack,
      timestamp: new Date().toISOString(),
    };
    log.error("[crashHandlers] uncaughtException:", payload);

    const anomalyLogger = getAnomalyLogger();
    if (anomalyLogger.isActive()) {
      anomalyLogger.logAnomaly(AnomalyType.MAIN_UNCAUGHT_EXCEPTION, payload);
    }
  });

  process.on("unhandledRejection", (reason) => {
    const err = reason as Error | undefined;
    const payload = {
      name: err?.name,
      message: err?.message ?? String(reason),
      stack: err?.stack,
      timestamp: new Date().toISOString(),
    };
    log.error("[crashHandlers] unhandledRejection:", payload);

    const anomalyLogger = getAnomalyLogger();
    if (anomalyLogger.isActive()) {
      anomalyLogger.logAnomaly(AnomalyType.MAIN_UNHANDLED_REJECTION, payload);
    }
  });
}

function buildCrashPayload(
  processType: string,
  reason: string,
  exitCode: number,
  webContents: WebContents | null,
): Record<string, any> {
  let lastUrl: string | undefined;
  try {
    lastUrl = webContents?.getURL();
  } catch {
    lastUrl = undefined;
  }

  return {
    processType,
    reason,
    exitCode,
    lastUrl,
    lastMetrics: getLastMetricsSnapshot(),
    timestamp: new Date().toISOString(),
  };
}

/**
 * Attach window-level crash handlers (hangs, ungraceful renderer death).
 * Returns a detach function the caller should invoke on window close.
 */
export function attachWindowCrashHandlers(win: BrowserWindow): () => void {
  let unresponsiveSince: number | null = null;

  const onUnresponsive = () => {
    unresponsiveSince = Date.now();
    log.warn("[crashHandlers] window unresponsive");

    const anomalyLogger = getAnomalyLogger();
    if (anomalyLogger.isActive()) {
      anomalyLogger.logAnomaly(AnomalyType.WINDOW_UNRESPONSIVE, {
        event: "unresponsive",
        timestamp: new Date().toISOString(),
      });
    }
  };

  const onResponsive = () => {
    const durationMs =
      unresponsiveSince !== null ? Date.now() - unresponsiveSince : null;
    unresponsiveSince = null;
    log.info("[crashHandlers] window responsive, hangDurationMs:", durationMs);

    const anomalyLogger = getAnomalyLogger();
    if (anomalyLogger.isActive()) {
      anomalyLogger.logAnomaly(AnomalyType.WINDOW_UNRESPONSIVE, {
        event: "responsive",
        hangDurationMs: durationMs,
        timestamp: new Date().toISOString(),
      });
    }
  };

  win.on("unresponsive", onUnresponsive);
  win.on("responsive", onResponsive);

  return () => {
    try {
      win.removeListener("unresponsive", onUnresponsive);
      win.removeListener("responsive", onResponsive);
    } catch {
      // window may already be destroyed
    }
  };
}

/**
 * Scan the crash-dumps directory for un-uploaded .dmp files and ship each to S3,
 * attributed to the session that OWNED it (the persisted session-owner record),
 * NOT to whatever session happens to be live. Tracks already-uploaded names in a
 * sidecar so re-runs do not re-upload.
 *
 * Attribution rules:
 *  - Owner present (live exam, or a crashed prior session whose owner survived):
 *    upload under that owner only when matching live credentials are available.
 *    Without safe credentials, or on upload failure, the dump is QUARANTINED so
 *    it can never later be re-scanned and misattributed to another candidate.
 *  - No owner (clean prior exit, or a crash outside any exam): the dump is an
 *    orphan and is QUARANTINED — never uploaded under the live/next candidate.
 *
 * Safe to call multiple times; concurrent calls are coalesced.
 */
export async function scanAndUploadDumps(
  capturedOwner?: UploadOwnerContext,
): Promise<void> {
  if (scanInFlight) {
    rescanRequested = true;
    return;
  }
  scanInFlight = true;
  try {
    // Prefer an owner captured at crash time (so a clean-finish clear racing the
    // delayed scan cannot strip attribution), else the persisted record.
    const owner = capturedOwner ?? readSessionOwner();
    const dumpsDir = app.getPath("crashDumps");
    // Crashpad nests dumps under a "reports" subdir on Windows; check both.
    const candidates = [dumpsDir, path.join(dumpsDir, "reports")];

    for (const dir of candidates) {
      if (!fs.existsSync(dir)) continue;

      let entries: string[];
      try {
        entries = fs.readdirSync(dir);
      } catch {
        continue;
      }

      for (const name of entries) {
        if (!name.endsWith(".dmp")) continue;
        if (uploadedDumps.has(name)) continue;

        const full = path.join(dir, name);
        let stat;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        if (!stat.isFile()) continue;

        // No owning session -> never upload under the wrong candidate.
        if (!owner) {
          quarantineDump(name, full);
          continue;
        }

        // Defense-in-depth against re-attribution: only upload a dump created
        // within the owner's session window (mtime at/after session start). An
        // older dump predates this owner and belongs to a different session, so
        // quarantine it rather than risk filing it under the wrong candidate.
        // This holds even if the "app restarts per candidate" assumption is ever
        // violated and two sessions' dumps coexist during one scan.
        if (
          typeof owner.sessionStartTime === "number" &&
          stat.mtimeMs < owner.sessionStartTime
        ) {
          quarantineDump(name, full);
          continue;
        }

        if (!isS3UploadInitialized()) {
          // No live credentials yet (e.g. startup scan before exam login).
          // Leave the dump on disk; onS3UploadInitialized will trigger a
          // re-scan once matching credentials arrive.
          log.info(
            "[crashHandlers] no upload context yet, deferring crash dump:",
            name,
          );
          continue;
        }

        log.info("[crashHandlers] uploading crash dump:", name);
        const result = await uploadCrashDump(full, owner);
        if (!result) {
          // Credentials exist but session doesn't match, or the upload failed.
          // Quarantine so the dump can never be re-scanned under the wrong
          // candidate.
          log.warn(
            "[crashHandlers] crash dump upload failed, quarantining:",
            name,
          );
          quarantineDump(name, full);
          continue;
        }

        uploadedDumps.add(name);
        persistSidecar();

        const anomalyLogger = getAnomalyLogger();
        if (anomalyLogger.isActive()) {
          anomalyLogger.logAnomaly(AnomalyType.NATIVE_CRASH_DUMP_UPLOADED, {
            dumpName: name,
            dumpSizeBytes: stat.size,
            s3Key: result.key,
            uploadedAt: new Date().toISOString(),
          });
        }

        try {
          fs.unlinkSync(full);
        } catch (err) {
          log.warn(
            "[crashHandlers] could not remove dump after upload:",
            name,
            err,
          );
        }
      }
    }
  } catch (err) {
    log.warn("[crashHandlers] scanAndUploadDumps failed:", err);
  } finally {
    scanInFlight = false;
    // A scan was requested while this one ran — re-run once to observe the
    // latest disk state (reads the persisted owner; a captured owner is only
    // needed for the immediate post-crash scan, which was the dropped caller).
    if (rescanRequested) {
      rescanRequested = false;
      void scanAndUploadDumps();
    }
  }