
}
import { BrowserWindow } from "electron";
import log from "electron-log/main";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";

let examInProgress = false;
let mouseLeaveCheckEnabled = false;
let trackingInterval: NodeJS.Timeout | null = null;

/**
 * Start mouse tracking to detect when cursor leaves the app window
 */
export function startMouseTracking(win: BrowserWindow): void {
  // [DISABLED] Tracking interval not started — no detection runs
  return;
}

/**
 * Stop mouse tracking
 */
export function stopMouseTracking(): void {
  mouseLeaveCheckEnabled = false;
  if (trackingInterval) {
    clearInterval(trackingInterval);
    trackingInterval = null;
  }
}

/**
 * Resume mouse tracking
 */
export function resumeMouseTracking(win: BrowserWindow): void {
  if (examInProgress) {
    mouseLeaveCheckEnabled = true;
    startMouseTracking(win);
  }
}

/**
 * Set exam in progress state and enable mouse tracking
 */
export function setExamInProgress(
  win: BrowserWindow,
  inProgress: boolean
): void {
  examInProgress = inProgress;
  mouseLeaveCheckEnabled = inProgress;

  if (inProgress) {
    startMouseTracking(win);
  } else {
    stopMouseTracking();
  }
}

/**
 * Get current exam state
 */
export function isExamInProgress(): boolean {
  return examInProgress;
}
