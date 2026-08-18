;
import { app, dialog, ipcMain, shell, session, BrowserWindow, powerMonitor } from "electron";
import { win } from "@common/root";
import path from "node:path";
import url from "url";
import { createExamWindow, captureExamTokensIfNeeded, initiateGracefulShutdown } from "@iap-proctor/utils/browserWindow";
import { initializeVersionCheck } from "@iap-proctor/utils/versioncheck";
import { runVmDetection } from "@iap-proctor/utils/vmDetection";
import { IapProctorUrls } from "@iap-proctor/config/urls";
import {
  checkForUpdates,
  cleanupStagedUpdates,
  isUpdateDownloaded,
} from "@iap-proctor/utils/autoUpdater";
import {
  getActiveApps,
  startActiveAppsWatcher,
  setActiveAppsDetectionSuspended,
} from "@iap-proctor/utils/activeApps";
import {
  clearClipboard,
  disableClipboardHistory,
  enableClipboardHistory,
} from "@iap-proctor/utils/clipboard";
import {
  startMouseTracking,
  stopMouseTracking,
  resumeMouseTracking,
  setExamInProgress,
  isExamInProgress,
} from "@iap-proctor/utils/mouseTracking";
import {
  getAppVersion,
  getAppName,
  getSystemRam,
  getAppProcessMetrics,
  getAllDisplayMonitors,
  setupDisplayChangeListeners,
} from "@iap-proctor/utils/systemInfo";
import { startProcessMetricsWatcher } from "@iap-proctor/utils/processMetrics";
import { attachWindowCrashHandlers } from "@iap-proctor/utils/crashHandlers";
import { getUploadManifest } from "@iap-proctor/utils/s3UploadService";
import log from "electron-log/main";
import {
  initializeAnomalyLogger,
  getAnomalyLogger,
  AnomalyType,
} from "@iap-proctor/utils/anomalyLoggerV2";
import {
  captureScreenshotOnce,
} from "@iap-proctor/utils/screenshotCapture";
import { getExamAPIInterceptor } from "@iap-proctor/utils/apiInterceptor";
import {
  LOGIN_CALLBACK_TIMEOUT_MS,
  startLoginFlow,
  cancelLogin,
  isLoginInProgress,
  getActualPort,
  getOAuthConfig,
  setAuthTokens,
  getAuthTokens,
  clearAuthTokens,
  logoutKeycloak,
  requiresLogin,
  buildElectronAuthUrl,
  exchangeCodeForTokensElectron,
} from "@iap-proctor/utils/auth";
import { setupSessionAuth } from "@iap-proctor/utils/sessionAuth";

let loginWindow: BrowserWindow | null = null;
// Throttle repeated focus-loss evidence (log entry + screenshot) so rapid
// blur<->focus flapping doesn't spam the anomaly log or the S3 upload queue.
const WINDOW_BLUR_EVIDENCE_THROTTLE_MS = 5000;

// Set once the candidate exits the app (or the window is being closed). While
// this is true we stop re-asserting focus on the exam window so the exit flow
// can hide/minimize/close the exam browser view without being fought.
let examExitInProgress = false;

// True while the OS screen is locked (Win+L). A lock fires a normal window
// `blur`, but the lock screen runs on a secure desktop where a normal app is
// not allowed to take focus. Fighting it there leaves the window minimized on
// unlock, so while locked we suspend the always-focus logic and blur logging;
// the unlock handler restores the exam window cleanly.
let screenLocked = false;

let iapProctorData: any = null;
let iapConfig: {
  name?: string;
  url?: string;
  code?: string;
  org?: string;
  rootOrg?: string;
} | null = null;

function restoreExamWindowFocus(targetWindow: BrowserWindow): void {
  if (targetWindow.isDestroyed()) return;

  if (app.isPackaged) {
    targetWindow.setAlwaysOnTop(true, "screen-saver");
    targetWindow.setKiosk(true);
    targetWindow.setSkipTaskbar(true);
  }

  if (targetWindow.isMinimized()) targetWindow.restore();
  if (!targetWindow.isVisible()) targetWindow.show();
  targetWindow.focus();
}

export const setIapConfig = (data: any) => {
  iapConfig = {
    name: data.name,
    url: data.url,
    code: data.code,
    org: data.org,
    rootOrg: data.rootOrg,
  };
};

export const getIapConfig = () => {
  return iapConfig;
};

export async function iapProctorInitialize() {
  log.info("WingSpan Proctor initialized");

  // Initialize anomaly logger
  initializeAnomalyLogger(app.getVersion());
  const anomalyLogger = getAnomalyLogger();
  const apiInterceptor = getExamAPIInterceptor();

  const originalShowMessageBox = dialog.showMessageBox;
  dialog.showMessageBox = function (windowOrOptions: any, options?: any) {
    const opts = options || windowOrOptions;

    // Check if it's the update dialog from update-electron-app
    if (
      opts?.title === "Application Update" ||
      (opts?.detail &&
        opts.detail.includes("Restart the application to apply the updates"))
    ) {
      return Promise.resolve({ response: 0, checkboxChecked: false });
    }

    // Allow other dialogs to show normally
    return originalShowMessageBox.call(windowOrOptions, options);
  };

  // System information handlers
  ipcMain.on("IAP:VERSION_REQUEST", getAppVersion);
  ipcMain.on("IAP:GET_APP_NAME", getAppName);
  ipcMain.on("IAP:GET_SYSTEM_RAM", getSystemRam);
  ipcMain.on("IAP:GET_APP_METRICS", getAppProcessMetrics);
  ipcMain.on("IAP:GET_ALL_DISPLAY_MONITORS", () => getAllDisplayMonitors(win));

  // Setup display change listeners
  setupDisplayChangeListeners(win);

  // Listen for exam start API interception from webRequest

  // Exam start handler
  ipcMain.on("IAP:START_EXAM", (event, data) => {
    const examUrl = iapConfig?.url;

    // Refresh the VM verdict for THIS session so multiple candidates sharing
    // one running app each get their own fresh capture. Resolves before the
    // exam's START API is intercepted (where the verdict is logged).
    void runVmDetection();

    win.setContentProtection(app.isPackaged);
    win.setAlwaysOnTop(app.isPackaged, "screen-saver");
    win.setKiosk(app.isPackaged);
    win.setSkipTaskbar(app.isPackaged);

    // Enable mouse tracking when exam starts
    setExamInProgress(win, true);

    // Log exam start before creating heavy resources so the messages
    // are written even if createExamWindow throws or blocks.
    log.info("START EXAM CLICKED");
    log.info("Exam starting with URL:", examUrl);

    try {
      createExamWindow(examUrl);
      log.info("Exam window created successfully");
    } catch (err) {
      log.error("Failed to create exam window:", err);
    }
  });

  // Active apps monitoring
  ipcMain.on("IAP:GET_ACTIVE_APPS", async (event) => {
    const userApps = await getActiveApps();
    event.reply("IAP:ACTIVE_APPS_RESPONSE", userApps);
  });

  // Return the list of S3 uploads that have happened this session
  ipcMain.handle("IAP:GET_UPLOAD_MANIFEST", () => {
    return getUploadManifest();
  });

  // Start background watcher to broadcast active app changes
  const stopActiveAppsWatcher = startActiveAppsWatcher(win);
  const stopProcessMetricsWatcher = startProcessMetricsWatcher(win);
  const detachWindowCrashHandlers = attachWindowCrashHandlers(win);
  win.on("closed", () => {
    stopActiveAppsWatcher();
    stopProcessMetricsWatcher();
    detachWindowCrashHandlers();
  });

  // App exit handler - clean up and log exam end
  ipcMain.on("IAP:EXIT_APP", async () => {
    // The candidate is exiting: stop the always-focus blur logic from fighting
    // the shutdown so the exam browser view can be hidden/minimized/closed.
    examExitInProgress = true;

    // Log the candidate out of Keycloak BEFORE closing so the session is freed
    // promptly (single-session). Bounded + non-fatal so it can't block the quit.
    // Result is written to electron-log (persists after the app closes) so the
    // logout outcome is verifiable even though the window is gone.
    await captureExamTokensIfNeeded();
    const logoutResult = await logoutKeycloak();
    log.info("[IAP] Keycloak logout on exit:", logoutResult);

    // End anomaly logging — include logout result in the final EXAM_END entry.
    // Await so EXAM_END and the final S3 upload complete before app.quit().
    await anomalyLogger.endExamLogging({ keycloakLogout: logoutResult });

    stopActiveAppsWatcher();
    stopProcessMetricsWatcher();
    detachWindowCrashHandlers();

    if (!isUpdateDownloaded()) {
      cleanupStagedUpdates();
    }
    initiateGracefulShutdown(5000);
  });

  // Safety net: if the user closes the window directly (Alt+F4, window X, OS
  // shutdown) without going through IAP:EXIT_APP, endExamLogging is never
  // called and EXAM_END is never written. Catch it here.
  // endExamLogging sets isLoggingActive=false synchronously after writing
  // EXAM_END, so if IAP:EXIT_APP already ran this is a no-op.
  app.on("before-quit", async (event) => {
    // The window is closing: yield the always-focus blur logic (see IAP:EXIT_APP).
    examExitInProgress = true;
    if (!anomalyLogger.isActive()) return;
    event.preventDefault();
    try {
      await captureExamTokensIfNeeded();
      const logoutResult = await logoutKeycloak();
      log.info("[IAP] Keycloak logout on before-quit:", logoutResult);
      await anomalyLogger.endExamLogging({ keycloakLogout: logoutResult });
    } catch (err) {
      log.error("[IAP] Error in before-quit cleanup:", err);
    }
    app.exit(0);
  });

  // API version handler
  ipcMain.handle("IAP:GET_APP_VERSION", () => {
    return app.getVersion();
  });

  ipcMain.handle("IAP:GET_API_VERSION", () => {
    const data = getIapProctorData();
    return data?.apiVersion || null;
  });

  // Clean up any leftover staged updates on startup (silently, no dialogs)
  if (app.isPackaged) {
    cleanupStagedUpdates();
  }

  // Manual update check when user triggers it
  ipcMain.handle("IAP:UPDATE_APP", async () => {
    return await checkForUpdates(win);
  });

  // Mouse tracking handlers
  ipcMain.on("IAP:STOP_MOUSE_TRACKING", stopMouseTracking);
  ipcMain.on("IAP:START_MOUSE_TRACKING", () => resumeMouseTracking(win));

  // Clipboard handlers
  ipcMain.on("IAP:CLEAR_CLIPBOARD", clearClipboard);
  ipcMain.on("IAP:DISABLE_CLIPBOARD_HISTORY", disableClipboardHistory);
  ipcMain.on("IAP:ENABLE_CLIPBOARD_HISTORY", enableClipboardHistory);

  // ============================================
  // OAuth Login Handlers
  // ============================================

  // Check if login is required for the current URL
  ipcMain.handle("IAP:CHECK_LOGIN_REQUIRED", () => {
    const url = iapConfig?.url || "";
    return requiresLogin(url);
  });

  // Start OAuth login flow
  ipcMain.handle("IAP:START_LOGIN", async () => {
    try {
      if (isLoginInProgress()) {
        return { success: false, error: "Login already in progress" };
      }

      win.webContents.send("IAP:LOGIN_STATUS", {
        status: "starting",
        message: "Preparing secure login...",
      });

      // Start login flow with dynamic port
      const { authUrl, tokenPromise } = await startLoginFlow();
      const deadlineEpochMs = Date.now() + LOGIN_CALLBACK_TIMEOUT_MS;

      // Notify renderer that browser is being opened (legacy status kept for back-compat)
      win.webContents.send("IAP:LOGIN_STATUS", {
        status: "browser-opened",
        message: "Complete login in your browser",
        deadlineEpochMs,
      });

      // Open in default browser
      await shell.openExternal(authUrl);
      log.info(`[IAP][login] openExternal-resolved`);

      win.webContents.send("IAP:LOGIN_STATUS", {
        status: "awaiting-callback",
        message: "Waiting for you to finish signing in",
        deadlineEpochMs,
      });

      // Wait for tokens
      const tokens = await tokenPromise;

      // Store tokens
      setAuthTokens(tokens);

      // Setup session auth (cookies)
      await setupSessionAuth(
        tokens.access_token,
        tokens.id_token,
        tokens.refresh_token,
        tokens.session_state,
      );

      // Notify renderer of success
      win.webContents.send("IAP:LOGIN_STATUS", {
        status: "success",
        message: "Login successful",
      });

      // FE-4: do NOT return tokens to the renderer. They're already stored
      // main-side (setAuthTokens) and injected into the exam view by the main
      // process; the renderer only needs the success flag.
      return { success: true };
    } catch (error: any) {
      log.error("Login error:", error);
      cancelLogin();
      return { success: false, error: error.message };
    }
  });

  // Cancel ongoing login
  ipcMain.handle("IAP:CANCEL_LOGIN", () => {
    cancelLogin();
    return { success: true };
  });

  // Get login status
  ipcMain.handle("IAP:GET_LOGIN_STATUS", () => {
    const tokens = getAuthTokens();
    return {
      isLoggedIn: !!tokens?.access_token,
      isLoginInProgress: isLoginInProgress(),
    };
  });

  // Logout — terminate the Keycloak session (back-channel), then clear tokens.
  ipcMain.handle("IAP:LOGOUT", async () => {
    return await logoutKeycloak();
  });

  // Get OAuth config (for debugging)
  ipcMain.handle("IAP:GET_OAUTH_CONFIG", () => {
    return getOAuthConfig();
  });

  // FE-4: IAP:GET_TOKENS and IAP:GET_TOKEN_INJECTION_SCRIPT handlers removed.
  // They returned access/refresh tokens (and a localStorage-injection script)
  // to the renderer over IPC. Tokens stay in the main process; auto-login is
  // performed by injecting directly into the exam WebContentsView in
  // utils/browserWindow.ts (which calls generateTokenInjectionScript itself).

  // Throttle timestamp for focus-loss evidence.
  let lastWindowBlurEvidenceAt = 0;

  // [DISABLED] Blur and focus-loss detection removed — just forward event to renderer
  win.on("blur", () => {
    win.webContents.send("window-blur");
  });

  win.on("focus", () => {
    win.webContents.send("window-focus");
  });

  // [DISABLED] Screen lock/unlock detection removed entirely
}

export const setIapProctorData = (data: any) => {
  iapProctorData = data;
};

export const getIapProctorData = () => {
  return iapProctorData;
};

export const loadIapProctorApp = async () => {
  win.setSize(1280, 800);
  win.center();
  win.setMenu(null);

  await initializeVersionCheck();

  // Kick off VM detection (capture-only, non-blocking). The verdict is cached
  // in the main process and attached to the EXAM_START_API proctor log later.
  // Fire-and-forget: it resolves well before an exam can start.
  void runVmDetection();

  if (!app.isPackaged) {
    // Load from localhost during development using centralized config
    const devUrl = IapProctorUrls.devServer();
    win.loadURL(devUrl).catch((err) => {
      console.log("Failed to load dev server:", err);
      // Fallback to production build if dev server is not running
      const filePath = path.join(__dirname, "assets/iap-proctor/index.html");
      win.loadURL(
        url.format({ pathname: filePath, protocol: "file:", slashes: true }),
      );
    });
  } else {
    // Load from file in production
    const filePath = path.join(__dirname, "assets/iap-proctor/index.html");
    win.loadURL(
      url.format({ pathname: filePath, protocol: "file:", slashes: true }),
    );
  }
}