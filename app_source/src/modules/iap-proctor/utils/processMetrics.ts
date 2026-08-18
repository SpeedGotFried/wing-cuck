}
import { app, BrowserWindow } from "electron";
import log from "electron-log/main";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";

const POLL_INTERVAL_MS = 10_000;
// Tuned for a typical Electron proctor workload (kiosk window + exam window +
// screenshot capture + Chromium GPU/utility processes). On modern hardware
// (~8 GB+ RAM) totals up to ~2 GB during an active exam are normal; we flag
// only when usage looks genuinely abnormal.
const TOTAL_APP_THRESHOLD_BYTES = 2560 * 1024 * 1024; // 2.5 GB
const SINGLE_PROCESS_THRESHOLD_BYTES = 1200 * 1024 * 1024; // 1.2 GB

export type ProcessMetricSummary = {
  pid: number;
  type: string;
  serviceName?: string;
  name?: string;
  workingSetKB: number;
  peakWorkingSetKB: number;
  privateBytesKB: number;
  cpuPercent: number;
};

export type MetricsSnapshot = {
  ts: number;
  iso: string;
  totalWorkingSetKB: number;
  totalPrivateBytesKB: number;
  systemFreeKB: number;
  systemTotalKB: number;
  processes: ProcessMetricSummary[];
};

let lastSnapshot: MetricsSnapshot | null = null;

export function getLastMetricsSnapshot(): MetricsSnapshot | null {
  return lastSnapshot;
}

export function collectAppMetrics(): MetricsSnapshot {
  const raw = app.getAppMetrics();
  const sysmem = process.getSystemMemoryInfo();

  const processes: ProcessMetricSummary[] = raw.map((m) => ({
    pid: m.pid,
    type: m.type,
    serviceName: (m as any).serviceName,
    name: (m as any).name,
    workingSetKB: m.memory?.workingSetSize ?? 0,
    peakWorkingSetKB: m.memory?.peakWorkingSetSize ?? 0,
    privateBytesKB: m.memory?.privateBytes ?? 0,
    cpuPercent: m.cpu?.percentCPUUsage ?? 0,
  }));

  const totalWorkingSetKB = processes.reduce(
    (acc, p) => acc + p.workingSetKB,
    0,
  );
  const totalPrivateBytesKB = processes.reduce(
    (acc, p) => acc + p.privateBytesKB,
    0,
  );

  const snapshot: MetricsSnapshot = {
    ts: Date.now(),
    iso: new Date().toISOString(),
    totalWorkingSetKB,
    totalPrivateBytesKB,
    systemFreeKB: sysmem.free,
    systemTotalKB: sysmem.total,
    processes,
  };

  lastSnapshot = snapshot;
  return snapshot;
}

function checkThresholds(snapshot: MetricsSnapshot): void {
  const totalBytes = snapshot.totalWorkingSetKB * 1024;
  const heaviest = snapshot.processes.reduce<ProcessMetricSummary | null>(
    (acc, p) => (!acc || p.workingSetKB > acc.workingSetKB ? p : acc),
    null,
  );
  const heaviestBytes = (heaviest?.workingSetKB ?? 0) * 1024;

  if (
    totalBytes < TOTAL_APP_THRESHOLD_BYTES &&
    heaviestBytes < SINGLE_PROCESS_THRESHOLD_BYTES
  ) {
    return;
  }

  const anomalyLogger = getAnomalyLogger();
  if (!anomalyLogger.isActive()) return;

  anomalyLogger.logAnomaly(AnomalyType.HIGH_MEMORY, {
    reason:
      totalBytes >= TOTAL_APP_THRESHOLD_BYTES
        ? "total_app_memory_exceeded"
        : "single_process_memory_exceeded",
    totalWorkingSetMB: Math.round(totalBytes / 1024 / 1024),
    heaviestProcess: heaviest
      ? {
          pid: heaviest.pid,
          type: heaviest.type,
          name: heaviest.name || heaviest.serviceName,
          workingSetMB: Math.round(heaviestBytes / 1024 / 1024),
        }
      : null,
    processCount: snapshot.processes.length,
    systemFreeMB: Math.round(snapshot.systemFreeKB / 1024),
  });

  log.warn(
    "[processMetrics] threshold breach:",
    Math.round(totalBytes / 1024 / 1024),
    "MB total,",
    heaviest?.type,
    Math.round(heaviestBytes / 1024 / 1024),
    "MB",
  );
}

export function startProcessMetricsWatcher(win: BrowserWindow): () => void {
  let handle: NodeJS.Timeout | null = null;

  const tick = () => {
    try {
      const snapshot = collectAppMetrics();
      checkThresholds(snapshot);

      if (win.isDestroyed()) return;
      win.webContents.send("IAP:APP_METRICS", snapshot);
    } catch (err) {
      log.warn("[processMetrics] tick error:", err);
    }
  };

  // First tick after 2s so the renderer has time to subscribe.
  setTimeout(tick, 2000);
  handle = setInterval(tick, POLL_INTERVAL_MS);

  return () => {
    if (handle) {
      clearInterval(handle);
      handle = null;
    }
  };