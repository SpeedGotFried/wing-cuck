}
import { app, IpcMainEvent } from "electron";
import os from "node:os";
import { BrowserWindow } from "electron";
import log from "electron-log/main";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";
import { collectAppMetrics } from "./processMetrics";
const { screen } = require("electron");

/**
 * Get app version
 */
export function getAppVersion(event: IpcMainEvent): void {
  const version = app.getVersion();
  event.reply("IAP:VERSION_RESPONSE", version);
}

/**
 * Get app name
 */
export function getAppName(event: IpcMainEvent): void {
  const appName = app.getName();
  event.reply("IAP:APP_NAME_RESPONSE", appName);
}

/**
 * Get system RAM in GB
 */
export function getSystemRam(event: IpcMainEvent): void {
  const totalRamInGB = Math.round(os.totalmem() / (1024 * 1024 * 1024)).toFixed(
    2
  );
  event.reply("IAP:SYSTEM_RAM_RESPONSE", totalRamInGB.toString());
}

export interface SystemSnapshot {
  totalRamGB: number;
  freeRamGB: number;
  platform: string;
  osRelease: string;
  osVersion: string;
  arch: string;
  cpuModel: string;
  cpuCount: number;
}

/**
 * One-shot snapshot of the machine the exam is running on — the same RAM/OS
 * properties the renderer's System check validates, plus CPU details, captured
 * from the main process via the `os` module (more reliable than navigator.*).
 * Attached to the EXAM_START_API proctor log so the device a candidate sat at
 * is recorded server-side.
 */
export function getSystemSnapshot(): SystemSnapshot {
  const cpus = os.cpus();
  const toGB = (bytes: number) => Number((bytes / 1024 ** 3).toFixed(2));
  return {
    totalRamGB: toGB(os.totalmem()),
    freeRamGB: toGB(os.freemem()),
    platform: os.platform(),
    osRelease: os.release(),
    osVersion: typeof os.version === "function" ? os.version() : "",
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() ?? "",
    cpuCount: cpus.length,
  };
}

/**
 * Get a snapshot of the app's own process metrics (memory + CPU per Electron process).
 * Replies on IAP:APP_METRICS_RESPONSE. Independent of the periodic broadcast.
 */
export function getAppProcessMetrics(event: IpcMainEvent): void {
  try {
    const snapshot = collectAppMetrics();
    event.reply("IAP:APP_METRICS_RESPONSE", snapshot);
  } catch (err) {
    log.warn("getAppProcessMetrics error:", err);
    event.reply("IAP:APP_METRICS_RESPONSE", null);
  }
}

/**
 * Get all display monitors
 */
export function getAllDisplayMonitors(win: BrowserWindow): void {
  if (!win.isDestroyed()) {
    const displays = screen.getAllDisplays();
    win.webContents.send("IAP:ALL_DISPLAY_MONITORS_RESPONSE", displays);
  }
}

/**
 * Setup display change listeners
 */
export function setupDisplayChangeListeners(win: BrowserWindow): void {
  // [DISABLED] Display change detection not running
  return;
}

  screen.on("display-added", () => {
    if (!win.isDestroyed()) {
      const displays = screen.getAllDisplays();
      win.webContents.send("IAP:ALL_DISPLAY_MONITORS_RESPONSE", displays);
      log.info("Display added:", displays);
      // [SUPPRESSED] DISPLAY_CHANGE anomaly not logged
    }
  });

  screen.on("display-removed", () => {
    if (!win.isDestroyed()) {
      const displays = screen.getAllDisplays();
      win.webContents.send("IAP:ALL_DISPLAY_MONITORS_RESPONSE", displays);
      log.info("Display removed:", displays);
      // [SUPPRESSED] DISPLAY_CHANGE anomaly not logged
    }
  });
