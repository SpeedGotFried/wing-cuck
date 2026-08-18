;
/**
 * OAuth 2.0 Authorization Code Flow with PKCE for IAP Proctor
 * Similar to Epic Games login - opens browser for login and receives token via callback
 */

import http from "http";
import https from "https";
import net from "net";
import crypto from "crypto";
import { URL } from "url";
import { dialog, BrowserWindow } from "electron";
import { getIapConfig } from "../main";

// OAuth Configuration - will be set dynamically based on iapConfig URL
interface OAuthConfig {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  endSessionEndpoint: string;
  clientId: string;
  scope: string;
  callbackPort: number;
  callbackPath: string;
  useLoopbackIP: boolean;
}

// Store for PKCE verifier and state
interface AuthState {
  codeVerifier: string | null;
  state: string | null;
  callbackServer: http.Server | null;
  actualPort: number | null;
}

let authState: AuthState = {
  codeVerifier: null,
  state: null,
  callbackServer: null,
  actualPort: null,
};

// Wall-clock budget for the entire browser-launch -> Keycloak login -> callback dance.
// 15 min covers a cold browser launch on locked-down corp SOEs (AV scan, proxy negotiation,
// Edge/Chrome auto-update) plus a slow MFA/IdP flow. Still bounded so an abandoned login
// does not pin the local callback port forever.
export const LOGIN_CALLBACK_TIMEOUT_MS = 15 * 60 * 1000;

let loginStartedAtMs: number | null = null;
function loginElapsedMs(): number {
  return loginStartedAtMs == null ? 0 : Date.now() - loginStartedAtMs;
}

// Store authentication tokens
let authTokens: {
  access_token?: string;
  id_token?: string;
  refresh_token?: string;
  session_state?: string;
  scope?: string;
} | null = null;

/**
 * Get OAuth config based on the iapConfig URL
 */
export function getOAuthConfig(): OAuthConfig {
  const iapConfig = getIapConfig();
  const fullUrl = iapConfig?.url || "https://lex.infosysapps.com/iwa-web/en";

  // Extract just the domain origin (e.g., https://lex.infosysapps.com)
  let baseUrl: string;
  let hostname: string;
  try {
    const urlObj = new URL(fullUrl);
    baseUrl = urlObj.origin; // Gets just the origin without path
    hostname = urlObj.hostname; // Gets just the host without scheme, port, or path
  } catch {
    baseUrl = "https://lex.infosysapps.com";
    hostname = "lex.infosysapps.com";
  }

  // Detect environment based on hostname (avoid substring checks on full URL)
  const isWingspanDev = hostname === "wingspan-dev.infosysapps.com";
  const isLexDeviap =
    hostname === "lex-deviap.infosysapps.com" || hostname === "lex-deviap";
  const isLexProd = hostname === "lex.infosysapps.com";

  let authPath: string;
  let realm: string;
  let clientId: string;

  if (isWingspanDev) {
    // wingspan-dev uses auth/realms/wingspan
    authPath = "/auth";
    realm = "wingspan";
    clientId = "portal";
  } else if (isLexDeviap) {
    // lex-deviap uses auth0/realms/lex-deviap
    authPath = "/auth0";
    realm = "lex-deviap";
    clientId = "lex-deviap";
  } else if (isLexProd) {
    // Production lex.infosysapps.com uses auth/realms/sunbird
    authPath = "/auth";
    realm = "sunbird";
    clientId = "portal";
  } else {
    // Default fallback - uses auth/realms/sunbird
    authPath = "/auth";
    realm = "sunbird";
    clientId = "portal";
  }

  return {
    authorizationEndpoint: `${baseUrl}${authPath}/realms/${realm}/protocol/openid-connect/auth`,
    tokenEndpoint: `${baseUrl}${authPath}/realms/${realm}/protocol/openid-connect/token`,
    endSessionEndpoint: `${baseUrl}${authPath}/realms/${realm}/protocol/openid-connect/logout`,
    clientId: clientId,
    scope: "openid",
    callbackPort: 13997, // Use port 13997 as registered in Keycloak (http://127.0.0.1:13997/*)
    callbackPath: "/callback",
    useLoopbackIP: true, // Use 127.0.0.1 as registered in Keycloak
  };
}

/**
 * Check if a port is available (not in use)
 * @param port The port number to check
 * @param host The host to check on (default: 127.0.0.1)
 * @returns Promise that resolves to true if port is available, false if in use
 */
export function isPortAvailable(
  port: number,
  host: string = "127.0.0.1",
): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();

    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        resolve(false); // Port is in use
      } else {
        resolve(false); // Other error, treat as unavailable
      }
    });

    server.once("listening", () => {
      server.close();
      resolve(true); // Port is available
    });

    server.listen(port, host);
  });
}

/**
 * Show error dialog when port is already in use
 * @param port The port that is in use
 */
export async function showPortInUseError(port: number): Promise<void> {
  const focusedWindow = BrowserWindow.getFocusedWindow();

  const dialogOptions: Electron.MessageBoxOptions = {
    type: "error",
    title: "Port Already In Use",
    message: `Cannot start login process`,
    detail: `Port ${port} is already being used by another application.\n\nPlease close the application using this port and try again.\n\nCommon applications that might use this port:\n• Other web servers\n• Development tools\n• Previous instances of this application`,
    buttons: ["OK"],
    defaultId: 0,
  };

  if (focusedWindow) {
    await dialog.showMessageBox(focusedWindow, dialogOptions);
  } else {
    await dialog.showMessageBox(dialogOptions);
  }
}

/**
 * Check if the OAuth callback port is available and show error if not
 * @returns Promise that resolves to true if port is available, false otherwise
 */
export async function checkOAuthPortAvailability(): Promise<boolean> {
  const config = getOAuthConfig();
  const host = config.useLoopbackIP ? "127.0.0.1" : "localhost";
  const port = config.callbackPort;

  const isAvailable = await isPortAvailable(port, host);

  if (!isAvailable) {
    console.error(`[Auth] Port ${port} is already in use!`);
    await showPortInUseError(port);
    return false;
  }

  return true;
}

/**
 * Generate a random string for PKCE and state
 */
function generateRandomString(length: number = 32): string {
  return crypto.randomBytes(length).toString("hex").slice(0, length);
}

/**
 * Generate PKCE code verifier (43-128 characters)
 */
function generateCodeVerifier(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Generate PKCE code challenge from verifier (S256 method)
 */
function generateCodeChallenge(verifier: string): string {
  const hash = crypto.createHash("sha256").update(verifier).digest();
  return hash.toString("base64url");
}

/**
 * Build the authorization URL with PKCE parameters
 */
function buildAuthUrl(redirectUri: string): string {
  const config = getOAuthConfig();
  authState.codeVerifier = generateCodeVerifier();
  authState.state = generateRandomString(32);

  const codeChallenge = generateCodeChallenge(authState.codeVerifier);

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: config.scope,
    state: authState.state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  return `${config.authorizationEndpoint}?${params.toString()}`;
}

/**
 * Exchange authorization code for tokens
 */
async function exchangeCodeForTokens(
  code: string,
  redirectUri: string,
): Promise<any> {
  const config = getOAuthConfig();

  const params = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    code: code,
    redirect_uri: redirectUri,
    code_verifier: authState.codeVerifier || "",
  });

  // Use native https module with SSL bypass for corporate environments
  return new Promise((resolve, reject) => {
    const tokenUrl = new URL(config.tokenEndpoint);
    const postData = params.toString();

    const options = {
      hostname: tokenUrl.hostname,
      port: 443,
      path: tokenUrl.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(postData),
      },
    };

    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const tokens = JSON.parse(data);
            resolve(tokens);
          } catch (e) {
            console.error("Failed to parse token response:", e);
            reject(new Error(`Failed to parse token response: ${data}`));
          }
        } else {
          console.error("Token exchange failed:", res.statusCode, data);
          reject(
            new Error(`Token exchange failed: ${res.statusCode} - ${data}`),
          );
        }
      });
    });

    req.on("error", (error) => {
      console.error("Token request error:", error);
      reject(new Error(`Token request error: ${error.message}`));
    });

    req.write(postData);
    req.end();
  });
}

/**
 * Start local callback server to receive OAuth redirect
 * Returns a promise that resolves with the tokens
 */
function startCallbackServer(): Promise<any> {
  const config = getOAuthConfig();

  return new Promise((resolve, reject) => {
    const host = config.useLoopbackIP ? "127.0.0.1" : "localhost";

    // Stop existing server if running
    if (authState.callbackServer) {
      authState.callbackServer.close();
      authState.callbackServer = null;
      authState.actualPort = null;
    }

    const server = http.createServer(async (req, res) => {
      const port = authState.actualPort || (server.address() as any)?.port;
      const redirectUri = `http://${host}:${port}${config.callbackPath}`;

      const url = new URL(req.url || "", `http://${host}:${port}`);

      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const error = url.searchParams.get("error");
      const errorDescription = url.searchParams.get("error_description");

      if (code || error) {
        if (error) {
          const errorHtml = `
            <!DOCTYPE html>
            <html>
            <head>
              <title>Login Failed</title>
              <style>
                body { font-family: -apple-system, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #1a1a2e; color: #fff; }
                .container { text-align: center; padding: 40px; background: #16213e; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.3); }
                h1 { color: #e74c3c; margin-bottom: 20px; }
                p { color: #bdc3c7; margin-bottom: 20px; }
              </style>
            </head>
            <body>
              <div class="container">
                <h1>❌ Login Failed</h1>
                <p>Authentication was not successful.</p>
                <p>${errorDescription || "No description provided"}</p>
                <p>You can close this window and try again.</p>
              </div>
            </body>
            </html>
          `;
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end(errorHtml);

          server.close();
          authState.callbackServer = null;
          reject(new Error(`OAuth Error: ${error} - ${errorDescription}`));
          return;
        }

        // Validate state
        if (state !== authState.state) {
          const errorHtml = `
            <!DOCTYPE html>
            <html>
            <head>
              <title>Security Error</title>
              <style>
                body { font-family: -apple-system, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #1a1a2e; color: #fff; }
                .container { text-align: center; padding: 40px; background: #16213e; border-radius: 12px; }
                h1 { color: #e74c3c; }
              </style>
            </head>
            <body>
              <div class="container">
                <h1>⚠️ Security Error</h1>
                <p>State mismatch - possible CSRF attack.</p>
                <p>Please close this window and try again.</p>
              </div>
            </body>
            </html>
          `;
          res.writeHead(400, { "Content-Type": "text/html" });
          res.end(errorHtml);

          server.close();
          authState.callbackServer = null;
          reject(new Error("State mismatch - possible CSRF attack"));
          return;
        }

        // Exchange code for tokens
        try {
          const tokens = await exchangeCodeForTokens(code!, redirectUri);

          // Success page - clean modern design matching app UX
          const successHtml = `
            <!DOCTYPE html>
            <html>
            <head>
              <title>Login Successful</title>
              <meta charset="UTF-8">
              <style>
                * { margin: 0; padding: 0; box-sizing: border-box; }
                body {
                  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                  display: flex;
                  justify-content: center;
                  align-items: center;
                  min-height: 100vh;
                  background: linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%);
                  color: #1e293b;
                }
                .container {
                  text-align: center;
                  padding: 48px 40px;
                  background: #ffffff;
                  border-radius: 16px;
                  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);
                  border: 1px solid #e2e8f0;
                  max-width: 400px;
                  width: 90%;
                }
                .icon-wrapper {
                  width: 80px;
                  height: 80px;
                  background: #dcfce7;
                  border-radius: 50%;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                  margin: 0 auto 24px;
                }
                .icon {
                  width: 40px;
                  height: 40px;
                  color: #16a34a;
                }
                h1 {
                  font-size: 24px;
                  font-weight: 600;
                  color: #0f172a;
                  margin-bottom: 12px;
                }
                .subtitle {
                  font-size: 15px;
                  color: #64748b;
                  margin-bottom: 8px;
                }
                .hint {
                  font-size: 13px;
                  color: #94a3b8;
                  margin-top: 24px;
                  padding-top: 24px;
                  border-top: 1px solid #e2e8f0;
                }
                @media (prefers-color-scheme: dark) {
                  body { background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); color: #f1f5f9; }
                  .container { background: #1e293b; border-color: #334155; }
                  .icon-wrapper { background: rgba(22, 163, 74, 0.2); }
                  h1 { color: #f8fafc; }
                  .subtitle { color: #94a3b8; }
                  .hint { color: #64748b; border-color: #334155; }
                }
              </style>
            </head>
            <body>
              <div class="container">
                <div class="icon-wrapper">
                  <svg class="icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path>
                  </svg>
                </div>
                <h1>Login Successful</h1>
                <p class="subtitle">You have been authenticated successfully.</p>
                <p class="hint">You can close this tab and return to the application.</p>
              </div>
            </body>
            </html>
          `;
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end(successHtml);

          // Delay server close so user sees success page
          setTimeout(() => {
            server.close();
            authState.callbackServer = null;
          }, 2000);

          resolve(tokens);
        } catch (tokenError: any) {
          console.log(
            `[IAP][login] token-exchange-failed elapsed=${loginElapsedMs()}ms error=${tokenError?.message}`,
          );
          // Error page - clean modern design
          const errorHtml = `
            <!DOCTYPE html>
            <html>
            <head>
              <title>Authentication Failed</title>
              <meta charset="UTF-8">
              <style>
                * { margin: 0; padding: 0; box-sizing: border-box; }
                body {
                  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                  display: flex;
                  justify-content: center;
                  align-items: center;
                  min-height: 100vh;
                  background: linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%);
                  color: #1e293b;
                }
                .container {
                  text-align: center;
                  padding: 48px 40px;
                  background: #ffffff;
                  border-radius: 16px;
                  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1);
                  border: 1px solid #e2e8f0;
                  max-width: 400px;
                  width: 90%;
                }
                .icon-wrapper {
                  width: 80px;
                  height: 80px;
                  background: #fee2e2;
                  border-radius: 50%;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                  margin: 0 auto 24px;
                }
                .icon {
                  width: 40px;
                  height: 40px;
                  color: #dc2626;
                }
                h1 {
                  font-size: 24px;
                  font-weight: 600;
                  color: #0f172a;
                  margin-bottom: 12px;
                }
                .subtitle {
                  font-size: 15px;
                  color: #64748b;
                  margin-bottom: 8px;
                }
                .error-detail {
                  font-size: 13px;
                  color: #ef4444;
                  background: #fef2f2;
                  padding: 12px;
                  border-radius: 8px;
                  margin-top: 16px;
                  word-break: break-word;
                }
                @media (prefers-color-scheme: dark) {
                  body { background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); color: #f1f5f9; }
                  .container { background: #1e293b; border-color: #334155; }
                  .icon-wrapper { background: rgba(220, 38, 38, 0.2); }
                  h1 { color: #f8fafc; }
                  .subtitle { color: #94a3b8; }
                  .error-detail { background: rgba(239, 68, 68, 0.1); color: #f87171; }
                }
              </style>
            </head>
            <body>
              <div class="container">
                <div class="icon-wrapper">
                  <svg class="icon" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                  </svg>
                </div>
                <h1>Authentication Failed</h1>
                <p class="subtitle">Could not complete the login process.</p>
                <p class="error-detail">${tokenError.message}</p>
              </div>
            </body>
            </html>
          `;
          res.writeHead(500, { "Content-Type": "text/html" });
          res.end(errorHtml);

          server.close();
          authState.callbackServer = null;
          reject(tokenError);
        }
      } else {
        // 404 for other paths
        res.writeHead(404);
        res.end("Not Found");
      }
    });

    // Handle server errors
    server.on("error", (err: any) => {
      console.error("Callback server error:", err);
      if (err.code === "EADDRINUSE") {
        console.error(`Port ${config.callbackPort} is already in use!`);
      }
      reject(err);
    });

    // Start listening on the configured port
    const listenPort = config.callbackPort || 3000;

    server.listen(listenPort, host, () => {
      const address = server.address() as any;
      authState.actualPort = address.port;
      authState.callbackServer = server;
      loginStartedAtMs = Date.now();
    });

    const timeoutMinutes = Math.max(1, Math.round(LOGIN_CALLBACK_TIMEOUT_MS / 60000));
    setTimeout(
      () => {
        if (authState.callbackServer) {
          server.close();
          authState.callbackServer = null;
          reject(
            new Error(
              `Login timeout - no response received within ${timeoutMinutes} minutes`,
            ),
          );
        }
      },
      LOGIN_CALLBACK_TIMEOUT_MS,
    );
  });
}

/**
 * Start server and get authorization URL together (for dynamic port flow)
 */
export async function startLoginFlow(): Promise<{
  authUrl: string;
  tokenPromise: Promise<any>;
}> {
  const config = getOAuthConfig();
  const host = config.useLoopbackIP ? "127.0.0.1" : "localhost";

  // Check if the port is available before starting the server
  const isAvailable = await checkOAuthPortAvailability();
  if (!isAvailable) {
    throw new Error(
      `Port ${config.callbackPort} is already in use. Please close the application using this port and try again.`,
    );
  }

  // Start the callback server first
  const tokenPromise = startCallbackServer();

  // Wait for server to be ready and port to be assigned
  await new Promise<void>((resolve) => {
    const checkPort = setInterval(() => {
      if (authState.actualPort) {
        clearInterval(checkPort);
        resolve();
      }
    }, 50);
  });

  // Now build the auth URL with the actual port
  const redirectUri = `http://${host}:${authState.actualPort}${config.callbackPath}`;
  const authUrl = buildAuthUrl(redirectUri);

  return { authUrl, tokenPromise };
}

/**
 * Cancel any pending login
 */
export function cancelLogin(): void {
  if (authState.callbackServer) {
    console.log(`[IAP][login] cancelled elapsed=${loginElapsedMs()}ms`);
    authState.callbackServer.close();
    authState.callbackServer = null;
  }
  authState.codeVerifier = null;
  authState.state = null;
  authState.actualPort = null;
  loginStartedAtMs = null;
}

/**
 * Check if login is in progress
 */
export function isLoginInProgress(): boolean {
  return authState.callbackServer !== null;
}

/**
 * Get the actual port being used
 */
export function getActualPort(): number | null {
  return authState.actualPort;
}

/**
 * Store authentication tokens (in memory only - login required on every app start)
 */
export function setAuthTokens(tokens: any): void {
  authTokens = tokens;
}

/**
 * Get stored authentication tokens
 */
export function getAuthTokens(): any {
  return authTokens;
}

/**
 * Clear authentication tokens (logout)
 */
export function clearAuthTokens(): void {
  authTokens = null;
}

/**
 * Back-channel Keycloak logout. POSTs the refresh_token (public PKCE client —
 * no client secret) to the end-session endpoint, terminating the SSO session
 * server-side with no browser redirect. This is the same session the exam web
 * app uses, so it logs the candidate out everywhere.
 *
 * Best-effort and bounded by a timeout so it can NEVER hang app shutdown; the
 * in-memory tokens are always cleared afterwards, and any error is swallowed.
 *
 * NOTE: this only covers graceful exit / exam finish. A crash or force-kill
 * can't run this — concurrent-session detection must be enforced server-side.
 */
export async function logoutKeycloak(
  timeoutMs = 4000,
): Promise<{ success: boolean; loggedOut: boolean; reason: string; status?: number }> {
  const tokens = authTokens;
  const config = getOAuthConfig();

  // Nothing to revoke — the shell isn't holding a Keycloak session (e.g. the
  // exam didn't require the shell login). This is a no-op, not a failure.
  if (!tokens || (!tokens.refresh_token && !tokens.id_token)) {
    clearAuthTokens();
    return {
      success: true,
      loggedOut: false,
      reason: "no-session (shell holds no Keycloak tokens)",
    };
  }

  // Derive the logout endpoint and client_id from the token's own claims so Flow 2
  // (exam-initiated OAuth) uses the correct realm/client instead of the shell's config.
  // id_token is preferred — it always has iss + azp; refresh_token may be opaque.
  const jwtForClaims = tokens.id_token || tokens.access_token;
  let endSessionEndpoint = config.endSessionEndpoint;
  let clientId = config.clientId;
  if (jwtForClaims) {
    try {
      const payload = JSON.parse(
        Buffer.from(jwtForClaims.split(".")[1], "base64url").toString("utf8"),
      );
      if (payload?.iss) {
        endSessionEndpoint = `${payload.iss}/protocol/openid-connect/logout`;
      }
      if (payload?.azp) {
        clientId = payload.azp;
      }
    } catch (_e) { /* fall back to config values */ }
  }

  const usedHint = tokens.refresh_token ? "refresh_token" : "id_token_hint";
  const body = new URLSearchParams();
  body.set("client_id", clientId);
  if (tokens.refresh_token) {
    body.set("refresh_token", tokens.refresh_token);
  } else if (tokens.id_token) {
    body.set("id_token_hint", tokens.id_token);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    console.log(
      `[IAP] Keycloak logout -> ${endSessionEndpoint} (via ${usedHint})`,
    );
    const res = await fetch(endSessionEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn(
        `[IAP] Keycloak logout returned ${res.status}: ${text.slice(0, 200)}`,
      );
      return {
        success: false,
        loggedOut: false,
        reason: `http ${res.status}`,
        status: res.status,
      };
    }
    console.log(`[IAP] Keycloak session logged out (${res.status})`);
    return { success: true, loggedOut: true, reason: "ok", status: res.status };
  } catch (err: any) {
    const msg =
      err?.name === "AbortError" ? "timeout" : String(err?.message || err);
    console.warn("[IAP] Keycloak logout failed (non-fatal):", msg);
    return { success: false, loggedOut: false, reason: msg };
  } finally {
    clearTimeout(timer);
    clearAuthTokens();
  }
}

/**
 * Check if URL requires login
 * Login is required for:
 * - wingspan-dev.infosysapps.com (dev)
 * - lex.infosysapps.com (production)
 */
export function requiresLogin(url: string): boolean {
  const loginRequiredUrls = [
    "https://wingspan-dev.infosysapps.com",
    "https://lex.infosysapps.com",
  ];
  return loginRequiredUrls.some((requiredUrl) => url.startsWith(requiredUrl));
}

/**
 * Build authorization URL for Electron window login
 * Uses the registered redirect_uri from Keycloak config
 */
export function buildElectronAuthUrl(): {
  authUrl: string;
  state: string;
  codeVerifier: string;
  redirectUri: string;
} {
  const config = getOAuthConfig();
  const iapConfig = getIapConfig();
  const baseUrl = iapConfig?.url || "https://lex.infosysapps.com";

  // Use the registered redirect URI from Keycloak (without /en suffix for auth)
  // Handle both /web/en and /iwa-web/en paths
  let redirectUri = baseUrl;
  if (baseUrl.includes("/web/en")) {
    redirectUri = `${baseUrl.replace("/web/en", "")}/iwa-web`;
  } else if (baseUrl.includes("/iwa-web/en")) {
    redirectUri = `${baseUrl.replace("/iwa-web/en", "")}/iwa-web`;
  } else {
    redirectUri = `${baseUrl}/iwa-web`;
  }

  const codeVerifier = generateCodeVerifier();
  const state = generateRandomString(32);
  const codeChallenge = generateCodeChallenge(codeVerifier);

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: config.scope,
    state: state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  const authUrl = `${config.authorizationEndpoint}?${params.toString()}`;

  return { authUrl, state, codeVerifier, redirectUri };
}

/**
 * Exchange code for tokens using the Keycloak redirect URI
 */
export async function exchangeCodeForTokensElectron(
  code: string,
  redirectUri: string,
  codeVerifier: string,
): Promise<any> {
  const config = getOAuthConfig();

  const params = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    code: code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });

  return new Promise((resolve, reject) => {
    const tokenUrl = new URL(config.tokenEndpoint);
    const postData = params.toString();

    const options = {
      hostname: tokenUrl.hostname,
      port: 443,
      path: tokenUrl.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(postData),
      },
    };

    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const tokens = JSON.parse(data);
            resolve(tokens);
          } catch (e) {
            console.error("Failed to parse token response:", e);
            reject(new Error(`Failed to parse token response: ${data}`));
          }
        } else {
          console.error("Token exchange failed:", res.statusCode, data);
          reject(
            new Error(`Token exchange failed: ${res.statusCode} - ${data}`),
          );
        }
      });
    });

    req.on("error", (error) => {
      console.error("Token request error:", error);
      reject(new Error(`Token request error: ${error.message}`));
    });

    req.write(postData);
    req.end();
  });
