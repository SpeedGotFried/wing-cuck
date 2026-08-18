}
import { WebContentsView, ipcMain, app } from "electron";
import { win } from "@common/root";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";
import { ensureVmDetection, clearVmDetection } from "./vmDetection";
import { getSystemSnapshot } from "./systemInfo";
import log from "electron-log/main";
import { getAuthTokens, setAuthTokens, logoutKeycloak } from "./auth";
import { generateTokenInjectionScript } from "./sessionAuth";
import { getIapProctorData } from "../main";
import { setAccessTokenProvider } from "./s3UploadService";
import { detectBackgroundAppActivity } from "./activeApps";
import { isExamInProgress } from "./mouseTracking";

// Hardcoded fallback used only if AppVersionChecker is unreachable or omits the field.
// Source of truth in normal operation: AppVersionChecker /api/version -> userAgent field
// (EXAM_USER_AGENT in AppVersionChecker/.env).
const EXAM_USER_AGENT_FALLBACK =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0";

let examWebContentsView: WebContentsView | null = null;

let topNavHeight = 76;
let appIsQuitting = false;

type OidcStorageName = "localStorage" | "sessionStorage";

interface CapturedOidcEntry {
  key: string;
  value: string;
  storage: OidcStorageName;
  expiresAt?: number;
}

interface OidcTokenSnapshot extends CapturedOidcEntry {
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
  sessionState?: string;
  scope?: string;
  tokenType?: string;
}

const TOKEN_REFRESH_SKEW_SECONDS = 60;

// Snapshot of the exam view's oidc.user entry taken just before hiding the view.
// Re-injected on show only when the current storage entry is missing/older.
let lastCapturedOidcEntry: CapturedOidcEntry | null = null;
let tokenRefreshPromise: Promise<string | null> | null = null;

function toAuthorizationHeader(token: string): string {
  return token.startsWith("Bearer ") ? token : `Bearer ${token}`;
}

function getExpiresAtFromOidcValue(value: string): number | undefined {
  try {
    const parsed = JSON.parse(value) as { expires_at?: unknown };
    return typeof parsed.expires_at === "number"
      ? parsed.expires_at
      : undefined;
  } catch (_e) {
    return undefined;
  }
}

function isAccessTokenUsable(snapshot: OidcTokenSnapshot): boolean {
  if (!snapshot.accessToken) return false;
  if (!snapshot.expiresAt) return true;
  return (
    snapshot.expiresAt - Math.floor(Date.now() / 1000) >
    TOKEN_REFRESH_SKEW_SECONDS
  );
}

function parseOidcStorageKey(
  key: string,
): { authority: string; clientId: string } | null {
  const prefix = "oidc.user:";
  if (!key.startsWith(prefix)) return null;

  const rest = key.slice(prefix.length);
  const separatorIndex = rest.lastIndexOf(":");
  if (separatorIndex <= 0 || separatorIndex === rest.length - 1) return null;

  return {
    authority: rest.slice(0, separatorIndex),
    clientId: rest.slice(separatorIndex + 1),
  };
}

async function readOidcUserFromExamView(): Promise<OidcTokenSnapshot | null> {
  if (!examWebContentsView || examWebContentsView.webContents.isDestroyed()) {
    return null;
  }

  const raw: string | null = await examWebContentsView.webContents
    .executeJavaScript(`
      (function() {
        var stores = [
          { name: 'localStorage', store: localStorage },
          { name: 'sessionStorage', store: sessionStorage }
        ];
        for (var s = 0; s < stores.length; s++) {
          for (var i = 0; i < stores[s].store.length; i++) {
            var k = stores[s].store.key(i);
            if (k && k.startsWith('oidc.user:')) {
              var value = stores[s].store.getItem(k);
              var parsed = {};
              try { parsed = JSON.parse(value || '{}'); } catch(e) {}
              return JSON.stringify({
                key: k,
                value: value,
                storage: stores[s].name,
                accessToken: parsed.access_token || null,
                refreshToken: parsed.refresh_token || null,
                idToken: parsed.id_token || null,
                sessionState: parsed.session_state || null,
                scope: parsed.scope || null,
                tokenType: parsed.token_type || null,
                expiresAt: typeof parsed.expires_at === 'number' ? parsed.expires_at : null
              });
            }
          }
        }
        return null;
      })()
    `);

  if (!raw) return null;

  const parsed = JSON.parse(raw) as Partial<OidcTokenSnapshot> & {
    expiresAt?: number | null;
  };
  if (
    typeof parsed.key !== "string" ||
    typeof parsed.value !== "string" ||
    (parsed.storage !== "localStorage" && parsed.storage !== "sessionStorage")
  ) {
    return null;
  }

  return {
    key: parsed.key,
    value: parsed.value,
    storage: parsed.storage,
    accessToken:
      typeof parsed.accessToken === "string" ? parsed.accessToken : undefined,
    refreshToken:
      typeof parsed.refreshToken === "string" ? parsed.refreshToken : undefined,
    idToken: typeof parsed.idToken === "string" ? parsed.idToken : undefined,
    sessionState:
      typeof parsed.sessionState === "string" ? parsed.sessionState : undefined,
    scope: typeof parsed.scope === "string" ? parsed.scope : undefined,
    tokenType:
      typeof parsed.tokenType === "string" ? parsed.tokenType : undefined,
    expiresAt:
      typeof parsed.expiresAt === "number" ? parsed.expiresAt : undefined,
  };
}

async function writeOidcUserToExamView(
  entry: CapturedOidcEntry,
): Promise<void> {
  if (!examWebContentsView || examWebContentsView.webContents.isDestroyed()) {
    return;
  }

  const storageName =
    entry.storage === "sessionStorage" ? "sessionStorage" : "localStorage";

  await examWebContentsView.webContents.executeJavaScript(`
    (function() {
      var storage = ${JSON.stringify(storageName)} === 'sessionStorage'
        ? sessionStorage
        : localStorage;
      storage.setItem(${JSON.stringify(entry.key)}, ${JSON.stringify(entry.value)});
    })()
  `);
}

async function captureOidcUserFromExamView(): Promise<void> {
  try {
    const snapshot = await readOidcUserFromExamView();
    if (snapshot) {
      lastCapturedOidcEntry = {
        key: snapshot.key,
        value: snapshot.value,
        storage: snapshot.storage,
        expiresAt: snapshot.expiresAt,
      };
    }
  } catch (e) {
    console.error("[IAP] captureOidcUserFromExamView error:", e);
  }
}

async function reinjectCapturedOidcUser(): Promise<void> {
  if (!examWebContentsView || !lastCapturedOidcEntry) return;
  try {
    const current = await readOidcUserFromExamView();
    if (
      current?.value &&
      (!lastCapturedOidcEntry.expiresAt ||
        (current.expiresAt ?? 0) >= lastCapturedOidcEntry.expiresAt)
    ) {
      return;
    }

    if (!lastCapturedOidcEntry.expiresAt) {
      lastCapturedOidcEntry.expiresAt = getExpiresAtFromOidcValue(
        lastCapturedOidcEntry.value,
      );
    }

    await examWebContentsView.webContents.executeJavaScript(
      `
        (function() {
          var storage = ${JSON.stringify(lastCapturedOidcEntry.storage)} === 'sessionStorage'
            ? sessionStorage
            : localStorage;
          var current = storage.getItem(${JSON.stringify(lastCapturedOidcEntry.key)});
          if (current) {
            var currentExp = 0;
            var capturedExp = ${JSON.stringify(lastCapturedOidcEntry.expiresAt ?? 0)};
            try { currentExp = JSON.parse(current).expires_at || 0; } catch(e) {}
            if (!capturedExp || currentExp >= capturedExp) return;
          }
          storage.setItem(${JSON.stringify(lastCapturedOidcEntry.key)}, ${JSON.stringify(lastCapturedOidcEntry.value)});
        })()
      `,
    );
  } catch (e) {
    console.error("[IAP] reinjectCapturedOidcUser error:", e);
  }
}

async function refreshExamOidcTokenOnce(
  snapshot: OidcTokenSnapshot,
): Promise<string | null> {
  if (!snapshot.refreshToken) return null;

  const keyParts = parseOidcStorageKey(snapshot.key);
  if (!keyParts) {
    log.warn("[IAP] Cannot refresh exam token: invalid oidc.user key.");
    return null;
  }

  try {
    const response = await fetch(
      `${keyParts.authority}/protocol/openid-connect/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: keyParts.clientId,
          refresh_token: snapshot.refreshToken,
        }).toString(),
      },
    );

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      log.warn(
        `[IAP] Exam token refresh failed: ${response.status} ${text.slice(0, 200)}`,
      );
      return null;
    }

    const tokenResponse = (await response.json()) as Record<string, unknown>;
    if (typeof tokenResponse.access_token !== "string") {
      log.warn(
        "[IAP] Exam token refresh response did not include access_token.",
      );
      return null;
    }

    const existingUser = JSON.parse(snapshot.value) as Record<string, unknown>;
    const expiresIn =
      typeof tokenResponse.expires_in === "number"
        ? tokenResponse.expires_in
        : 300;
    const refreshedUser = {
      ...existingUser,
      access_token: tokenResponse.access_token,
      id_token:
        typeof tokenResponse.id_token === "string"
          ? tokenResponse.id_token
          : existingUser.id_token,
      refresh_token:
        typeof tokenResponse.refresh_token === "string"
          ? tokenResponse.refresh_token
          : existingUser.refresh_token,
      scope:
        typeof tokenResponse.scope === "string"
          ? tokenResponse.scope
          : existingUser.scope,
      token_type:
        typeof tokenResponse.token_type === "string"
          ? tokenResponse.token_type
          : existingUser.token_type || "Bearer",
      expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    };

    const refreshedValue = JSON.stringify(refreshedUser);
    await writeOidcUserToExamView({
      key: snapshot.key,
      value: refreshedValue,
      storage: snapshot.storage,
      expiresAt: refreshedUser.expires_at,
    });

    lastCapturedOidcEntry = {
      key: snapshot.key,
      value: refreshedValue,
      storage: snapshot.storage,
      expiresAt: refreshedUser.expires_at,
    };

    const existingTokens = getAuthTokens() ?? {};
    setAuthTokens({
      ...existingTokens,
      access_token: refreshedUser.access_token,
      id_token: refreshedUser.id_token ?? existingTokens.id_token ?? "",
      refresh_token:
        refreshedUser.refresh_token ?? existingTokens.refresh_token ?? "",
      session_state:
        existingUser.session_state ?? existingTokens.session_state ?? "",
      scope: refreshedUser.scope ?? existingTokens.scope ?? "openid",
    });

    log.info("[IAP] Exam access token refreshed for upload provider.");
    return toAuthorizationHeader(refreshedUser.access_token);
  } catch (e) {
    console.error("[IAP] refreshExamOidcToken error:", e);
    return null;
  }
}

async function refreshExamOidcToken(
  snapshot: OidcTokenSnapshot,
): Promise<string | null> {
  if (!tokenRefreshPromise) {
    tokenRefreshPromise = refreshExamOidcTokenOnce(snapshot).finally(() => {
      tokenRefreshPromise = null;
    });
  }
  return tokenRefreshPromise;
}

async function injectStoredAuthTokensIfMissing(context: string): Promise<void> {
  const tokens = getAuthTokens();
  if (!tokens?.access_token || !examWebContentsView) return;

  try {
    const existing = await readOidcUserFromExamView();
    if (existing?.accessToken) return;

    const injectionScript = generateTokenInjectionScript(tokens);
    await examWebContentsView.webContents.executeJavaScript(injectionScript);
  } catch (e) {
    console.error(`[IAP] Token injection on ${context} error:`, e);
  }
}

// Exported so main.ts can call this right before logoutKeycloak() on IAP:EXIT_APP.
// Reads the OIDC user object from the exam view's localStorage/sessionStorage and
// populates authTokens — only needed for Flow 2 where the shell never did its own
// Keycloak exchange.
export async function captureExamTokensIfNeeded(): Promise<void> {
  if (!examWebContentsView || getAuthTokens()) return;
  try {
    const raw: string | null = await examWebContentsView.webContents
      .executeJavaScript(`
        (function() {
          var stores = [localStorage, sessionStorage];
          for (var s = 0; s < stores.length; s++) {
            for (var i = 0; i < stores[s].length; i++) {
              var k = stores[s].key(i);
              if (k && k.startsWith('oidc.user:')) return stores[s].getItem(k);
            }
          }
          return null;
        })()
      `);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, string>;
      if (parsed?.access_token || parsed?.refresh_token || parsed?.id_token) {
        setAuthTokens({
          access_token: parsed.access_token ?? "",
          id_token: parsed.id_token ?? "",
          refresh_token: parsed.refresh_token ?? "",
          session_state: parsed.session_state ?? "",
          scope: parsed.scope ?? "openid",
        });
        log.info("[IAP] Keycloak tokens captured from exam session (Flow 2).");
      }
    }
  } catch (e) {
    console.error("[IAP] captureExamTokensIfNeeded error:", e);
  }
}

// Reads the current access_token from the exam view's localStorage so uploads
// always use a fresh credential. The OIDC client inside the view auto-refreshes
// every ~5 min; the start-API intercept only captured the token once at start.
export async function getExamViewAccessToken(): Promise<string | null> {
  try {
    const snapshot = await readOidcUserFromExamView();
    if (!snapshot) return null;

    lastCapturedOidcEntry = {
      key: snapshot.key,
      value: snapshot.value,
      storage: snapshot.storage,
      expiresAt: snapshot.expiresAt,
    };

    if (isAccessTokenUsable(snapshot)) {
      return toAuthorizationHeader(snapshot.accessToken!);
    }

    return await refreshExamOidcToken(snapshot);
  } catch (e) {
    console.error("[IAP] getExamViewAccessToken error:", e);
    return null;
  }
}

export async function initiateGracefulShutdown(delayMs = 10000) {
  try {
    if (appIsQuitting) return;

    // Hide the exam view immediately if present
    if (examWebContentsView && win && win.contentView) {
      try {
        win.contentView.removeChildView(examWebContentsView);
      } catch (e) {
        console.log("[IAP] Error hiding exam view during shutdown:", e);
      }
    }

    // Ask renderer to show a closing/loading UI so users don't think it crashed
    if (win && !win.isDestroyed()) {
      win.webContents.send("IAP:SHOW_CLOSING_LOADING");
    }

    // Wait for renderer ACK that the closing/loading UI is shown (up to 4s)
    await new Promise<void>((resolve) => {
      let resolved = false;

      const ackHandler = () => {
        if (resolved) return;
        resolved = true;
        resolve();
      };

      ipcMain.once("IAP:CLOSING_LOADING_SHOWN", ackHandler);

      setTimeout(() => {
        if (resolved) return;
        resolved = true;
        try {
          ipcMain.removeListener(
            "IAP:CLOSING_LOADING_SHOWN",
            ackHandler as any,
          );
        } catch (e) {
          // ignore
        }
        resolve();
      }, 4000);
    });

    // Clean up webRequest listener if present
    try {
      const ses = examWebContentsView?.webContents.session;
      const onCompleted = (examWebContentsView as any)?.__iap_onCompleted;
      if (
        ses &&
        ses.webRequest &&
        typeof ses.webRequest.onCompleted === "function" &&
        onCompleted
      ) {
        try {
          if (
            typeof (ses.webRequest as any).onCompleted === "function" &&
            typeof (ses.webRequest as any).onCompleted.removeListener ===
              "function"
          ) {
            (ses.webRequest as any).onCompleted.removeListener(onCompleted);
          }
        } catch (e) {
          console.log("[IAP] Could not remove webRequest listener cleanly:", e);
        }
      }
    } catch (e) {
      console.log("[IAP] Error during webRequest cleanup:", e);
    }

    // Clear the token provider so upload calls don't try to reach a destroyed view.
    setAccessTokenProvider(null);
    // Null out the view reference to avoid leaks
    examWebContentsView = null;

    // Schedule quit after delayMs
    setTimeout(() => {
      try {
        if (!appIsQuitting) {
          appIsQuitting = true;
          console.log("[IAP] Closing app after graceful exam close");
          app.quit();
        }
      } catch (e) {
        console.log("[IAP] Error while quitting app:", e);
      }
    }, delayMs);
  } catch (err) {
    console.log("[IAP] initiateGracefulShutdown error:", err);
    // fallback: schedule quit
    setTimeout(() => {
      try {
        if (!appIsQuitting) {
          appIsQuitting = true;
          app.quit();
        }
      } catch (e) {
        console.log("[IAP] Fallback quit failed:", e);
      }
    }, delayMs);
  }
}

ipcMain.on("IAP:TOP_NAV_HEIGHT_RESPONSE", (_event, height: number) => {
  topNavHeight = height;

  if (examWebContentsView) {
    const bounds = win.getBounds();
    examWebContentsView.setBounds({
      x: 0,
      y: topNavHeight,
      width: bounds.width,
      height: bounds.height - topNavHeight,
    });
  }
});

ipcMain.on("IAP:HIDE_BROWSER_VIEW", async () => {
  const view = examWebContentsView;
  if (view && win && !win.isDestroyed()) {
    // Snapshot the OIDC user entry so we can restore it when the view is shown
    // again. Without this, the OIDC client sees an expired access_token on
    // resume, fires a failing silent-renew iframe, and logs the user out.
    await captureOidcUserFromExamView();
    if (win.isDestroyed()) return;
    try {
      win.contentView.removeChildView(view);
    } catch (e) {
      console.log("[IAP] Error hiding exam view:", e);
    }
    if (!win.isDestroyed())
      win.webContents.send("IAP:EXAM_VIEW_HIDDEN", true);
  }
});

ipcMain.on("IAP:SHOW_BROWSER_VIEW", async () => {
  if (examWebContentsView && win) {
    win.contentView.addChildView(examWebContentsView);

    // Restore bounds
    const bounds = win.getBounds();
    examWebContentsView.setBounds({
      x: 0,
      y: topNavHeight,
      width: bounds.width,
      height: bounds.height - topNavHeight,
    });

    // Re-inject the latest OIDC user entry before the page's visibilitychange
    // handler can detect an expired token and trigger a silent-renew failure.
    await reinjectCapturedOidcUser();

    if (win && !win.isDestroyed())
      win.webContents.send("IAP:EXAM_VIEW_HIDDEN", false);
  }
});

// Minimize or hide exam window on anomaly
ipcMain.on("IAP:ANOMALY_DETECTED", async () => {
  if (isExamInProgress()) {
    try {
      const backgroundActivity = await detectBackgroundAppActivity();
      if (backgroundActivity && win && !win.isDestroyed()) {
        log.info(
          "[IAP] Exam hide ignored for background app activity; restoring exam focus.",
          backgroundActivity,
        );
        if (app.isPackaged) {
          win.setAlwaysOnTop(true, "screen-saver");
          win.setKiosk(true);
          win.setSkipTaskbar(true);
        }
        if (win.isMinimized()) win.restore();
        if (!win.isVisible()) win.show();
        win.focus();
        win.webContents.send("IAP:EXAM_VIEW_HIDDEN", false);
        return;
      }
    } catch (err) {
      log.warn("[IAP] Background app anomaly check failed:", err);
    }
  }

  const view = examWebContentsView;
  if (view && win?.contentView && !win.isDestroyed()) {
    await captureOidcUserFromExamView();
    if (win.isDestroyed()) return;
    try {
      win.contentView.removeChildView(view);
    } catch (e) {
      console.log("[IAP] Error hiding exam view after anomaly:", e);
    }
    // Fix: was incorrectly sending false (visible) — view IS now hidden.
    if (!win.isDestroyed()) win.webContents.send("IAP:EXAM_VIEW_HIDDEN", true);
  }
});

let lastRefreshAt = 0;
const REFRESH_MIN_INTERVAL_MS = 2000;
const REFRESH_LOAD_TIMEOUT_MS = 30000;

ipcMain.handle("IAP:EXAM_WINDOW_REFRESH", async () => {
  const now = Date.now();
  if (now - lastRefreshAt < REFRESH_MIN_INTERVAL_MS) {
    return { ok: false, reason: "throttled" } as const;
  }
  if (!examWebContentsView) {
    return { ok: false, reason: "no-view" } as const;
  }
  lastRefreshAt = now;

  const wc = examWebContentsView.webContents;
  const url = wc.getURL();

  return await new Promise<{ ok: true } | { ok: false; reason: string }>(
    (resolve) => {
      const cleanup = () => {
        wc.removeListener("did-finish-load", onFinish);
        wc.removeListener("did-fail-load", onFail);
        clearTimeout(timer);
      };
      const onFinish = () => {
        cleanup();
        resolve({ ok: true });
      };
      const onFail = (_e: unknown, _code: number, desc: string) => {
        cleanup();
        resolve({ ok: false, reason: desc || "load-failed" });
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve({ ok: false, reason: "timeout" });
      }, REFRESH_LOAD_TIMEOUT_MS);

      wc.on("did-finish-load", onFinish);
      wc.on("did-fail-load", onFail);
      wc.loadURL(url);
    },
  );
});

// Graceful close request: hide exam, show closing/loading page, then quit
ipcMain.on("IAP:CLOSE_EXAM_REQUEST", async () => {
  try {
    await initiateGracefulShutdown(5000);
  } catch (e) {
    // fallback: still try to quit
    try {
      if (!appIsQuitting) {
        appIsQuitting = true;
        app.quit();
      }
    } catch (err) {
      console.log("[IAP] Fallback quit failed:", err);
    }
  }
});

export async function createExamWindow(url?: string) {
  win.webContents.send("IAP:GET_TOP_NAV_HEIGHT");

  // Create new WebContentsView
  examWebContentsView = new WebContentsView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });

  // Prevent Chromium from throttling JS timers when the view is removed from
  // the window (e.g. during malpractice hide). Without this the OIDC client's
  // refresh timer is paused while hidden, causing a silent-renew failure on
  // resume which logs the candidate out.
  examWebContentsView.webContents.setBackgroundThrottling(false);

  // Tell the upload service to read fresh tokens from this view's localStorage
  // rather than relying on the one-time-captured start-API authorization header.
  setAccessTokenProvider(getExamViewAccessToken);

  // Open DevTools when running unpackaged (development)
  if (!app.isPackaged) {
    examWebContentsView.webContents.openDevTools({
      mode: "detach",
    });
  }

  const remoteUA = getIapProctorData()?.apiVersion?.userAgent;
  const examUA =
    typeof remoteUA === "string" && remoteUA.length > 0
      ? remoteUA
      : EXAM_USER_AGENT_FALLBACK;
  examWebContentsView.webContents.setUserAgent(examUA);

  // Inject tokens early when DOM is ready (before page scripts run)
  examWebContentsView.webContents.on("dom-ready", async () => {
    await injectStoredAuthTokensIfMissing("dom-ready");
  });

  // Inject JavaScript after page loads (backup injection)
  examWebContentsView.webContents.on("did-finish-load", async () => {
    const appVersion = app.getVersion();

    // Backup injection in case DOM ready was too early, without overwriting
    // a token that the exam OIDC client has already refreshed.
    await injectStoredAuthTokensIfMissing("did-finish-load");

    examWebContentsView?.webContents.executeJavaScript(`
      window.document.location.isEnabled = true;
    `);
    examWebContentsView?.webContents.executeJavaScript(`
      window.document.location.AppVersion = "${appVersion}";
    `);
  });

  // Intercept exam app's own Keycloak logout navigation to capture id_token (Flow 2).
  // The exam app calls front-channel logout (/protocol/openid-connect/logout?id_token_hint=...)
  // before the shell has a chance to do back-channel logout. Grab the id_token so
  // logoutKeycloak() on exit doesn't report no-session.
  examWebContentsView.webContents.on("will-navigate", (_event, url) => {
    try {
      if (!getAuthTokens() && url.includes("/protocol/openid-connect/logout")) {
        const u = new URL(url);
        const idToken = u.searchParams.get("id_token_hint");
        if (idToken) {
          setAuthTokens({
            access_token: "",
            id_token: idToken,
            refresh_token: "",
            session_state: "",
            scope: "openid",
          });
          log.info(
            "[IAP] id_token captured from exam logout navigation (Flow 2).",
          );
        }
      }
    } catch (_e) {
      /* ignore */
    }
  });

  // Disable context menu to prevent copy-paste and inspection
  examWebContentsView.webContents.on("context-menu", (event) => {
    event.preventDefault();
  });

  // Keyboard shortcuts: DevTools blocked in production.
  // Clipboard actions (Ctrl+C/V/X) are allowed — anomaly logging suppressed.
  examWebContentsView.webContents.on("before-input-event", (event, input) => {
    const key = input.key.toLowerCase();
    const isDevToolsShortcut =
      app.isPackaged &&
      (key === "f12" ||
        (input.control && input.shift && ["i", "j", "c"].includes(key)) ||
        (input.meta && input.alt && key === "i"));

    if (isDevToolsShortcut) {
      event.preventDefault();
      return;
    }

    // [SUPPRESSED] Clipboard blocking and anomaly logging removed —
    // Ctrl+C / Ctrl+V / Ctrl+X pass through without restriction or logging.
  });

  // Handle fullscreen events for iframe fullscreen support
  examWebContentsView.webContents.on("enter-html-full-screen", () => {
    if (examWebContentsView && win) {
      (examWebContentsView as any).__isHtmlFullscreen = true;
      const bounds = win.getBounds();
      // When iframe goes fullscreen, keep top nav offset
      examWebContentsView.setBounds({
        x: 0,
        y: topNavHeight,
        width: bounds.width,
        height: bounds.height - topNavHeight,
      });
      // Force a re-render by slightly adjusting and resetting bounds
      setTimeout(() => {
        if (examWebContentsView && win && !win.isDestroyed()) {
          const currentBounds = win.getBounds();
          examWebContentsView.setBounds({
            x: 0,
            y: topNavHeight,
            width: currentBounds.width,
            height: currentBounds.height - topNavHeight,
          });
        }
      }, 50);
    }
  });

  examWebContentsView.webContents.on("leave-html-full-screen", () => {
    if (examWebContentsView && win) {
      (examWebContentsView as any).__isHtmlFullscreen = false;
      const bounds = win.getBounds();
      // Restore original bounds with top nav offset
      examWebContentsView.setBounds({
        x: 0,
        y: topNavHeight,
        width: bounds.width,
        height: bounds.height - topNavHeight,
      });
    }
    win.webContents.send("IAP:EXAM_VIEW_MOUSE_LEFT");
  });

  win.contentView.addChildView(examWebContentsView);

  const bounds = win.getBounds();

  const TOP_NAV_HEIGHT = 76;

  examWebContentsView.setBounds({
    x: 0,
    y: TOP_NAV_HEIGHT,
    width: bounds.width,
    height: bounds.height - TOP_NAV_HEIGHT,
  });

  // Clear storage data BEFORE loading URL (but NOT cookies - needed for session auth)
  await examWebContentsView.webContents.session.clearStorageData({
    storages: [
      // "cookies", -- DO NOT CLEAR COOKIES - needed for session auth
      "localstorage",
      "indexdb",
      "websql",
      "shadercache",
      "serviceworkers",
      "cachestorage",
    ],
  });

  examWebContentsView.webContents.loadURL(url || "");

  try {
    const ses = examWebContentsView.webContents.session;

    // Broad filter so Electron routes relevant requests here; finer check below with RegExp
    const broadFilter = { urls: ["*://*/*iap-core-be/v1/*"] };

    // Intercept exam app's Keycloak logout request to capture id_token (Flow 2).
    // Covers fetch, XHR, and navigation — fires before the request leaves the process.
    if (
      ses?.webRequest &&
      typeof ses.webRequest.onBeforeRequest === "function"
    ) {
      ses.webRequest.onBeforeRequest(
        { urls: ["*://*/protocol/openid-connect/logout*"] },
        (details, callback) => {
          try {
            if (!getAuthTokens()) {
              const u = new URL(details.url);
              const idToken = u.searchParams.get("id_token_hint");
              if (idToken) {
                setAuthTokens({
                  access_token: "",
                  id_token: idToken,
                  refresh_token: "",
                  session_state: "",
                  scope: "openid",
                });
                log.info(
                  "[IAP] id_token captured from exam logout request (Flow 2).",
                );
              }
            }
          } catch (_e) {
            /* ignore */
          }
          callback({});
        },
      );
    }

    // Map to store request headers by URL for later retrieval in onCompleted
    const requestHeadersMap = new Map<
      string,
      Record<string, string | string[]>
    >();

    // RegExp to match exam start API
    // Pattern: /iwa-api-gw/fe-apis/{TENANT}/iap-core-be/v1/attempts/start/{examId}/{attemptId}
    // Note: candidateId comes from x-iap-userid header, not from URL
    const examStartApiRegexp =
      /https?:\/\/[^\/]+\/(iwa-)?api-gw\/fe-apis\/[^\/]+\/iap-core-be\/v1\/attempts\/start\/([^\/]+)\/([^\/\?]+)/i;

    // RegExp to match exam finish API
    // Pattern: /iwa-api-gw/fe-apis/{TENANT}/iap-core-be/v1/.../finish
    const finishApiRegexp =
      /https?:\/\/[^\/]+\/(iwa-)?api-gw\/fe-apis\/[^\/]+\/iap-core-be\/v1\/.*?\/finish(\/.*)?/i;

    // Intercept request headers BEFORE they're sent so we can extract them
    if (
      ses &&
      ses.webRequest &&
      typeof ses.webRequest.onBeforeSendHeaders === "function"
    ) {
      ses.webRequest.onBeforeSendHeaders(broadFilter, (details, callback) => {
        try {
          if (details && details.url) {
            const isExamStartMatch = examStartApiRegexp.test(details.url);
            const isFinishMatch = finishApiRegexp.test(details.url);

            if ((isExamStartMatch || isFinishMatch) && details.requestHeaders) {
              const urlKey = details.url.split("?")[0];
              requestHeadersMap.set(urlKey, { ...details.requestHeaders });
            }
          }
          // Continue with the request as-is (no modification)
          callback({ requestHeaders: details.requestHeaders });
        } catch (e) {
          callback({ requestHeaders: details.requestHeaders });
        }
      });
    } else {
      console.log("[IAP] onBeforeSendHeaders not available!");
    }

    // Keep a reference so we can remove or ignore when view destroyed
    const onCompleted = (details: any) => {
      try {
        if (!details || !details.url) return;

        const isExamStartMatch = examStartApiRegexp.test(details.url);
        const isFinishMatch = finishApiRegexp.test(details.url);
        // Handle exam start API
        if (isExamStartMatch) {
          if (details.statusCode === 200 || details.statusCode === 201) {
            // Extract examId from URL (match[1])
            const match = examStartApiRegexp.exec(details.url);

            if (match) {
              const examId = match[2];
              const attemptId = match[3];

              // Retrieve stored request headers from the Map
              const urlKey = details.url.split("?")[0];
              const storedHeaders = requestHeadersMap.get(urlKey) || {};

              // Try different header cases to extract candidateId from x-iap-userid header
              const candidateId =
                (storedHeaders["x-iap-userid"] as string) ||
                (storedHeaders["X-Iap-Userid"] as string) ||
                (storedHeaders["X-IAP-USERID"] as string);

              const orgId =
                (storedHeaders["x-iap-org"] as string) ||
                (storedHeaders["X-Iap-Org"] as string) ||
                (storedHeaders["X-IAP-ORG"] as string) ||
                "";

              const rootOrgId =
                (storedHeaders["x-iap-rootorg"] as string) ||
                (storedHeaders["X-Iap-Rootorg"] as string) ||
                (storedHeaders["X-IAP-ROOTORG"] as string) ||
                "";

              const authorization =
                (storedHeaders["authorization"] as string) ||
                (storedHeaders["Authorization"] as string) ||
                "";

              const examContext = {
                examId,
                candidateId,
                attemptId,
                orgId,
                rootOrgId,
                authorization,
                startTimestamp: Date.now(),
              };

              // Initialize anomaly logging directly in the main process.
              // Guard against re-initialization when the same attempt's exam
              // start API fires again (e.g. "Continue" after a WINDOW_BLUR):
              // that is a resume, not a new session, so skip init and avoid
              // duplicate EXAM_START_API / VM_DETECTION entries.
              try {
                const anomalyLogger = getAnomalyLogger();

                if (anomalyLogger.isActiveForAttempt(attemptId)) {
                  console.log(
                    "[IAP] Exam start API re-fired for active attempt — skipping re-init (Continue after blur)",
                  );
                } else {
                  const success =
                    anomalyLogger.initializeExamLogging(examContext);

                  if (!success) {
                    log.warn("[IAP] ✗ Failed to initialize anomaly logging");
                  }

                  void ensureVmDetection()
                    .catch(() => null)
                    .then((vmDetection) => {
                      anomalyLogger.logAnomaly(AnomalyType.EXAM_START_API, {
                        examId,
                        attemptId,
                        candidateId,
                        orgId,
                        rootOrgId,
                        apiIntercepted: true,
                        sessionStart: true,
                        appLaunchTimestamp: Date.now(),
                        timestamp: new Date().toISOString(),
                      });
                      anomalyLogger.logAnomaly(AnomalyType.VM_DETECTION, {
                        vmDetection: vmDetection ?? null,
                        systemInfo: getSystemSnapshot(),
                      });
                    });
                }
              } catch (logError) {
                console.log(
                  "[IAP] Error initializing anomaly logging:",
                  logError,
                );
              }
            } else {
              console.log("[IAP] ✗ Regex exec returned null");
            }
          } else {
            console.log(
              "[IAP] ✗ Status code is NOT 200 or 201, skipping exam start handling",
            );
          }
        }

        // Handle exam finish API
        if (
          isFinishMatch &&
          (details.statusCode === 200 || details.statusCode === 201)
        ) {
          // Drop this session's VM verdict so the next candidate on the same
          // running app re-detects from scratch rather than reusing it.
          clearVmDetection();

          // Finishing the exam ends the session — log the candidate out of
          // Keycloak (back-channel). Fire-and-forget: it's bounded by its own
          // timeout and the graceful shutdown waits 5s before quitting, so it
          // completes well before exit. Result is persisted to electron-log.
          void logoutKeycloak().then((r) =>
            log.info("[IAP] Keycloak logout on exam finish:", r),
          );

          // End exam logging (this will do final S3 upload)
          const anomalyLogger = getAnomalyLogger();
          if (anomalyLogger.isActive()) {
            // endExamLogging will log EXAM_END event and do final S3 upload
            anomalyLogger.endExamLogging().catch((err) => {
              log.error("[IAP] ✗ Error ending exam logging:", err);
            });
          }

          if (win && !win.isDestroyed()) {
            win.webContents.send("IAP:EXAM_FINISH_CONFIRMED");
          }
          // Use centralized graceful shutdown flow (shorter delay to allow UI update)
          initiateGracefulShutdown(5000);
        }
      } catch (e) {
        console.log("[IAP] Error in onCompleted handler:", e);
        // Silently handle errors in webRequest handler
      }
    };

    // Attach listener and keep references on the view so we can remove later
    (examWebContentsView as any).__iap_onCompleted = onCompleted;
    (examWebContentsView as any).__iap_finishApiRegexp = finishApiRegexp;

    if (
      ses &&
      ses.webRequest &&
      typeof ses.webRequest.onCompleted === "function"
    ) {
      ses.webRequest.onCompleted(broadFilter, onCompleted);
    } else {
      console.log(
        "[IAP] session.webRequest.onCompleted not available on this Electron version/session",
      );
    }
  } catch (err) {
    console.log("[IAP] Failed to attach finish API watcher:", err);
  }

  return examWebContentsView;
