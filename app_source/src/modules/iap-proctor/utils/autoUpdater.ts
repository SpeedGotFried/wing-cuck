}
import { app, dialog, BrowserWindow } from "electron";
import electronLog from "electron-log/main";
import { IapProctorUrls } from "../config/urls";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";

const { autoUpdater } = require("electron");

const log = electronLog.scope("auto-updater");

let isCheckingForUpdate = false;
let updateDownloaded = false;

/**
 * True when an exam is in progress. Used to suppress blocking dialogs that
 * would interrupt the candidate. Errors are still logged + IPC'd to the
 * renderer so it can show a non-blocking surface (or ignore).
 */
function examInProgress(): boolean {
  try {
    return getAnomalyLogger().isActive();
  } catch {
    return false;
  }
}

function logState(
  state: string,
  extras: Record<string, unknown> = {},
): void {
  log.info({
    state,
    ts: new Date().toISOString(),
    currentVersion: app.getVersion(),
    ...extras,
  });
}

function logUpdateFailed(
  reason: string,
  errorMessage: string,
  extras: Record<string, unknown> = {},
): void {
  const payload = {
    reason,
    errorMessage,
    ts: new Date().toISOString(),
    currentVersion: app.getVersion(),
    ...extras,
  };
  log.error({ state: "auto-update-failed", ...payload });
  try {
    const anomalyLogger = getAnomalyLogger();
    if (anomalyLogger.isActive()) {
      anomalyLogger.logAnomaly(AnomalyType.AUTO_UPDATE_FAILED, payload);
    }
  } catch (err) {
    log.warn("anomalyLogger emit failed:", err);
  }
}

/**
 * Clean up any staged Squirrel update packages
 * This prevents auto-installation of previously downloaded updates
 */
export function cleanupStagedUpdates(): void {
  if (!app.isPackaged || process.platform !== "win32") {
    return;
  }

  try {
    const fs = require("fs");
    const path = require("path");

    // Squirrel stages updates in the parent directory's "packages" folder
    const appPath = app.getAppPath();
    const squirrelPackagesPath = path.join(
      path.dirname(path.dirname(appPath)),
      "packages"
    );

    // Delete the packages folder to prevent auto-update on quit
    if (fs.existsSync(squirrelPackagesPath)) {
      fs.rmSync(squirrelPackagesPath, { recursive: true, force: true });
    }
  } catch (error) {
    log.warn("Failed to clean up staged updates:", error);
  }
}

/**
 * Configure auto-updater feed URL
 * Only called when user manually checks for updates
 */
function configureAutoUpdater(): void {
  if (!app.isPackaged) {
    return;
  }

  try {
    // Get the feed URL from centralized config
    // Automatically handles DEV/PROD environments and platform-specific paths
    const feedURL = IapProctorUrls.autoUpdaterFeed(
      process.platform,
      process.arch
    );

    // Set the feed URL for Squirrel
    autoUpdater.setFeedURL({ url: feedURL });

    // Disable automatic download and installation
    // User MUST explicitly choose to install updates
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;

    logState("feed-configured", { feedURL });
  } catch (error) {
    log.warn("Failed to configure auto-updater:", error);
  }
}

/**
 * Manually check for updates by fetching the RELEASES file
 * Returns version info without downloading anything
 */
async function checkVersionManually(): Promise<{
  hasUpdate: boolean;
  latestVersion?: string;
}> {
  // Get the RELEASES file URL from centralized config
  const releasesUrl = IapProctorUrls.releases(process.platform, process.arch);

  const https = require("https");
  const http = require("http");
  const httpModule = releasesUrl.startsWith("https") ? https : http;

  return new Promise((resolve, reject) => {
    const request = httpModule.get(releasesUrl, (res: any) => {
      // Handle non-200 responses
      if (res.statusCode !== 200) {
        reject(
          new Error(
            `Update server returned error (${res.statusCode}). Please check your internet connection or try again later.`
          )
        );
        return;
      }

      let data = "";
      res.on("data", (chunk: any) => (data += chunk));
      res.on("end", () => {
        try {
          // Parse RELEASES file format: <hash> <filename> <size>
          const lines = data.trim().split("\n");
          if (lines.length === 0) {
            resolve({ hasUpdate: false });
            return;
          }

          // Get the latest version from the filename (e.g., "Wingspan-2.7.2-full.nupkg")
          const latestLine = lines[0];
          const match = latestLine.match(/-([\d.]+)-(full|delta)\.nupkg/);
          if (!match) {
            resolve({ hasUpdate: false });
            return;
          }

          const latestVersion = match[1];
          const currentVersion = app.getVersion();

          // Simple version comparison
          const hasUpdate = latestVersion !== currentVersion;
          resolve({ hasUpdate, latestVersion });
        } catch (err) {
          reject(
            new Error(
              "Unable to retrieve update information from the server. Please try again later."
            )
          );
        }
      });
    });

    // Handle network errors with user-friendly messages
    request.on("error", (err: any) => {
      let userMessage = "Unable to connect to the update server. ";

      if (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN") {
        userMessage += "Please check your internet connection and try again.";
      } else if (err.code === "ECONNREFUSED") {
        userMessage +=
          "The update server is not responding. Please try again later.";
      } else if (err.code === "ETIMEDOUT" || err.code === "ESOCKETTIMEDOUT") {
        userMessage +=
          "Connection timed out. Please check your network and try again.";
      } else if (err.code === "ECONNRESET") {
        userMessage += "Connection was interrupted. Please try again.";
      } else {
        userMessage +=
          "Please check your network connection and try again later.";
      }

      reject(new Error(userMessage));
    });

    // Add timeout
    request.setTimeout(10000, () => {
      request.destroy();
      reject(
        new Error(
          "Update check timed out. Please check your internet connection and try again."
        )
      );
    });
  });
}

/**
 * Check for updates and prompt user
 * Only downloads if user explicitly confirms
 * Returns status object indicating the result
 */
export async function checkForUpdates(win: BrowserWindow): Promise<{
  success: boolean;
  cancelled?: boolean;
  message?: string;
}> {
  try {
    if (!app.isPackaged) {
      if (!examInProgress()) {
        dialog.showMessageBox(win, {
          type: "info",
          title: "Update Check",
          message: "Auto-update is only available in packaged builds.",
          buttons: ["OK"],
        });
      }
      return { success: false, message: "Not in packaged build" };
    }

    if (isCheckingForUpdate) {
      if (!examInProgress()) {
        dialog.showMessageBox(win, {
          type: "info",
          title: "Update Check in Progress",
          message: "An update check is already in progress. Please wait.",
          buttons: ["OK"],
        });
      }
      return { success: false, message: "Update check already in progress" };
    }

    // Reset update state
    updateDownloaded = false;
    isCheckingForUpdate = true;

    logState("checking-for-update");
    win.webContents.send("IAP:UPDATE_CHECKING");

    try {
      const checkVersion = await checkVersionManually();

      isCheckingForUpdate = false;

      if (!checkVersion.hasUpdate) {
        logState("update-not-available");
        win.webContents.send("IAP:UPDATE_NOT_AVAILABLE");
        if (!examInProgress()) {
          dialog.showMessageBox(win, {
            type: "info",
            title: "No Updates",
            message: "You are already running the latest version.",
            buttons: ["OK"],
          });
        }
        return { success: false, message: "No updates available" };
      }

      // Update is available - ask user BEFORE downloading
      logState("update-available", { availableVersion: checkVersion.latestVersion });
      win.webContents.send("IAP:UPDATE_AVAILABLE");

      // During an active exam, do NOT block the candidate with a confirm dialog.
      // The renderer can listen for IAP:UPDATE_AVAILABLE and surface a non-blocking
      // prompt after the exam ends, or ignore it entirely.
      if (examInProgress()) {
        isCheckingForUpdate = false;
        log.info("update-available-suppressed-during-exam", {
          availableVersion: checkVersion.latestVersion,
        });
        return {
          success: false,
          cancelled: true,
          message: "Update available but exam in progress",
        };
      }

      const result = await dialog.showMessageBox(win, {
        type: "info",
        title: "Update Available",
        message: `A new version (${checkVersion.latestVersion}) is available. Would you like to restart and install it now?\n\nNote: The app will close and restart to apply the update.`,
        buttons: ["Update Now", "Not Now"],
        defaultId: 1, // Default to "Not Now"
        cancelId: 1,
      });

      if (result.response !== 0) {
        isCheckingForUpdate = false;
        return {
          success: false,
          cancelled: true,
          message: "User cancelled update",
        };
      }

      // User confirmed - NOW we can configure and download
      isCheckingForUpdate = true;
      logState("download-starting", {
        availableVersion: checkVersion.latestVersion,
      });
      win.webContents.send("IAP:UPDATE_DOWNLOADING");

      // Configure auto-updater before downloading
      configureAutoUpdater();

      let lastProgressEvent: any = null;
      let downloadStartTs = Date.now();

      // Set up one-time event listeners for actual download
      const errorHandler = (error: any) => {
        isCheckingForUpdate = false;

        const stalledForMs = Date.now() - downloadStartTs;
        const errorMessage = error?.message ?? String(error);
        const isNetwork =
          typeof errorMessage === "string" &&
          (errorMessage.includes("net::") ||
            errorMessage.includes("ENOTFOUND") ||
            errorMessage.includes("ECONNREFUSED") ||
            errorMessage.includes("ETIMEDOUT") ||
            errorMessage.includes("network") ||
            errorMessage.toLowerCase().includes("connection"));

        logUpdateFailed(
          isNetwork ? "network" : "downloader-error",
          errorMessage,
          {
            errorCode: error?.code,
            errorStack: error?.stack,
            stalledForMs,
            bytesAtStall: lastProgressEvent?.transferred ?? 0,
            totalBytes: lastProgressEvent?.total ?? 0,
            availableVersion: checkVersion.latestVersion,
          },
        );

        // Determine error message based on error type
        let userMessage = `Failed to download update: ${error.message}`;
        let detailMessage = "Please try again.";

        // Check for network-related errors
        if (
          error.message &&
          (error.message.includes("net::") ||
            error.message.includes("ENOTFOUND") ||
            error.message.includes("ECONNREFUSED") ||
            error.message.includes("ETIMEDOUT") ||
            error.message.includes("network") ||
            error.message.toLowerCase().includes("connection"))
        ) {
          userMessage = "Unable to download update - Network connection lost";
          detailMessage =
            "Please check your internet connection and try again.";
        }

        if (!win.isDestroyed()) {
          win.webContents.send("IAP:UPDATE_ERROR", userMessage);
          if (!examInProgress()) {
            dialog.showMessageBox(win, {
              type: "error",
              title: "Update Download Failed",
              message: userMessage,
              detail: detailMessage,
              buttons: ["OK"],
            });
          }
        }
        cleanup();
      };

      let progressInterval: NodeJS.Timeout | null = null;
      let timeoutTimer: NodeJS.Timeout | null = null;
      let simulatedProgress = 0;
      let lastProgressTime = Date.now();

      const progressHandler = (progressObj: any) => {
        lastProgressTime = Date.now(); // Reset timeout on progress
        lastProgressEvent = progressObj;
        log.debug("download-progress", {
          percent: progressObj?.percent,
          transferred: progressObj?.transferred,
          total: progressObj?.total,
          bytesPerSecond: progressObj?.bytesPerSecond,
        });
        if (!win.isDestroyed()) {
          // Clear simulated progress if real progress is received
          if (progressInterval) {
            clearInterval(progressInterval);
            progressInterval = null;
          }
          // progressObj contains: bytesPerSecond, percent, transferred, total
          win.webContents.send("IAP:UPDATE_PROGRESS", {
            percent: progressObj.percent || 0,
            bytesPerSecond: progressObj.bytesPerSecond || 0,
            transferred: progressObj.transferred || 0,
            total: progressObj.total || 0,
          });
        }
      };

      // Fallback: Simulate progress for Squirrel.Windows (doesn't emit progress events)
      const startProgressSimulation = () => {
        logState("simulated-progress-started");
        progressInterval = setInterval(() => {
          if (simulatedProgress < 95) {
            simulatedProgress += Math.random() * 5; // Increment by 0-5%
            if (simulatedProgress > 95) simulatedProgress = 95;

            if (!win.isDestroyed()) {
              win.webContents.send("IAP:UPDATE_PROGRESS", {
                percent: Math.round(simulatedProgress),
                bytesPerSecond: 0,
                transferred: 0,
                total: 0,
              });
            }
          }
        }, 500); // Update every 500ms
      };

      // Timeout: Detect stalled downloads (no progress for 5 minutes)
      const startTimeoutMonitor = () => {
        timeoutTimer = setInterval(() => {
          const timeSinceLastProgress = Date.now() - lastProgressTime;
          if (timeSinceLastProgress > 300000) {
            // 5 minutes
            log.warn("download-timeout", {
              timeSinceLastProgressMs: timeSinceLastProgress,
              lastTransferred: lastProgressEvent?.transferred ?? 0,
              lastTotal: lastProgressEvent?.total ?? 0,
            });
            errorHandler({
              message:
                "Download timeout - Please check your internet connection",
              code: "DOWNLOAD_TIMEOUT",
            });
          }
        }, 10000); // Check every 10 seconds
      };

      const downloadedHandler = (
        event: any,
        releaseNotes: string,
        releaseName: string
      ) => {
        logState("update-downloaded", {
          releaseName,
          downloadTotalMs: Date.now() - downloadStartTs,
        });
        isCheckingForUpdate = false;
        updateDownloaded = true;

        // Clear progress simulation
        if (progressInterval) {
          clearInterval(progressInterval);
          progressInterval = null;
        }

        if (!win.isDestroyed()) {
          // Send 100% progress before showing downloaded message
          win.webContents.send("IAP:UPDATE_PROGRESS", {
            percent: 100,
            bytesPerSecond: 0,
            transferred: 0,
            total: 0,
          });

          win.webContents.send("IAP:UPDATE_DOWNLOADED", {
            releaseNotes,
            releaseName,
          });

          setTimeout(() => {
            if (!win.isDestroyed()) {
              autoUpdater.quitAndInstall(true, true);
            }
            cleanup();
          }, 1500);
        }
      };

      const cleanup = () => {
        if (progressInterval) {
          clearInterval(progressInterval);
          progressInterval = null;
        }
        if (timeoutTimer) {
          clearInterval(timeoutTimer);
          timeoutTimer = null;
        }
        autoUpdater.removeListener("error", errorHandler);
        autoUpdater.removeListener("download-progress", progressHandler);
        autoUpdater.removeListener("update-downloaded", downloadedHandler);
      };

      // Attach listeners for download
      autoUpdater.once("error", errorHandler);
      autoUpdater.on("download-progress", progressHandler);
      autoUpdater.once("update-downloaded", downloadedHandler);

      // Start simulated progress (will be cleared if real progress events come)
      startProgressSimulation();

      // Start timeout monitor to detect stalled downloads
      startTimeoutMonitor();

      // NOW trigger the actual download
      logState("download-started");
      downloadStartTs = Date.now();
      autoUpdater.checkForUpdates();

      // Return success immediately - the download will continue in background
      // and the app will restart automatically when complete
      return { success: true, message: "Update download started" };
    } catch (versionCheckError: any) {
      isCheckingForUpdate = false;

      const errorMessage =
        versionCheckError.message || "Unable to check for updates";

      logUpdateFailed("version-check-failed", errorMessage, {
        errorCode: versionCheckError?.code,
        errorStack: versionCheckError?.stack,
      });

      win.webContents.send("IAP:UPDATE_ERROR", errorMessage);
      if (!examInProgress()) {
        dialog.showMessageBox(win, {
          type: "error",
          title: "Cannot Check for Updates",
          message: errorMessage,
          detail:
            "Please ensure you have a stable internet connection and try again.",
          buttons: ["OK"],
        });
      }
      return {
        success: false,
        message: errorMessage,
      };
    }
  } catch (error: any) {
    isCheckingForUpdate = false;

    const errorMessage =
      error.message ||
      "An unexpected error occurred while checking for updates";

    logUpdateFailed("unexpected-error", errorMessage, {
      errorCode: error?.code,
      errorStack: error?.stack,
    });

    if (!examInProgress()) {
      dialog.showMessageBox(win, {
        type: "error",
        title: "Update Check Failed",
        message: errorMessage,
        detail:
          "Please try again later or contact support if the problem persists.",
        buttons: ["OK"],
      });
    }
    return { success: false, message: errorMessage };
  }
}

/**
 * Get the current update download status
 */
export function isUpdateDownloaded(): boolean {
  return updateDownloaded;
