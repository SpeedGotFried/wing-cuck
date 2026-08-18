}
import { ipcRenderer, contextBridge } from "electron";
import { IUserProfile, NsApp } from "@common/models/common.model";

contextBridge.exposeInMainWorld("commonRef", {
  UPDATE_DOMAIN: (obj: NsApp.Tenant) => {
    ipcRenderer.send("UPDATE_DOMAIN", { tenantData: obj, initialise: true });
  },
});
contextBridge.exposeInMainWorld("desktopAppRef", {
  DOWNLOAD_REQUESTED: (
    data: string | { lexId: string; downloadUrl: string; size: number },
  ) => {
    let downloadData: { lexId: string; downloadUrl?: string; size?: number };
    if (typeof data === "string") {
      downloadData = { lexId: data };
    } else {
      downloadData = data;
    }
    console.log("START_DOWNLOAD", downloadData);
    ipcRenderer.send("START_DOWNLOAD", downloadData);
    window.postMessage({ requestId: "DOWNLOADBTN_CLICKED" }, "*");
  },
  OVERRIDE_DOWNLOAD: (data: {
    lexId: string;
    playlistId?: string;
    downloadUrl?: string;
    size?: number;
  }) => {
    const downloadData = { ...data, override: true };
    if (downloadData.playlistId) {
      downloadData.lexId = "";
    }
    console.log("OVERRIDE_DOWNLOAD", downloadData);
    ipcRenderer.send("START_DOWNLOAD", downloadData);
    window.postMessage({ requestId: "DOWNLOADBTN_CLICKED" }, "*");
  },
  AUTHENTICATION_TOKEN: (data: { token: string }) => {
    ipcRenderer.send("TOKEN", data);
  },
  PAUSE_DOWNLOAD: (data: { identifier: string }) => {
    ipcRenderer.send("PAUSE_DOWNLOAD", data.identifier);
  },
  RESUME_DOWNLOAD: (data: { identifier: string }) => {
    ipcRenderer.send("RESUME_DOWNLOAD", data.identifier);
  },
  CANCEL_DOWNLOAD: (data: { identifier: string }) => {
    ipcRenderer.send("CANCEL_DOWNLOAD", data.identifier);
  },
  DELETE_DOWNLOAD: (data: { identifier: string }) => {
    ipcRenderer.send("DELETE_DOWNLOAD", data.identifier);
  },
  OFFLINE_PLAYER_LOADED: (data: { eventName: string }) => {
    if (data?.eventName === "downloadList") {
      // send contents to list inside data
      ipcRenderer.send("SEND_DOWNLOAD_LIST_DATA");
    }
  },

  OFFLINE_HOME_LOADED: (data: { eventName: string }) => {
    if (data?.eventName === "offlineHomeDetails") {
      // send contents to list inside data
      ipcRenderer.send("SEND_OFFLINE_USER_DETAILS");
    }
  },

  TELEMETRY_V8: (data: any) => {
    ipcRenderer.send("TELEMETRY_V8", JSON.stringify(data.DATA));
  },
  QUIZ_SUBMIT: (data: any) => {
    ipcRenderer.send("QUIZ_SUBMIT", data.DATA);
  },
  REAL_TIME_PROGRESS_V8: (data: any) => {
    ipcRenderer.send("REAL_TIME_PROGRESS_V8", data);
  },
  CONTINUE_LEARNING: (data: any) => {
    ipcRenderer.send("CONTINUE_LEARNING", data.data);
  },
  NAVIGATION_DETAILS: (data: {
    upcomingRoute: {
      resourceId: string;
      collectionId: string;
      location: string;
    };
    currentRoute: {
      resourceId: string;
      collectionId: string;
      location: string;
    };
  }) => {
    if (data?.upcomingRoute?.location === "viewer") {
      ipcRenderer.send("SEND_DATA_TO_VIEWER", data);
    }
  },
  LOCATION_DETAILS: (data: { location: string }) => {
    ipcRenderer.send("LOCATION_DETAILS", data);
  },
  SWITCH_TO_OFFLINE_PLAYER: (goToOfflinePlayer: boolean) => {
    ipcRenderer.send("LOAD-OFFLINE-PLAYER", goToOfflinePlayer);
  },
  USER_DETAILS: (userData: IUserProfile) => {
    ipcRenderer.send("UPDATE_DOMAIN", {
      tenantData: { url: window.location.origin },
    });
    ipcRenderer.send("USER_DETAILS", userData);
  },
  DOWNLOAD_STATUS: () => {
    ipcRenderer.send("DOWNLOAD_STATUS");
  },
  GET_INTERACTION_DATA: (data: { identifier: string }) => {
    ipcRenderer.send("GET_INTERACTION_DATA", data);
  },
  CURRENT_THEME: (data: {
    theme: { themeClass: string; darkMode: string };
  }) => {
    ipcRenderer.send("UPDATE_THEME", data.theme);
  },
  SPLASH_FINISHED: () => {
    ipcRenderer.send("SPLASH_FINISHED");
  },
});

contextBridge.exposeInMainWorld("iapProctorRef", {
  IAP_ANOMALY_DETECTED: () => {
    ipcRenderer.send("IAP:ANOMALY_DETECTED");
  },
  // Called from choose-domain.html to set IAP domain
  IAP_VERSION: () => {
    ipcRenderer.send("IAP:VERSION_REQUEST");
  },

  IAP_ON_VERSION_RESPONSE: (callback: (version: string) => void) => {
    ipcRenderer.on("IAP:VERSION_RESPONSE", (event, version: string) => {
      callback(version);
    });
  },

  // ============================================
  // OAuth Login APIs
  // ============================================

  // Check if login is required for the current URL
  IAP_CHECK_LOGIN_REQUIRED: () => {
    return ipcRenderer.invoke("IAP:CHECK_LOGIN_REQUIRED");
  },

  // Start OAuth login flow
  IAP_START_LOGIN: () => {
    return ipcRenderer.invoke("IAP:START_LOGIN");
  },

  // Cancel ongoing login
  IAP_CANCEL_LOGIN: () => {
    return ipcRenderer.invoke("IAP:CANCEL_LOGIN");
  },

  // Get login status
  IAP_GET_LOGIN_STATUS: () => {
    return ipcRenderer.invoke("IAP:GET_LOGIN_STATUS");
  },

  // Logout
  IAP_LOGOUT: () => {
    return ipcRenderer.invoke("IAP:LOGOUT");
  },

  // Get OAuth config (for debugging)
  IAP_GET_OAUTH_CONFIG: () => {
    return ipcRenderer.invoke("IAP:GET_OAUTH_CONFIG");
  },

  // FE-4: IAP_GET_TOKENS / IAP_GET_TOKEN_INJECTION_SCRIPT intentionally removed.
  // They exposed access/refresh tokens to any script in the renderer. Auto-login
  // does not need them — the main process injects tokens directly into the exam
  // WebContentsView (see utils/browserWindow.ts).

  // Listen for login status updates
  IAP_ON_LOGIN_STATUS: (
    callback: (status: { status: string; message: string }) => void,
  ) => {
    ipcRenderer.on("IAP:LOGIN_STATUS", (event, data) => {
      callback(data);
    });
  },

  IAP_GET_APP_NAME: () => {
    ipcRenderer.send("IAP:GET_APP_NAME");
  },

  IAP_ON_APP_NAME_RESPONSE: (callback: (appName: string) => void) => {
    ipcRenderer.on("IAP:APP_NAME_RESPONSE", (event, appName: string) => {
      callback(appName);
    });
  },

  IAP_GET_SYSTEM_RAM: () => {
    ipcRenderer.send("IAP:GET_SYSTEM_RAM");
  },

  IAP_ON_SYSTEM_RAM_RESPONSE: (callback: (ram: string) => void) => {
    ipcRenderer.on("IAP:SYSTEM_RAM_RESPONSE", (event, ram: string) => {
      callback(ram);
    });
  },

  IAP_GET_ALL_DISPLAY_MONITORS: () => {
    ipcRenderer.send("IAP:GET_ALL_DISPLAY_MONITORS");
  },

  IAP_ON_ALL_DISPLAY_MONITORS_RESPONSE: (
    callback: (monitors: any[]) => void,
  ) => {
    ipcRenderer.on(
      "IAP:ALL_DISPLAY_MONITORS_RESPONSE",
      (event, monitors: any[]) => {
        callback(monitors);
      },
    );
  },

  IAP_GET_ACTIVE_APPS: () => {
    ipcRenderer.send("IAP:GET_ACTIVE_APPS");
  },

  IAP_ON_ACTIVE_APPS_RESPONSE: (callback: (apps: any[]) => void) => {
    ipcRenderer.on("IAP:ACTIVE_APPS_RESPONSE", (event, apps: any[]) => {
      callback(apps);
    });
  },
  IAP_ON_ACTIVE_APPS_CHANGED: (callback: (apps: any[]) => void) => {
    ipcRenderer.on("IAP:ACTIVE_APPS_CHANGED", (event, apps: any[]) => {
      callback(apps);
    });
  },
  IAP_ON_ANOMALY_OCCURRED: (callback: () => void) => {
    ipcRenderer.on("IAP:ANOMALY_OCCURRED", () => callback());
  },
  IAP_ON_EXAM_RESUMED: (callback: () => void) => {
    ipcRenderer.on("IAP:EXAM_RESUMED", () => callback());
  },

  IAP_ON_EXAM_VIEW_HIDDEN: (callback: (isHidden: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: any) => {
      callback(Boolean(value));
    };

    ipcRenderer.on("IAP:EXAM_VIEW_HIDDEN", handler);
    // return unsubscribe function for renderer to call when no longer needed
    return () => {
      ipcRenderer.removeListener("IAP:EXAM_VIEW_HIDDEN", handler);
    };
  },

  IAP_ON_EXAM_VIEW_HIDDEN_ONCE: (callback: (isHidden: boolean) => void) => {
    ipcRenderer.once("IAP:EXAM_VIEW_HIDDEN", (_e, value) => {
      callback(Boolean(value));
    });
  },

  IAP_START_EXAM: (data: { url?: string; examId?: string }) => {
    ipcRenderer.send("IAP:START_EXAM", data);
  },

  IAP_GET_TOP_NAV_HEIGHT: () => {
    ipcRenderer.send("IAP:GET_TOP_NAV_HEIGHT");
  },

  IAP_SEND_TOP_NAV_HEIGHT: (height: number) => {
    ipcRenderer.send("IAP:TOP_NAV_HEIGHT_RESPONSE", height);
  },

  IAP_HIDE_BROWSER_VIEW: () => {
    ipcRenderer.send("IAP:HIDE_BROWSER_VIEW");
  },

  IAP_SHOW_BROWSER_VIEW: () => {
    ipcRenderer.send("IAP:SHOW_BROWSER_VIEW");
  },

  onWindowBlur: (callback: () => void) => {
    ipcRenderer.on("window-blur", () => callback());
  },

  onMouseLeftWindow: (
    callback: (data: {
      cursorPosition: { x: number; y: number };
      windowBounds: { x: number; y: number; width: number; height: number };
    }) => void,
  ) => {
    ipcRenderer.on("IAP:MOUSE_LEFT_WINDOW", (_event, data) => callback(data));
  },

  IAP_STOP_MOUSE_TRACKING: () => {
    ipcRenderer.send("IAP:STOP_MOUSE_TRACKING");
  },

  IAP_START_MOUSE_TRACKING: () => {
    ipcRenderer.send("IAP:START_MOUSE_TRACKING");
  },

  IAP_GET_APP_VERSION: () => {
    return ipcRenderer.invoke("IAP:GET_APP_VERSION");
  },

  IAP_GET_API_VERSION: () => {
    return ipcRenderer.invoke("IAP:GET_API_VERSION");
  },

  IAP_UPDATE_APP: () => {
    return ipcRenderer.invoke("IAP:UPDATE_APP");
  },

  IAP_EXIT_APP: () => {
    ipcRenderer.send("IAP:EXIT_APP");
  },

  IAP_ON_SHOW_CLOSING_LOADING: (callback: () => void) => {
    ipcRenderer.on("IAP:SHOW_CLOSING_LOADING", () => callback());
  },
  IAP_CLOSE_EXAM_REQUEST: () => {
    ipcRenderer.send("IAP:CLOSE_EXAM_REQUEST");
  },
  IAP_CLOSING_LOADING_SHOWN: () => {
    ipcRenderer.send("IAP:CLOSING_LOADING_SHOWN");
  },
  IAP_REFRESH_EXAM_WINDOW: () =>
    ipcRenderer.invoke("IAP:EXAM_WINDOW_REFRESH") as Promise<
      { ok: true } | { ok: false; reason: string }
    >,

  onDownloadProgress: (
    callback: (progress: {
      percent: number;
      bytesPerSecond: number;
      transferred: number;
      total: number;
    }) => void,
  ) => {
    ipcRenderer.on("IAP:UPDATE_PROGRESS", (_event, progress) =>
      callback(progress),
    );
  },

  onUpdateError: (callback: (errorMessage: string) => void) => {
    ipcRenderer.on("IAP:UPDATE_ERROR", (_event, errorMessage) =>
      callback(errorMessage),
    );
  },

  onAppMetrics: (callback: (snapshot: unknown) => void) => {
    ipcRenderer.on("IAP:APP_METRICS", (_event, snapshot) => callback(snapshot));
  },

  getAppMetrics: (): Promise<unknown> =>
    new Promise((resolve) => {
      ipcRenderer.once("IAP:APP_METRICS_RESPONSE", (_event, snapshot) =>
        resolve(snapshot),
      );
      ipcRenderer.send("IAP:GET_APP_METRICS");
    }),

  getUploadManifest: () => ipcRenderer.invoke("IAP:GET_UPLOAD_MANIFEST"),
});

ipcRenderer.on("loadOfflineDownload", (event, message) => {
  window.postMessage(
    { requestId: "NAVIGATE", location: "desktop-offline" },
    "*",
  );
});

window.addEventListener("online", () => {
  ipcRenderer.send("CHECK-NETWORK");
});

window.addEventListener("offline", () => {
  ipcRenderer.send("CHECK-NETWORK");
})