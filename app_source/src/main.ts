)
import { DEV_MODE } from "@common/utils/constants";

// 1) Block Node.js debugging (main process debugging)
const hasNodeInspect = process.execArgv.some(
  (arg) => arg.startsWith("--inspect") || arg.startsWith("--inspect-brk"),
);

if (!DEV_MODE && hasNodeInspect) {
  console.error("Debugging is not allowed. Exiting.");
  process.exit(1);
}

// 2) Check NODE_OPTIONS environment variable
if (
  !DEV_MODE &&
  process.env.NODE_OPTIONS &&
  /--inspect/.test(process.env.NODE_OPTIONS)
) {
  console.error("NODE_OPTIONS contains inspect. Exiting.");
  process.exit(1);
}

import { app, BrowserWindow, ipcMain } from "electron";
import { execFileSync } from "child_process";
import { existsSync } from "fs";
import path from "path";

// 3) Block Chromium remote debugging port (renderer process debugging)
if (!DEV_MODE && app.commandLine.hasSwitch("remote-debugging-port")) {
  console.error("Remote debugging is not allowed. Exiting.");
  app.exit(1);
}

// 4) Runtime anti-debug. The startup checks above only catch debugger flags
//    set at launch; inspector.url() also detects a V8 inspector activated AFTER
//    launch (via SIGUSR1, process._debugProcess(pid), or programmatic inspector.open()).
//    Note: do NOT check process.debugPort — it defaults to 9229 even when inactive.
const runtimeInspector =
  require("node:inspector") as typeof import("node:inspector");
if (!DEV_MODE) {
  setInterval(() => {
    if (
      process.execArgv.some(
        (arg) => arg.includes("inspect") || arg.includes("debug"),
      ) ||
      app.commandLine.hasSwitch("remote-debugging-port") ||
      app.commandLine.hasSwitch("inspect") ||
      app.commandLine.hasSwitch("inspect-brk") ||
      runtimeInspector.url()
    ) {
      console.error("Inspector activity detected at runtime. Exiting.");
      app.exit(1);
    }
  }, 1000);
}

import { addNavBtns, createWindow, init, setQuit, win } from "@common/root";
const squirrelstartup = require("electron-squirrel-startup");
if (squirrelstartup) {
  app.quit();
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

import log from "electron-log/main";
import { DOMAIN, ROOTORG, setDomain, setSource } from "@common/utils/constants";
import {
  initializeCrashReporting,
  scanAndUploadDumps,
} from "./modules/iap-proctor/utils/crashHandlers";
import { onS3UploadInitialized } from "./modules/iap-proctor/utils/s3UploadService";

// Optional, initialize the logger for any renderer process
log.initialize();
// Quiet the terminal: only warn/error reach the console transport. The file
// transport keeps everything (info/verbose/debug) for diagnostics. This single
// lever silences all the informational `[IAP] ...` / `[AnomalyLoggerV2] ...`
// chatter without touching the individual call sites. Native console.error
// still prints (it is not remapped below), so genuine failures stay visible.
log.transports.console.level = "warn";
log.info("Log from the main process");
console.log = log.log;

// Set up crashReporter + process-level error listeners as early as possible so
// any crash from this point on is captured.
initializeCrashReporting();

import { updateElectronApp, UpdateSourceType } from "update-electron-app";

if (!DOMAIN.includes("localhost")) {
  updateElectronApp({
    updateSource: {
      type: UpdateSourceType.StaticStorage,
      baseUrl: `${DOMAIN}/web/desktop-apps/${ROOTORG}/${process.platform}/${process.arch}`,
    },
    notifyUser: true,
    updateInterval: "5 minutes",
  });
}

import { wingspanInitialize } from "@wingspan/main";
import { addUserPreferredDomain } from "@common/utils/domain";
import { updateSiteConfigForTenant } from "@common/utils/siteConfig";
import {
  iapProctorInitialize,
  loadIapProctorApp,
  setIapConfig,
} from "./modules/iap-proctor/main";
import { NsApp } from "@common/models/common.model";

function ensureWindowsControlPanelIcon() {
  if (process.platform !== "win32") {
    return;
  }
  if (!app.isPackaged) {
    return;
  }

  // In a Squirrel install, resourcesPath is:
  //   %LOCALAPPDATA%\{AppName}\app-{version}\resources
  // The stub launcher and uninstall key both use the folder name two levels up.
  const appVersionDir = path.dirname(process.resourcesPath); // app-{version}
  const appInstallDir = path.dirname(appVersionDir); // %LOCALAPPDATA%\{AppName}
  const squirrelAppName = path.basename(appInstallDir); // e.g. "Wingspan"

  const installedExePath = path.join(appInstallDir, `${squirrelAppName}.exe`);
  if (!existsSync(installedExePath)) {
    return;
  }

  const uninstallKey = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${squirrelAppName}`;
  try {
    execFileSync(
      "reg",
      [
        "add",
        uninstallKey,
        "/v",
        "DisplayIcon",
        "/t",
        "REG_SZ",
        "/d",
        installedExePath,
        "/f",
      ],
      { windowsHide: true },
    );
  } catch (err) {
    console.log(`Failed to set DisplayIcon registry value: ${err}`);
  }
}

app.on("before-quit", () => {
  setQuit(true);
});
app.whenReady().then(() => {
  ensureWindowsControlPanelIcon();
  createWindow();

  // Backfill crash dumps left by a prior (crashed) session, attributed to the
  // owner that session persisted. Runs once at startup, off the exam path, now
  // that `net` is available. Orphans (no owner) are quarantined locally.
  // Dumps whose owner matches the next exam session are re-scanned once
  // credentials become available via the onS3UploadInitialized hook below.
  void scanAndUploadDumps();
  onS3UploadInitialized(() => void scanAndUploadDumps());

  ipcMain.on(
    "UPDATE_DOMAIN",
    async (
      event,
      data: { tenantData: NsApp.Tenant; initialise: boolean; source?: string },
    ) => {
      if (data?.tenantData?.source === "IAP") {
        setIapConfig(data.tenantData);
        loadIapProctorApp();
        setSource(data.tenantData.source);
      } else {
        await updateSiteConfigForTenant(data.tenantData);
        await addUserPreferredDomain(data.tenantData?.url);
        setDomain(data.tenantData?.url);
        if (data.initialise) {
          init();
        }
      }
    },
  );
  addNavBtns(win);
  iapProctorInitialize();
  wingspanInitialize();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      win.show();
    }
  });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
})