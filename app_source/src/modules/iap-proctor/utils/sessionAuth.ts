}
/**
 * Session Authentication Utility for IAP Proctor
 * Handles setting up cookies and localStorage after OAuth login
 */

import { session } from "electron";
import { getIapConfig } from "../main";
import { getOAuthConfig } from "./auth";

const SESSION_PARTITION = "persist:iap-proctor";

/**
 * Setup session auth headers and cookies after login
 */
export async function setupSessionAuth(
  accessToken: string,
  idToken?: string,
  refreshToken?: string,
  sessionState?: string,
): Promise<void> {
  const iapConfig = getIapConfig();
  const oauthConfig = getOAuthConfig();

  // Extract base URL from iapConfig
  let baseUrl: string;
  try {
    const urlObj = new URL(
      iapConfig?.url || "https://wingspan-dev.infosysapps.com",
    );
    baseUrl = urlObj.origin;
  } catch {
    baseUrl = "https://wingspan-dev.infosysapps.com";
  }

  const authPath = baseUrl.includes("wingspan-dev") ? "/auth" : "/auth";
  const authUrl = `${baseUrl}${authPath}`;

  const webappSession = session.defaultSession;
  const expirationDate = Math.floor(Date.now() / 1000) + 86400; // 24 hours from now
  const generatedSessionState =
    sessionState || Math.random().toString(36).substring(2, 15);

  try {
    // === KEYCLOAK SESSION COOKIES ===

    // KEYCLOAK_IDENTITY - The identity token
    if (accessToken) {
      await webappSession.cookies.set({
        url: authUrl,
        name: "KEYCLOAK_IDENTITY",
        value: accessToken.substring(0, 4000), // Cookie size limit
        path: authPath,
        secure: true,
        sameSite: "lax",
        expirationDate: expirationDate,
      });
    }

    // KEYCLOAK_SESSION - Session identifier
    await webappSession.cookies.set({
      url: authUrl,
      name: "KEYCLOAK_SESSION",
      value: `${oauthConfig.clientId}/${generatedSessionState}/${generatedSessionState}`,
      path: authPath,
      secure: true,
      sameSite: "lax",
      expirationDate: expirationDate,
    });

    // AUTH_SESSION_ID - Authentication session
    await webappSession.cookies.set({
      url: authUrl,
      name: "AUTH_SESSION_ID",
      value: generatedSessionState,
      path: authPath,
      secure: true,
      sameSite: "lax",
      expirationDate: expirationDate,
    });

    // === APP LEVEL COOKIES ===

    // kc_token cookie for the webapp
    await webappSession.cookies.set({
      url: baseUrl,
      name: "kc_token",
      value: JSON.stringify({ token: accessToken }),
      path: "/",
      secure: true,
      sameSite: "lax",
      expirationDate: expirationDate,
    });

    // kc-callback cookie
    await webappSession.cookies.set({
      url: baseUrl,
      name: `kc-callback-${oauthConfig.clientId}`,
      value: JSON.stringify({ token: accessToken }),
      path: "/",
      secure: true,
      sameSite: "lax",
      expirationDate: expirationDate,
    });
  } catch (err) {
    console.error("Error setting cookies:", err);
  }
}

/**
 * Build the oidc.user object for localStorage injection
 */
export function buildOidcUserObject(tokens: {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  session_state?: string;
  scope?: string;
}): { oidcUserKey: string; oidcUserObj: any } {
  const oauthConfig = getOAuthConfig();
  const iapConfig = getIapConfig();

  // Extract base URL
  let baseUrl: string;
  try {
    const urlObj = new URL(
      iapConfig?.url || "https://wingspan-dev.infosysapps.com",
    );
    baseUrl = urlObj.origin;
  } catch {
    baseUrl = "https://wingspan-dev.infosysapps.com";
  }

  const authPath = baseUrl.includes("wingspan-dev") ? "/auth" : "/auth";
  const realm = baseUrl.includes("wingspan-dev") ? "wingspan" : "sunbird";
  const authority = `${baseUrl}${authPath}/realms/${realm}`;

  // Parse the id_token to get profile info (JWT decode)
  let profile: any = {};
  if (tokens.id_token) {
    try {
      const payloadBase64 = tokens.id_token.split(".")[1];
      const payloadJson = Buffer.from(payloadBase64, "base64").toString("utf8");
      profile = JSON.parse(payloadJson);
    } catch (e) {
      console.error("Failed to decode id_token:", e);
    }
  }

  // Build the oidc.user object matching browser format
  const oidcUserObj = {
    access_token: tokens.access_token,
    expires_at: profile.exp || Math.floor(Date.now() / 1000) + 3600,
    id_token: tokens.id_token || "",
    profile: profile,
    refresh_token: tokens.refresh_token || "",
    scope: tokens.scope || "openid",
    session_state: tokens.session_state || "",
    token_type: "Bearer",
  };

  // The key format used by oidc-client library
  const oidcUserKey = `oidc.user:${authority}:${oauthConfig.clientId}`;

  return { oidcUserKey, oidcUserObj };
}

/**
 * Generate the script to inject tokens into localStorage
 */
export function generateTokenInjectionScript(tokens: {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  session_state?: string;
  scope?: string;
}): string {
  const { oidcUserKey, oidcUserObj } = buildOidcUserObject(tokens);

  const oidcUserJson = JSON.stringify(oidcUserObj)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'");

  return `
    (function() {
      try {
        // PRIMARY: Set oidc.user object (THIS IS WHAT THE BROWSER USES!)
        localStorage.setItem('${oidcUserKey}', '${oidcUserJson}');
        
        // Also set iapUIUserPreference if not exists
        if (!localStorage.getItem('iapUIUserPreference')) {
          localStorage.setItem('iapUIUserPreference', '{"language":"en","themeName":"Onsen Blue Theme"}');
        }
        
        // Set type flag
        localStorage.setItem('type', 'false');
        
        return 'success';
      } catch(e) {
        console.error('[Electron] Injection error:', e);
        return 'error: ' + e.message;
      }
    })();
  `;
