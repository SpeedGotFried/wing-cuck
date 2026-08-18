}
/**
 * Centralized URL Configuration for IAP Proctor
 *
 * This file contains all URLs used by the IAP Proctor module.
 * URLs are organized by environment (DEV/PROD) and platform (Windows/Mac).
 */

import { app } from "electron";

/**
 * Base URLs for different environments
 */
const BASE_URLS = {
  DEV: {
    UPDATE_SERVER: "http://localhost:3002",
    VERSION_API: "http://127.0.0.1:3002/api/version",
    DEV_SERVER: "http://localhost:5175",
    PROCTOR_BE: "http://localhost:3000",
  },
  PROD: {
    UPDATE_SERVER: "https://lex.infosysapps.com", // TODO: Replace with actual production URL
    VERSION_API:
      "https://lex.infosysapps.com/iwa-api-gw/fe-apis/Infosys/iap-core-proctor-version-check/api/version", // TODO: Replace with actual production URL
  },
};

/**
 * Platform-specific paths for auto-updater
 */
const PLATFORM_PATHS = {
  WINDOWS: "squirrel.windows",
  MAC: "zip/darwin",
} as const;

/**
 * Root Organization Mapping
 * Maps various rootOrg identifiers to their normalized names
 */
const ROOT_ORG_MAP: Record<string, string> = {
  "ba08e4fe-7943-4962-a880-0426497c6d80": "Infosys",
  infosys: "Infosys",
  fifa: "FIFA",
} as const;

/**
 * Get the mapped rootOrg value
 * @param rootOrg - The rootOrg identifier from API interceptor
 * @returns The mapped organization name or the original value if no mapping exists
 */
export const getMappedRootOrg = (rootOrg: string): string => {
  const lowerCaseRootOrg = rootOrg.toLowerCase();
  return ROOT_ORG_MAP[lowerCaseRootOrg] || ROOT_ORG_MAP[rootOrg] || rootOrg;
};

/**
 * Get the current base URL based on environment
 */
export const getBaseUrl = () => (!app.isPackaged ? BASE_URLS.DEV : BASE_URLS.PROD);

/**
 * Get the update server URL
 * Can be overridden by UPDATE_SERVER_URL environment variable
 */
export const getUpdateServerUrl = (): string => {
  return process.env.UPDATE_SERVER_URL || getBaseUrl().UPDATE_SERVER;
};

/**
 * Get the version check API URL
 */
export const getVersionApiUrl = (): string => {
  return !app.isPackaged ? BASE_URLS.DEV.VERSION_API : BASE_URLS.PROD.VERSION_API;
};

/**
 * Get the dev server URL (for development mode)
 */
export const getDevServerUrl = (): string => {
  return BASE_URLS.DEV.DEV_SERVER;
};

/**
 * Extract base origin from a URL
 * e.g., "https://lex.infosysapps.com/page/path" -> "https://lex.infosysapps.com"
 */
export const getBaseOrigin = (urlString: string): string => {
  try {
    const urlObj = new URL(urlString);
    return urlObj.origin;
  } catch {
    return "";
  }
};

/**
 * Get the presign API URL for S3 uploads (used for jpeg and dmp file types).
 * @param baseUrl - Optional base URL to derive origin from (e.g., from iapConfig.url)
 * @param rootOrg - Optional rootOrg value from API interceptor
 *
 * When unpackaged (development) this routes directly to the locally-running NestJS BE
 * (`http://localhost:3000/upload/presign`), bypassing the API gateway prefix
 * that only exists in prod. PROCTOR_BE_URL env var overrides the default
 * for cases where the BE runs on a different host/port.
 */
export const getPresignApiUrl = (
  baseUrl?: string,
  rootOrg?: string,
): string => {
  if (!app.isPackaged) {
    const devProctorBe =
      process.env.PROCTOR_BE_URL || BASE_URLS.DEV.PROCTOR_BE;
    return `${devProctorBe}/upload/presign`;
  }

  const mappedRootOrg = rootOrg ? getMappedRootOrg(rootOrg) : "Infosys";

  if (baseUrl) {
    const origin = getBaseOrigin(baseUrl);
    if (origin) {
      return `${origin}/iwa-api-gw/fe-apis/${mappedRootOrg}/iap-core-proctor-be/upload/presign`;
    }
  }
  return `${getBaseOrigin(getUpdateServerUrl())}/iwa-api-gw/fe-apis/${mappedRootOrg}/iap-core-proctor-be/upload/presign`;
};

/**
 * Get the log upload API URL (used for ndjson and ndjson-diag file types).
 * Log content is sent directly to the backend, which routes it through Kafka
 * before writing to S3 — no presigned URL handshake needed.
 */
export const getLogUploadApiUrl = (
  baseUrl?: string,
  rootOrg?: string,
): string => {
  if (!app.isPackaged) {
    const devProctorBe =
      process.env.PROCTOR_BE_URL || BASE_URLS.DEV.PROCTOR_BE;
    return `${devProctorBe}/upload/log`;
  }

  const mappedRootOrg = rootOrg ? getMappedRootOrg(rootOrg) : "Infosys";

  if (baseUrl) {
    const origin = getBaseOrigin(baseUrl);
    if (origin) {
      return `${origin}/iwa-api-gw/fe-apis/${mappedRootOrg}/iap-core-proctor-be/upload/log`;
    }
  }
  return `${getBaseOrigin(getUpdateServerUrl())}/iwa-api-gw/fe-apis/${mappedRootOrg}/iap-core-proctor-be/upload/log`;
};

/**
 * Get platform-specific path for auto-updater
 * @param platform - The platform ('win32' or 'darwin')
 */
export const getPlatformPath = (platform: string): string => {
  return platform === "win32"
    ? PLATFORM_PATHS.WINDOWS
    : `${PLATFORM_PATHS.MAC}/${platform}`;
};

/**
 * Get the complete feed URL for auto-updater
 * @param platform - The platform ('win32' or 'darwin')
 * @param arch - The architecture ('x64', 'arm64', etc.)
 */
export const getAutoUpdaterFeedUrl = (
  platform: string,
  arch: string,
): string => {
  const updateServerUrl = getUpdateServerUrl();
  return `${updateServerUrl}/apps/${platform}/${arch}`;
};

/**
 * Get the RELEASES file URL for manual version checking
 * @param platform - The platform ('win32' or 'darwin')
 * @param arch - The architecture ('x64', 'arm64', etc.)
 */
export const getReleasesUrl = (platform: string, arch: string): string => {
  const updateServerUrl = getUpdateServerUrl();
  return `${updateServerUrl}/apps/${platform}/${arch}/RELEASES`;
};

/**
 * URL Configuration Export
 * Provides easy access to all URLs used in the IAP Proctor module
 */
export const IapProctorUrls = {
  // Environment-based URLs
  updateServer: getUpdateServerUrl,
  versionApi: getVersionApiUrl,
  devServer: getDevServerUrl,
  presignApi: getPresignApiUrl,
  logUploadApi: getLogUploadApiUrl,

  // Platform-specific URLs
  autoUpdaterFeed: getAutoUpdaterFeedUrl,
  releases: getReleasesUrl,

  // Helper functions
  getPlatformPath,
  getMappedRootOrg,
} as const