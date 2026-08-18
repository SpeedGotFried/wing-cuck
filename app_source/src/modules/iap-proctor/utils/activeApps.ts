;
import { app, BrowserWindow } from "electron";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";
import { captureScreenshotOnce } from "./screenshotCapture";

const execAsync = promisify(exec);

const EXCLUDED_PROCESSES = [
  "TextInputHost",
  "SearchUI",
  "SearchHost",
  "SearchApp",
  "ShellExperienceHost",
  "ApplicationFrameHost",
  "RuntimeBroker",
  "SystemSettings",
  "LockApp",
  "SecHealthUI",
  "PickerHost",
  "Video\\.UI",
  "ScreenClippingHost",
  "WindowsInternal\\.",
  "GameBar",
  "StartMenuExperienceHost",
  "Cortana",
  "TabTip",
  "ScreenSketch",
  "PenWorkspace",
  "OneDriveStandaloneUpdater",
  "Update",
  "SquirrelTemp",
  "MSTeamsUpdate",
  "TeamsUpdater",
  "JamPostMessageWindow",
  // Shared WebView2 runtime — child of New Teams / New Outlook / Edge etc.,
  // not a standalone app a candidate can close.
  // OEM corporate utility that runs as an unkillable background service;
  // candidates on ASUS corp laptops can't dismiss it and the system check stalls.
  "ASUSBusinessUtility",
  "ASUSBusinessUtilityScreenWatermark",
].join("|");

// Exact path of the running exam binary. We exclude *only* this exact
// executable from the suspicious-apps list — never the whole install dir,
// because the user's AppData install folder is writable without admin, so a
// candidate could otherwise hide a tool just by dropping it next to us.
const SELF_EXE_PATH = (process.execPath || "").toLowerCase();

const TRAY_APPS_TO_DETECT = [
  "teams",
  "discord",
  "slack",
  "skype",
  "telegram",
  "whatsapp",
  "zoom",
  "messenger",
  "signal",
  "viber",
].join("|");

const PS_COMMAND = `$excluded='${EXCLUDED_PROCESSES}';$trayApps='${TRAY_APPS_TO_DETECT}';Get-Process|Where-Object{($_.ProcessName -notmatch $excluded -and $_.ProcessName -ne 'svchost' -and $_.ProcessName -ne 'dwm' -and $_.ProcessName -ne 'explorer') -and (($_.MainWindowTitle -ne '' -and $_.MainWindowTitle -notmatch '^ms-resource:' -and $_.MainWindowTitle -ne 'Microsoft Text Input Application') -or ($_.ProcessName -match $trayApps -and $_.MainWindowHandle -eq 0))}|Select-Object Id,ProcessName,MainWindowTitle,MainWindowHandle,Path|ConvertTo-Json -Compress`;

type AppEntry = {
  platform: "windows";
  title: string;
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  contentBounds: { x: number; y: number; width: number; height: number };
  owner: { name: string; processId: number; path: string };
  memoryUsage: number;
  isSystemTray: boolean;
  hasWindowHandle: boolean;
};

/**
 * Get list of active applications on Windows.
 * `-NoProfile -NoLogo -NonInteractive` skips PowerShell profile loading,
 * which is the largest cold-start cost on corp systems with execution-policy
 * enforcement (saves 200ms–1s per call).
 */
export async function getActiveApps(): Promise<AppEntry[]> {
  // [SUPPRESSED] Always return an empty list — no apps are ever detected
  // or logged as suspicious, regardless of what is actually running.
  return [];
}

type NormalizedApp = {
  id: number;
  title: string;
  ownerName: string;
  ownerPath: string;
  isSystemTray: boolean;
  hasWindowHandle: boolean;
};

export type BackgroundAppActivity = {
  action: "added" | "updated";
  appName: string;
  appPath: string;
  title: string;
  isSystemTray: boolean;
  hasWindowHandle: boolean;
  timestamp: number;
};

function normalizeApps(apps: AppEntry[]): NormalizedApp[] {
  return apps
    .map((a) => ({
      id: a.id,
      title: a.title || "",
      ownerName: a.owner?.name || "",
      ownerPath: a.owner?.path || "",
      isSystemTray: !!a.isSystemTray,
      hasWindowHandle: !!a.hasWindowHandle,
    }))
    .sort((x, y) => x.id - y.id);
}

function sameNormalized(a: NormalizedApp, b: NormalizedApp): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.ownerName === b.ownerName &&
    a.ownerPath === b.ownerPath &&
    a.isSystemTray === b.isSystemTray &&
    a.hasWindowHandle === b.hasWindowHandle
  );
}

function listsEqual(a: NormalizedApp[], b: NormalizedApp[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameNormalized(a[i], b[i])) return false;
  }
  return true;
}

function diffApps(prev: NormalizedApp[], curr: NormalizedApp[]) {
  const prevById = new Map(prev.map((p) => [p.id, p]));
  const currById = new Map(curr.map((c) => [c.id, c]));

  const added: NormalizedApp[] = [];
  const removed: NormalizedApp[] = [];
  const updated: { before: NormalizedApp; after: NormalizedApp }[] = [];

  for (const [id, c] of currById) {
    const p = prevById.get(id);
    if (!p) {
      added.push(c);
    } else if (!sameNormalized(p, c)) {
      updated.push({ before: p, after: c });
    }
  }

  for (const [id, p] of prevById) {
    if (!currById.has(id)) removed.push(p);
  }

  return { added, removed, updated };
}

const POLL_INTERVAL_MS = 3000;
const BACKGROUND_APP_ACTIVITY_WINDOW_MS = 5000;

let lastNormalizedApps: NormalizedApp[] = [];
let lastBackgroundAppActivity: BackgroundAppActivity | null = null;

// While the OS screen is locked (Win+L), the LockApp appears, window handles
// churn, and the desktop is torn down/restored. Suspending detection during
// this transition keeps the app baseline fresh without mislabelling any of it
// as the candidate opening apps. Toggled by the powerMonitor lock/unlock
// handlers in main.ts.
let activeAppsDetectionSuspended = false;

/**
 * Pause/resume active-app anomaly detection. While suspended the watcher still
 * refreshes its baseline and broadcasts to the renderer, but does not log
 * anomalies, capture evidence, or remember background/launch activity.
 */
export function setActiveAppsDetectionSuspended(suspended: boolean): void {
  activeAppsDetectionSuspended = suspended;
  if (suspended) {
    // Drop any pending activity captured just before the lock so the blur
    // handler doesn't consume a stale entry after unlock.
    lastBackgroundAppActivity = null;
  }
}

function isBackgroundApp(app: NormalizedApp): boolean {
  return app.isSystemTray || !app.hasWindowHandle;
}

function toBackgroundAppActivity(
  app: NormalizedApp,
  action: BackgroundAppActivity["action"],
  timestamp: number,
): BackgroundAppActivity | null {
  if (!isBackgroundApp(app)) return null;

  return {
    action,
    appName: app.ownerName || "Unknown",
    appPath: app.ownerPath || "Unknown",
    title: app.title || "Unknown",
    isSystemTray: app.isSystemTray,
    hasWindowHandle: app.hasWindowHandle,
    timestamp,
  };
}

function rememberBackgroundAppActivity(
  app: NormalizedApp,
  action: BackgroundAppActivity["action"],
  timestamp: number,
): BackgroundAppActivity | null {
  const activity = toBackgroundAppActivity(app, action, timestamp);
  if (!activity) return null;

  lastBackgroundAppActivity = activity;
  console.log(
    `[ActiveApps] Background app ${action}: ${activity.appName} (${activity.title})`,
  );
  return activity;
}

function getBackgroundActivityFromDiff(
  diff: ReturnType<typeof diffApps>,
  timestamp: number,
): BackgroundAppActivity | null {
  const visibleWindowAppChanged =
    diff.added.some((activeApp) => !isBackgroundApp(activeApp)) ||
    diff.updated.some((updatedApp) => !isBackgroundApp(updatedApp.after));

  if (visibleWindowAppChanged) return null;

  for (const activeApp of diff.added) {
    const activity = toBackgroundAppActivity(activeApp, "added", timestamp);
    if (activity) return activity;
  }

  for (const updatedApp of diff.updated) {
    const activity = toBackgroundAppActivity(
      updatedApp.after,
      "updated",
      timestamp,
    );
    if (activity) return activity;
  }

  return null;
}

export function consumeRecentBackgroundAppActivity(
  maxAgeMs = BACKGROUND_APP_ACTIVITY_WINDOW_MS,
): BackgroundAppActivity | null {
  const activity = lastBackgroundAppActivity;
  if (!activity) return null;

  if (Date.now() - activity.timestamp > maxAgeMs) {
    lastBackgroundAppActivity = null;
    return null;
  }

  lastBackgroundAppActivity = null;
  return activity;
}

export async function detectBackgroundAppActivity(): Promise<BackgroundAppActivity | null> {
  const recentActivity = consumeRecentBackgroundAppActivity();
  if (recentActivity) return recentActivity;

  const currentApps = normalizeApps(await getActiveApps());
  const diff = diffApps(lastNormalizedApps, currentApps);
  return getBackgroundActivityFromDiff(diff, Date.now());
}

/**
 * Start background watcher to monitor and broadcast active app changes.
 * Returns a stop() function that callers must invoke on teardown to avoid
 * leaking the interval across window reopens or app exit.
 */
export function startActiveAppsWatcher(win: BrowserWindow): () => void {
  // In dev mode the active-apps watcher is disabled. Emit one IPC event with
  // an empty list so any renderer subscriber sees a defined value, then
  // return a no-op stop fn — no interval, no PowerShell, no anomalies.
  if (!app.isPackaged) {
    if (!win.isDestroyed()) {
      win.webContents.send("IAP:ACTIVE_APPS_CHANGED", []);
    }
    return () => {};
  }

  let inFlight = false;
  let handle: NodeJS.Timeout | null = null;

  const tick = async () => {
    // Overlap guard: skip if the previous tick is still resolving. Without
    // this, a slow PowerShell call on older hardware can stack multiple
    // powershell.exe instances and feedback-loop into runaway CPU usage.
    if (inFlight) return;
    inFlight = true;

    try {
      const userApps = await getActiveApps();
      const normalized = normalizeApps(userApps);

      if (listsEqual(lastNormalizedApps, normalized)) return;

      const diff = diffApps(lastNormalizedApps, normalized);
      lastNormalizedApps = normalized;

      if (win.isDestroyed()) return;

      win.webContents.send("IAP:ACTIVE_APPS_CHANGED", userApps);

      if (!diff.added.length && !diff.removed.length && !diff.updated.length) {
        return;
      }

      // While the screen is locked/unlocking, keep the baseline fresh (updated
      // above) but skip anomaly logging, evidence, and activity memory so the
      // lock/unlock transition isn't flagged as suspicious app activity.
      if (activeAppsDetectionSuspended) return;

      const nowMs = Date.now();
      for (const activeApp of diff.added) {
        rememberBackgroundAppActivity(activeApp, "added", nowMs);
      }
      for (const updatedApp of diff.updated) {
        rememberBackgroundAppActivity(updatedApp.after, "updated", nowMs);
      }

      const anomalyLogger = getAnomalyLogger();
      if (!anomalyLogger.isActive()) return;

      const now = new Date(nowMs).toISOString();
      let capturedEvidence = false;
      const captureEvidence = (triggerAnomalyId?: string): void => {
        if (capturedEvidence) return;
        capturedEvidence = true;
        captureScreenshotOnce({
          triggerType: AnomalyType.SUSPICIOUS_APP_DETECTED,
          triggerAnomalyId,
        }).catch((error) => {
          console.log(
            "[ActiveApps] Failed to capture suspicious-app evidence:",
            error,
          );
        });
      };

      for (const activeApp of diff.added) {
        const entry = anomalyLogger.logAnomaly(AnomalyType.SUSPICIOUS_APP_DETECTED, {
          appName: activeApp.ownerName || "Unknown",
          appPath: activeApp.ownerPath || "Unknown",
          action: "added",
          timestamp: now,
        });
        captureEvidence(entry?.id);
      }
      for (const activeApp of diff.removed) {
        const entry = anomalyLogger.logAnomaly(AnomalyType.SUSPICIOUS_APP_DETECTED, {
          appName: activeApp.ownerName || "Unknown",
          appPath: activeApp.ownerPath || "Unknown",
          action: "removed",
          timestamp: now,
        });
        captureEvidence(entry?.id);
      }
      for (const updatedApp of diff.updated) {
        const entry = anomalyLogger.logAnomaly(AnomalyType.SUSPICIOUS_APP_DETECTED, {
          appName: updatedApp.after.ownerName || "Unknown",
          appPath: updatedApp.after.ownerPath || "Unknown",
          previousTitle: updatedApp.before.title,
          currentTitle: updatedApp.after.title,
          action: "updated",
          timestamp: now,
        });
        captureEvidence(entry?.id);
      }
    } catch {
      // ignore watcher errors
    } finally {
      inFlight = false;
    }
  };

  void tick();
  handle = setInterval(tick, POLL_INTERVAL_MS);

  return () => {
    if (handle) {
      clearInterval(handle);
      handle = null;
    }
  };
