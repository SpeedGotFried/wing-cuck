;
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { app } from "electron";
import { ExamStartContext } from "./apiInterceptor";
import {
  initializeS3Upload,
  startPeriodicLogUpload,
  finalLogUpload,
  startPeriodicDiagnosticsUpload,
  finalDiagnosticsUpload,
  cleanupS3Upload,
} from "./s3UploadService";

/**
 * Anomaly types that represent system/diagnostic events (memory, crashes,
 * auto-updater failures). These are persisted to a separate JSONL file under
 * the `diagnostics/` sibling folder and uploaded to S3 with fileType
 * "ndjson-diag" so they do not pollute the proctor evidence stream.
 */
const DIAGNOSTIC_TYPES: ReadonlySet<string> = new Set([
  "HIGH_MEMORY",
  "RENDERER_CRASH",
  "MAIN_UNCAUGHT_EXCEPTION",
  "MAIN_UNHANDLED_REJECTION",
  "WINDOW_UNRESPONSIVE",
  "NATIVE_CRASH_DUMP_UPLOADED",
  "AUTO_UPDATE_FAILED",
]);

function isDiagnosticType(type: string): boolean {
  return DIAGNOSTIC_TYPES.has(type);
}

/**
 * Network information interface
 */
interface NetworkInfo {
  macAddress: string;
  ipAddress: string;
  ipv6Address?: string;
  interfaceName: string;
}

/**
 * Get system network information (MAC address and IP address)
 * Returns the first non-internal network interface found
 */
function getNetworkInfo(): NetworkInfo | null {
  try {
    const networkInterfaces = os.networkInterfaces();

    for (const [interfaceName, interfaces] of Object.entries(
      networkInterfaces,
    )) {
      if (!interfaces) continue;

      for (const iface of interfaces) {
        // Skip internal (loopback) interfaces
        if (iface.internal) continue;

        // Prefer IPv4 addresses
        if (iface.family === "IPv4") {
          return {
            macAddress: iface.mac,
            ipAddress: iface.address,
            interfaceName: interfaceName,
          };
        }
      }
    }

    // Fallback: return first non-internal interface with IPv6
    for (const [interfaceName, interfaces] of Object.entries(
      networkInterfaces,
    )) {
      if (!interfaces) continue;

      for (const iface of interfaces) {
        if (iface.internal) continue;

        if (iface.family === "IPv6") {
          return {
            macAddress: iface.mac,
            ipAddress: iface.address,
            ipv6Address: iface.address,
            interfaceName: interfaceName,
          };
        }
      }
    }

    return null;
  } catch (error) {
    console.log("[AnomalyLoggerV2] Failed to get network info:", error);
    return null;
  }
}

/**
 * Get all network interfaces (for comprehensive logging)
 */
function getAllNetworkInfo(): NetworkInfo[] {
  try {
    const networkInterfaces = os.networkInterfaces();
    const results: NetworkInfo[] = [];

    for (const [interfaceName, interfaces] of Object.entries(
      networkInterfaces,
    )) {
      if (!interfaces) continue;

      for (const iface of interfaces) {
        // Skip internal (loopback) interfaces
        if (iface.internal) continue;

        results.push({
          macAddress: iface.mac,
          ipAddress: iface.address,
          ipv6Address: iface.family === "IPv6" ? iface.address : undefined,
          interfaceName: interfaceName,
        });
      }
    }

    return results;
  } catch (error) {
    console.log("[AnomalyLoggerV2] Failed to get all network info:", error);
    return [];
  }
}

export enum AnomalyType {
  EXAM_START_API = "EXAM_START_API",
  MOUSE_LEFT_WINDOW = "MOUSE_LEFT_WINDOW",
  WINDOW_BLUR = "WINDOW_BLUR",
  SCREEN_LOCK = "SCREEN_LOCK",
  CLIPBOARD_ACCESS = "CLIPBOARD_ACCESS",
  SUSPICIOUS_APP_DETECTED = "SUSPICIOUS_APP_DETECTED",
  DISPLAY_CHANGE = "DISPLAY_CHANGE",
  EXAM_END = "EXAM_END",
  HIGH_MEMORY = "HIGH_MEMORY",
  RENDERER_CRASH = "RENDERER_CRASH",
  MAIN_UNCAUGHT_EXCEPTION = "MAIN_UNCAUGHT_EXCEPTION",
  MAIN_UNHANDLED_REJECTION = "MAIN_UNHANDLED_REJECTION",
  WINDOW_UNRESPONSIVE = "WINDOW_UNRESPONSIVE",
  NATIVE_CRASH_DUMP_UPLOADED = "NATIVE_CRASH_DUMP_UPLOADED",
  AUTO_UPDATE_FAILED = "AUTO_UPDATE_FAILED",
  VM_DETECTION = "VM_DETECTION",
  SCREENSHOT_CAPTURED = "SCREENSHOT_CAPTURED",
  SCREENSHOT_UPLOAD_RESULT = "SCREENSHOT_UPLOAD_RESULT",
}

export type SeverityLevel = "low" | "medium" | "high" | "critical";

export interface AnomalyLogEntry {
  id: string;
  timestamp: number;
  iso8601: string;
  type: AnomalyType;
  severity?: SeverityLevel;
  candidateId: string;
  examId: string;
  attemptId: string;
  data: Record<string, any>;
  metadata: {
    appVersion: string;
    platform: string;
    macAddress?: string;
    ipAddress?: string;
  };
}

export interface AnomalyLogFile {
  sessionId: string;
  candidateId: string;
  examId: string;
  orgId: string;
  rootOrgId: string;
  startTime: number;
  endTime?: number;
  totalAnomalies: number;
  anomaliesByType: Record<AnomalyType, number>;
  anomalies: AnomalyLogEntry[];
}

/**
 * Enhanced anomaly logger that initializes logging only when exam START API is intercepted
 * Stores logs in folder structure: app-data/eventlog/{examId}/{candidateId}/{candidateId}.jsonl
 */
class AnomalyLoggerV2 {
  private sessionId: string = "";
  private logFilePath: string = "";
  private diagnosticsFilePath: string = "";
  private logs: AnomalyLogEntry[] = [];
  private sessionStartTime: number = 0;
  private examContext: ExamStartContext | null = null;
  private isLoggingActive: boolean = false;
  private writeQueue: AnomalyLogEntry[] = [];
  private isWriting: boolean = false;
  private flushInterval: NodeJS.Timeout | null = null;
  private cooldownMap: Map<string, number> = new Map();
  private networkInfo: NetworkInfo | null = null;

  constructor(private appVersion: string) {}

  /**
   * Initialize logging based on exam context from API interceptor
   * Called when exam START API is intercepted by renderer
   * @param examContext - Exam metadata captured from API headers and URL
   * @returns true if initialization succeeded
   */
  initializeExamLogging(examContext: ExamStartContext): boolean {
    try {
      this.examContext = examContext;
      this.sessionId = this.generateSessionId();
      this.sessionStartTime = Date.now();

      // Create folder structure: AppData/Roaming/Wingspan/eventlog/{examId}/logs/
      const wingspanDir = path.join(
        process.env.APPDATA ||
          path.join(process.env.USERPROFILE || "", "AppData", "Roaming"),
        "Wingspan",
      );

      const attemptDir = path.join(
        wingspanDir,
        "eventlog",
        examContext.rootOrgId,
        examContext.orgId,
        examContext.examId,
        examContext.candidateId,
        examContext.attemptId,
      );
      const logDir = path.join(attemptDir, "logs");
      const diagnosticsDir = path.join(attemptDir, "diagnostics");

      for (const dir of [logDir, diagnosticsDir]) {
        if (!fs.existsSync(dir)) {
          try {
            fs.mkdirSync(dir, { recursive: true });
          } catch (dirError) {
            console.log(
              "[AnomalyLoggerV2] ✗ Failed to create directory:",
              dir,
              dirError,
            );
            throw dirError;
          }
        }
      }

      // Include attemptId in the filename so each attempt produces a distinct
      // file both locally and as the S3 key leaf (prevents same-named files
      // across retries/multiple attempts for the same candidate).
      const fileName = `${examContext.candidateId}_${examContext.attemptId}.jsonl`;
      const diagnosticsFileName = `${examContext.candidateId}_${examContext.attemptId}.diagnostics.jsonl`;
      this.logFilePath = path.join(logDir, fileName);
      this.diagnosticsFilePath = path.join(diagnosticsDir, diagnosticsFileName);

      // Reset state
      this.isLoggingActive = true;
      this.logs = [];
      this.writeQueue = [];
      this.cooldownMap.clear();

      // Capture network information (MAC address and IP address)
      this.networkInfo = getNetworkInfo();

      // Start batch write interval (500ms)
      this.startBatchWriter();

      initializeS3Upload({
        rootOrg: examContext.rootOrgId,
        org: examContext.orgId,
        eventId: examContext.examId,
        attemptId: examContext.attemptId,
        candidateId: examContext.candidateId,
        authorization: examContext.authorization,
      });

      startPeriodicLogUpload(this.logFilePath);
      startPeriodicDiagnosticsUpload(this.diagnosticsFilePath);

      // Persist THIS session as the owner of any crash dump produced from now
      // until a clean exam end. If the app crashes/hard-exits before
      // endExamLogging clears it, the record survives to the next launch so the
      // dump is attributed to the crashed session — never to the next candidate.
      // Backfill of leftover dumps runs at startup (src/main.ts), NOT here, so a
      // fresh candidate never re-attributes a previous candidate's dump.
      // Lazy-require to avoid a circular import between crashHandlers and this file.
      try {
        const { writeSessionOwner } = require("./crashHandlers") as {
          writeSessionOwner: (ctx: {
            rootOrg: string;
            org: string;
            eventId: string;
            attemptId: string;
            candidateId: string;
            authorization: string;
          }) => void;
        };
        writeSessionOwner({
          rootOrg: examContext.rootOrgId,
          org: examContext.orgId,
          eventId: examContext.examId,
          attemptId: examContext.attemptId,
          candidateId: examContext.candidateId,
          authorization: examContext.authorization,
        });
      } catch (err) {
        console.log("[AnomalyLoggerV2] failed to persist session owner:", err);
      }

      // NOTE: the EXAM_START_API event is logged by the caller
      // (browserWindow.ts) once the VM-detection verdict resolves, so it
      // carries the per-session vmDetection payload. We intentionally do NOT
      // log a second, bare EXAM_START_API entry here (cooldown for this type
      // is 0, so both would be written) — that produced duplicate entries.

      return true;
    } catch (error) {
      console.log(
        "[AnomalyLoggerV2] Failed to initialize exam logging:",
        error,
      );
      this.isLoggingActive = false;
      return false;
    }
  }

  /**
   * Log an anomaly - only if logging is active
   * @param type - Anomaly type
   * @param data - Event-specific data
   * @returns AnomalyLogEntry or null if logging not active
   */
  logAnomaly(
    type: AnomalyType,
    data: Record<string, any>,
  ): AnomalyLogEntry | null {
    // Don't log if exam logging not initialized
    if (!this.isLoggingActive || !this.examContext) {
      return null;
    }

    // Check cooldown to prevent log spam
    const cooldownKey = type;
    const lastLogTime = this.cooldownMap.get(cooldownKey) || 0;
    const now = Date.now();
    const cooldownMs = this.getCooldownMs(type);

    if (now - lastLogTime < cooldownMs) {
      return null; // Skip, within cooldown
    }

    this.cooldownMap.set(cooldownKey, now);

    const entry: AnomalyLogEntry = {
      id: `${this.sessionId}_${this.logs.length}`,
      timestamp: now,
      iso8601: new Date().toISOString(),
      type,
      candidateId: this.examContext.candidateId,
      examId: this.examContext.examId,
      attemptId: this.examContext.attemptId,
      data: this.normalizeData(data),
      metadata: {
        appVersion: this.appVersion,
        platform: process.platform,
        macAddress: this.networkInfo?.macAddress,
        ipAddress: this.networkInfo?.ipAddress,
      },
    };

    // Add severity only for actual anomalies, not for informational events
    if (type !== AnomalyType.EXAM_START_API && type !== AnomalyType.EXAM_END) {
      entry.severity = this.getSeverity(type);
    }

    this.logs.push(entry);
    this.queueForWrite(entry);

    return entry;
  }

  /**
   * Normalize data to prevent circular references
   */
  private normalizeData(data: Record<string, any>): Record<string, any> {
    const normalized: Record<string, any> = { ...data };

    // Normalize window bounds
    if (data.windowBounds) {
      normalized.windowBounds = {
        x: data.windowBounds.x,
        y: data.windowBounds.y,
        width: data.windowBounds.width,
        height: data.windowBounds.height,
      };
    }

    // Normalize cursor position
    if (data.cursorPosition) {
      normalized.cursorPosition = {
        x: data.cursorPosition.x,
        y: data.cursorPosition.y,
      };
    }

    // Normalize app data
    if (data.apps && Array.isArray(data.apps)) {
      normalized.apps = data.apps.map((app) => ({
        name: app.name || app.owner?.name || "",
        title: app.title || "",
        processId: app.owner?.processId || app.processId || 0,
        isSystemTray: app.isSystemTray || false,
      }));
    }

    return normalized;
  }

  /**
   * Queue entry for batch write
   */
  private queueForWrite(entry: AnomalyLogEntry): void {
    this.writeQueue.push(entry);
  }

  /**
   * Start batch writer interval (500ms)
   */
  private startBatchWriter(): void {
    this.flushInterval = setInterval(() => {
      this.flushQueue();
    }, 500);
  }

  /**
   * Flush write queue to disk. Splits entries by category — diagnostic types
   * go to the diagnostics JSONL file, everything else to the proctor JSONL
   * file. Failures are swallowed (logged only) so a write error never affects
   * the candidate's exam.
   */
  private async flushQueue(): Promise<void> {
    if (
      this.isWriting ||
      this.writeQueue.length === 0 ||
      !this.isLoggingActive
    ) {
      return;
    }

    this.isWriting = true;
    const batch = this.writeQueue.splice(0, this.writeQueue.length);

    const proctorBatch: AnomalyLogEntry[] = [];
    const diagnosticsBatch: AnomalyLogEntry[] = [];
    for (const e of batch) {
      if (isDiagnosticType(e.type)) {
        diagnosticsBatch.push(e);
      } else {
        proctorBatch.push(e);
      }
    }

    if (proctorBatch.length > 0) {
      this.appendBatchToFile(this.logFilePath, proctorBatch);
    }
    if (diagnosticsBatch.length > 0) {
      this.appendBatchToFile(this.diagnosticsFilePath, diagnosticsBatch);
    }

    this.isWriting = false;
  }

  private appendBatchToFile(filePath: string, batch: AnomalyLogEntry[]): void {
    try {
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, "", "utf-8");
      }
      const lines = batch.map((e) => JSON.stringify(e)).join("\n") + "\n";
      fs.appendFileSync(filePath, lines, "utf-8");
    } catch (error) {
      console.log("[AnomalyLoggerV2] Write error:", error);
      console.log("[AnomalyLoggerV2] Failed to write to:", filePath);
      console.log("[AnomalyLoggerV2] Batch items:", batch.length);
    }
  }

  /**
   * End exam logging session
   */
  async endExamLogging(extraData?: Record<string, unknown>): Promise<void> {
    if (!this.isLoggingActive) return;

    try {
      // Log exam end event
      const endEntry = this.logAnomaly(AnomalyType.EXAM_END, {
        endTime: Date.now(),
        ...extraData,
      });

      // Write EXAM_END directly to ensure it's captured (synchronous write)
      if (endEntry) {
        try {
          // Remove from queue since we'll write it directly
          const queueIndex = this.writeQueue.indexOf(endEntry);
          if (queueIndex > -1) {
            this.writeQueue.splice(queueIndex, 1);
          }
          // Write directly
          const line = JSON.stringify(endEntry) + "\n";
          fs.appendFileSync(this.logFilePath, line, "utf-8");
        } catch (writeErr) {
          console.log("[AnomalyLoggerV2] Failed to write EXAM_END:", writeErr);
        }
      }

      // Mark logging as inactive NOW (after the sync write) so any concurrent
      // before-quit handler sees isActive()=false and doesn't re-enter.
      this.isLoggingActive = false;

      // Flush any remaining entries in the queue
      await this.flushQueue();

      // Clear batch interval
      if (this.flushInterval) {
        clearInterval(this.flushInterval);
        this.flushInterval = null;
      }

      // Final flush with timeout (ensure any remaining entries are written)
      await new Promise<void>((resolve) => {
        let resolved = false;

        const checkInterval = setInterval(() => {
          if (this.writeQueue.length === 0 && !this.isWriting) {
            if (!resolved) {
              resolved = true;
              clearInterval(checkInterval);
              resolve();
            }
          }
        }, 50);

        // Timeout after 5 seconds
        setTimeout(() => {
          if (!resolved) {
            resolved = true;
            clearInterval(checkInterval);
            resolve();
          }
        }, 5000);
      });

      // Final S3 upload before ending — both files independently
      await Promise.allSettled([
        finalLogUpload(this.logFilePath),
        finalDiagnosticsUpload(this.diagnosticsFilePath),
      ]);
      cleanupS3Upload();

      // Clean exam end: drop the crash-dump owner record so any dump produced
      // after this point is treated as an orphan (quarantined) rather than
      // attributed to this finished session. After a crash/hard-kill this line
      // is never reached, so the record correctly survives to the next launch.
      try {
        const { clearSessionOwner } = require("./crashHandlers") as {
          clearSessionOwner: () => void;
        };
        clearSessionOwner();
      } catch (err) {
        console.log("[AnomalyLoggerV2] failed to clear session owner:", err);
      }
    } catch (error) {
      console.log("[AnomalyLoggerV2] Error ending exam logging:", error);
      this.isLoggingActive = false;
    }
  }

  /**
   * Get session logs
   */
  getSessionLogs(): AnomalyLogFile | null {
    if (!this.examContext) return null;

    const anomalyCount: Record<AnomalyType, number> = {} as any;
    Object.values(AnomalyType).forEach((type) => {
      anomalyCount[type] = this.logs.filter((log) => log.type === type).length;
    });

    return {
      sessionId: this.sessionId,
      candidateId: this.examContext.candidateId,
      examId: this.examContext.examId,
      orgId: this.examContext.orgId,
      rootOrgId: this.examContext.rootOrgId,
      startTime: this.sessionStartTime,
      endTime: Date.now(),
      totalAnomalies: this.logs.length,
      anomaliesByType: anomalyCount,
      anomalies: this.logs,
    };
  }

  /**
   * Get current exam context
   */
  getExamContext(): ExamStartContext | null {
    return this.examContext;
  }

  /**
   * Check if logging is currently active
   */
  isActive(): boolean {
    return this.isLoggingActive;
  }

  /**
   * Returns true if logging is already active for the given attemptId.
   * Used to detect a "Continue after blur" re-trigger of the exam start API
   * so we don't create a second session or log duplicate start events.
   */
  isActiveForAttempt(attemptId: string): boolean {
    return this.isLoggingActive && this.examContext?.attemptId === attemptId;
  }

  /**
   * Get log file path
   */
  getLogFilePath(): string {
    return this.logFilePath;
  }

  /**
   * Get cooldown milliseconds for anomaly type
   */
  private getCooldownMs(type: AnomalyType): number {
    const cooldowns: Record<AnomalyType, number> = {
      [AnomalyType.MOUSE_LEFT_WINDOW]: 2000,
      [AnomalyType.WINDOW_BLUR]: 3000,
      [AnomalyType.SCREEN_LOCK]: 0,
      [AnomalyType.DISPLAY_CHANGE]: 1000,
      [AnomalyType.SUSPICIOUS_APP_DETECTED]: 2000,
      [AnomalyType.CLIPBOARD_ACCESS]: 500,
      [AnomalyType.EXAM_START_API]: 0,
      [AnomalyType.EXAM_END]: 0,
      [AnomalyType.HIGH_MEMORY]: 60000,
      [AnomalyType.RENDERER_CRASH]: 0,
      [AnomalyType.MAIN_UNCAUGHT_EXCEPTION]: 0,
      [AnomalyType.MAIN_UNHANDLED_REJECTION]: 0,
      [AnomalyType.WINDOW_UNRESPONSIVE]: 5000,
      [AnomalyType.NATIVE_CRASH_DUMP_UPLOADED]: 0,
      [AnomalyType.AUTO_UPDATE_FAILED]: 0,
      [AnomalyType.VM_DETECTION]: 0,
      [AnomalyType.SCREENSHOT_CAPTURED]: 0,
      [AnomalyType.SCREENSHOT_UPLOAD_RESULT]: 0,
    };
    return cooldowns[type] || 1000;
  }

  /**
   * Get severity for anomaly type
   */
  private getSeverity(type: AnomalyType): SeverityLevel {
    const severityMap: Record<AnomalyType, SeverityLevel> = {
      [AnomalyType.CLIPBOARD_ACCESS]: "critical",
      [AnomalyType.SUSPICIOUS_APP_DETECTED]: "critical",
      [AnomalyType.EXAM_START_API]: "low",
      [AnomalyType.WINDOW_BLUR]: "high",
      [AnomalyType.SCREEN_LOCK]: "medium",
      [AnomalyType.MOUSE_LEFT_WINDOW]: "high",
      [AnomalyType.DISPLAY_CHANGE]: "medium",
      [AnomalyType.EXAM_END]: "low",
      [AnomalyType.HIGH_MEMORY]: "medium",
      [AnomalyType.RENDERER_CRASH]: "high",
      [AnomalyType.MAIN_UNCAUGHT_EXCEPTION]: "high",
      [AnomalyType.MAIN_UNHANDLED_REJECTION]: "high",
      [AnomalyType.WINDOW_UNRESPONSIVE]: "high",
      [AnomalyType.NATIVE_CRASH_DUMP_UPLOADED]: "critical",
      [AnomalyType.AUTO_UPDATE_FAILED]: "high",
      [AnomalyType.VM_DETECTION]: "medium",
      [AnomalyType.SCREENSHOT_CAPTURED]: "low",
      [AnomalyType.SCREENSHOT_UPLOAD_RESULT]: "low",
    };
    return severityMap[type];
  }

  /**
   * Generate unique session ID
   */
  private generateSessionId(): string {
    return `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Cleanup resources
   */
  cleanup(): void {
    if (this.flushInterval) {
      clearInterval(this.flushInterval);
      this.flushInterval = null;
    }
    this.isLoggingActive = false;
  }
}

let loggerInstance: AnomalyLoggerV2;

export const initializeAnomalyLogger = (
  appVersion: string,
): AnomalyLoggerV2 => {
  loggerInstance = new AnomalyLoggerV2(appVersion);
  return loggerInstance;
};

export const getAnomalyLogger = (): AnomalyLoggerV2 => {
  if (!loggerInstance) {
    throw new Error(
      "AnomalyLogger not initialized. Call initializeAnomalyLogger() first.",
    );
  }
  return loggerInstance;
};

// Export network info utilities for external use
export { getNetworkInfo, getAllNetworkInfo, NetworkInfo };

export default AnomalyLoggerV2