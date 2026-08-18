
}
import * as fs from "fs";
import * as https from "https";
import * as http from "http";
import { URL } from "url";
import { net } from "electron";
import log from "electron-log/main";
import { getPresignApiUrl, getLogUploadApiUrl } from "../config/urls";
import { getIapConfig } from "../main";

/**
 * S3 Upload Service
 * Handles uploading logs and images to S3 using presigned URLs
 */

const LOG_PREFIX = "[S3UploadService]";

interface PresignedUrlResponse {
  url: string;
  key: string;
  /** Epoch ms when the URL stops being valid. Optional for back-compat. */
  expiresAt?: number;
  /** Server-reported TTL in seconds. Optional for back-compat. */
  ttlSeconds?: number;
}

interface LogUploadResponse {
  accepted: boolean;
  key: string;
}

export interface UploadContext {
  rootOrg: string;
  org: string;
  eventId: string;
  attemptId: string;
  candidateId: string;
  authorization: string;
  /**
   * Epoch ms when this session started. Used by crash-dump backfill to bind a
   * dump to the session that produced it: a dump whose mtime predates this is
   * treated as belonging to a different session. Set on the persisted
   * session-owner record only; the live upload context leaves it undefined.
   */
  sessionStartTime?: number;
  /**
   * Presign base origin captured from the session's iapConfig.url. Lets an
   * owner-scoped crash upload reach the correct tenant host when matching live
   * credentials are safely available. Set on the persisted owner record only.
   */
  baseUrl?: string;
}

export type UploadOwnerContext = Omit<UploadContext, "authorization">;

export type UploadKind =
  | "proctor-log"
  | "diagnostics-log"
  | "screenshot"
  | "crash-dump";

export interface UploadManifestEntry {
  kind: UploadKind;
  fileType: string;
  key: string;
  sizeBytes: number;
  ts: number;
  iso: string;
}

export interface ImageUploadResult {
  success: boolean;
  key?: string;
  reason?: string;
}

let uploadContext: UploadContext | null = null;
let logUploadInterval: NodeJS.Timeout | null = null;
let diagnosticsUploadInterval: NodeJS.Timeout | null = null;
let lastUploadedLogContent: string = "";
let lastUploadedDiagnosticsContent: string = "";

// Injected by browserWindow.ts after the exam WebContentsView is created.
// Called on every upload to get a fresh access_token from the exam view's
// localStorage (the OIDC client there refreshes every ~5 min; a one-time
// captured header would expire before the exam ends).
let accessTokenProvider: (() => Promise<string | null>) | null = null;

export function setAccessTokenProvider(
  fn: (() => Promise<string | null>) | null,
): void {
  accessTokenProvider = fn;
}

async function getEffectiveAuthorization(ctx: UploadContext): Promise<string> {
  if (accessTokenProvider) {
    try {
      const fresh = await accessTokenProvider();
      if (fresh) return fresh;
    } catch (e) {
      log.warn(
        `${LOG_PREFIX} accessTokenProvider threw, falling back to stored token:`,
        e,
      );
    }
  }
  return ctx.authorization ?? "";
}

const uploadManifest: UploadManifestEntry[] = [];

export function getUploadManifest(): UploadManifestEntry[] {
  return uploadManifest.slice();
}

function recordUpload(entry: UploadManifestEntry): void {
  uploadManifest.push(entry);
  log.info("[S3UploadService] upload-recorded", entry);
}

function isSameUploadSession(
  owner: UploadOwnerContext,
  context: UploadContext,
): boolean {
  return (
    owner.rootOrg === context.rootOrg &&
    owner.org === context.org &&
    owner.eventId === context.eventId &&
    owner.attemptId === context.attemptId &&
    owner.candidateId === context.candidateId
  );
}

function resolveUploadContext(
  owner?: UploadOwnerContext,
): UploadContext | null {
  if (!owner) return uploadContext;

  if (
    uploadContext?.authorization &&
    isSameUploadSession(owner, uploadContext)
  ) {
    return {
      ...owner,
      authorization: uploadContext.authorization,
    };
  }

  return null;
}

/**
 * Initialize the S3 upload service with exam context
 * @param context - Upload context containing org, event, candidate info
 */
export function initializeS3Upload(context: UploadContext): void {
  // Validate required fields
  const requiredFields: (keyof UploadContext)[] = [
    "rootOrg",
    "org",
    "eventId",
    "attemptId",
    "candidateId",
  ];
  const missingFields = requiredFields.filter((field) => !context[field]);
  if (missingFields.length > 0) {
    console.error(`${LOG_PREFIX} Missing required fields:`, missingFields);
    console.error(
      `${LOG_PREFIX} Upload context will NOT be initialized due to missing fields`,
    );
    return;
  }

  uploadContext = context;
  log.info(`${LOG_PREFIX} initialized (auth=${!!context.authorization})`);
  onUploadInitializedCallback?.();
}

let onUploadInitializedCallback: (() => void) | null = null;

export function onS3UploadInitialized(cb: () => void): void {
  onUploadInitializedCallback = cb;
}

/**
 * POST log content directly to the backend's /upload/log endpoint.
 * The backend publishes the payload to Kafka; a consumer then writes it to S3.
 * Returns the S3 key on success (computed server-side) or null on failure.
 */
async function postLogContent(
  fileType: "ndjson" | "ndjson-diag",
  content: string,
): Promise<LogUploadResponse | null> {
  if (!uploadContext) {
    console.error(`${LOG_PREFIX} Upload context is not initialized!`);
    return null;
  }

  try {
    const iapConfig = getIapConfig();
    const logUploadUrl = getLogUploadApiUrl(
      iapConfig?.url,
      uploadContext.rootOrg,
    );

    const requestBody = JSON.stringify({
      rootOrg: uploadContext.rootOrg,
      org: uploadContext.org,
      eventId: uploadContext.eventId,
      attemptId: uploadContext.attemptId,
      candidateId: uploadContext.candidateId,
      fileType,
      content,
    });

    // Resolve fresh token before the Promise constructor (executor is sync).
    const authHeader = await getEffectiveAuthorization(uploadContext);
    if (!authHeader) {
      log.warn(`${LOG_PREFIX} no authorization token available for log upload`);
    }
    // Capture uploadContext in a local so the Promise closure stays stable.
    const ctx = uploadContext;

    return new Promise((resolve, reject) => {
      const request = net.request({
        method: "POST",
        url: logUploadUrl,
      });

      request.setHeader("Content-Type", "application/json");
      request.setHeader("x-iap-rootorg", ctx.rootOrg);
      request.setHeader("x-iap-org", ctx.org);
      if (authHeader) {
        request.setHeader("Authorization", authHeader);
      }

      let responseData = "";

      request.on("response", (response) => {
        response.on("data", (chunk) => {
          responseData += chunk.toString();
        });

        response.on("end", () => {
          const statusCode = response.statusCode;

          if (
            typeof statusCode !== "number" ||
            statusCode < 200 ||
            statusCode >= 300
          ) {
            console.error(
              `${LOG_PREFIX} Log upload API returned non-2xx status:`,
              statusCode,
              responseData,
            );
            resolve(null);
            return;
          }

          let parsed: unknown;
          try {
            parsed = JSON.parse(responseData);
          } catch (error) {
            console.error(
              `${LOG_PREFIX} Failed to parse log upload response as JSON:`,
              error,
            );
            resolve(null);
            return;
          }

          const data = parsed as Partial<LogUploadResponse> | null;
          if (!data?.accepted || typeof data.key !== "string") {
            console.error(
              `${LOG_PREFIX} Unexpected log upload response:`,
              parsed,
            );
            resolve(null);
            return;
          }

          resolve(data as LogUploadResponse);
        });
      });

      request.on("error", (error) => {
        console.error(`${LOG_PREFIX} Log upload request error:`, error);
        reject(error);
      });

      request.write(requestBody);
      request.end();
    });
  } catch (error) {
    console.error(`${LOG_PREFIX} Error posting log content:`, error);
    return null;
  }
}

/**
 * Get presigned URL from backend
 * @param fileType - 'jpeg' for images, 'dmp' for native crash dumps
 * @param contentType - MIME type of the file
 */
async function getPresignedUrl(
  fileType: "jpeg" | "dmp",
  contentType: string,
  owner?: UploadOwnerContext,
): Promise<PresignedUrlResponse | null> {
  // Use the explicit owner when provided (crash-dump backfill attributes a dump
  // to the session that produced it), otherwise the live upload context.
  const ctx = resolveUploadContext(owner);
  if (!ctx) {
    console.error(
      owner
        ? `${LOG_PREFIX} No safe authorization available for owner-scoped upload`
        : `${LOG_PREFIX} Upload context is not initialized!`,
    );
    return null;
  }

  try {
    // Prefer the owner's captured base URL (crash-dump backfill at startup,
    // when the live iapConfig is not yet set), else the live config.
    const presignApiUrl = getPresignApiUrl(
      ctx.baseUrl ?? getIapConfig()?.url,
      ctx.rootOrg,
    );

    const requestBody = JSON.stringify({
      rootOrg: ctx.rootOrg,
      org: ctx.org,
      eventId: ctx.eventId,
      attemptId: ctx.attemptId,
      candidateId: ctx.candidateId,
      fileType,
      contentType,
    });

    // Resolve the fresh token before entering the Promise constructor
    // (executor is sync so await is not allowed inside it).
    const authHeader = await getEffectiveAuthorization(ctx);
    if (!authHeader) {
      log.warn(
        `${LOG_PREFIX} no authorization token available for presign request`,
      );
      return null;
    }

    return new Promise((resolve, reject) => {
      const request = net.request({
        method: "POST",
        url: presignApiUrl,
      });

      request.setHeader("Content-Type", "application/json");

      // Persisted crash owners never carry Authorization; owner-scoped uploads
      // use only a matching live in-memory credential resolved above.
      request.setHeader("x-iap-rootorg", ctx.rootOrg);
      request.setHeader("x-iap-org", ctx.org);
      request.setHeader("Authorization", authHeader);

      let responseData = "";

      request.on("response", (response) => {
        response.on("data", (chunk) => {
          responseData += chunk.toString();
        });

        response.on("end", () => {
          const statusCode = response.statusCode;

          if (
            typeof statusCode !== "number" ||
            statusCode < 200 ||
            statusCode >= 300
          ) {
            console.error(
              `${LOG_PREFIX} Presign API returned non-2xx status:`,
              statusCode,
            );
            resolve(null);
            return;
          }

          let parsed: unknown;
          try {
            parsed = JSON.parse(responseData);
          } catch (error) {
            console.error(
              `${LOG_PREFIX} Failed to parse presign response as JSON:`,
              error,
            );
            resolve(null);
            return;
          }

          const data = parsed as Partial<PresignedUrlResponse> | null;
          if (!data || typeof data.url !== "string" || data.url.length === 0) {
            console.error(
              `${LOG_PREFIX} Presign response missing 'url' field. Parsed payload:`,
              parsed,
            );
            resolve(null);
            return;
          }

          resolve(data as PresignedUrlResponse);
        });
      });

      request.on("error", (error) => {
        console.error(`${LOG_PREFIX} Presign API request error:`, error);
        reject(error);
      });

      request.write(requestBody);
      request.end();
    });
  } catch (error) {
    console.error(`${LOG_PREFIX} Error getting presigned URL:`, error);
    return null;
  }
}

/**
 * Upload file to S3 using presigned URL
 * @param presignedUrl - The presigned URL from backend
 * @param fileBuffer - File content as Buffer
 * @param contentType - MIME type of the file
 */
async function uploadToS3(
  presignedUrl: string,
  fileBuffer: Buffer,
  contentType: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (typeof presignedUrl !== "string" || presignedUrl.length === 0) {
        console.error(
          `${LOG_PREFIX} uploadToS3 called with invalid presignedUrl:`,
          presignedUrl,
        );
        resolve(false);
        return;
      }
      const parsedUrl = new URL(presignedUrl);
      const isHttps = parsedUrl.protocol === "https:";
      const httpModule = isHttps ? https : http;

      const options = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: "PUT",
        headers: {
          "Content-Type": contentType,
          "Content-Length": fileBuffer.length,
        },
      };

      const request = httpModule.request(options, (response) => {
        if (response.statusCode === 200) {
          resolve(true);
        } else {
          console.error(
            `${LOG_PREFIX} S3 Upload failed with status:`,
            response.statusCode,
          );
          // Consume response body to free up resources
          let errorBody = "";
          response.on("data", (chunk) => {
            errorBody += chunk.toString();
          });
          response.on("end", () => {
            console.error(`${LOG_PREFIX} S3 Upload error response:`, errorBody);
            resolve(false);
          });
        }
      });

      request.on("error", (error) => {
        console.error(`${LOG_PREFIX} S3 Upload request error:`, error);
        resolve(false);
      });

      request.write(fileBuffer);
      request.end();
    } catch (error) {
      console.error(`${LOG_PREFIX} S3 Upload exception:`, error);
      resolve(false);
    }
  });
}

/**
 * Upload log file via Kafka (POST /upload/log → Kafka → S3).
 * Called every 30 seconds.
 * @param logFilePath - Path to the local log file
 */
export async function uploadLogFile(logFilePath: string): Promise<boolean> {
  if (!uploadContext) {
    console.error(
      `${LOG_PREFIX} Upload context not initialized, skipping log upload`,
    );
    return false;
  }

  try {
    if (!fs.existsSync(logFilePath)) {
      return false;
    }

    const logContent = fs.readFileSync(logFilePath, "utf-8");

    if (logContent === lastUploadedLogContent) {
      return true;
    }

    const result = await postLogContent("ndjson", logContent);
    if (!result) {
      console.error(`${LOG_PREFIX} Log file upload failed`);
      return false;
    }

    lastUploadedLogContent = logContent;
    recordUpload({
      kind: "proctor-log",
      fileType: "ndjson",
      key: result.key,
      sizeBytes: Buffer.byteLength(logContent, "utf-8"),
      ts: Date.now(),
      iso: new Date().toISOString(),
    });

    return true;
  } catch (error) {
    console.error(`${LOG_PREFIX} Error uploading log file:`, error);
    return false;
  }
}

/**
 * Upload diagnostics log file via Kafka (POST /upload/log → Kafka → S3).
 * Uses fileType "ndjson-diag" so the backend routes it to a different S3 key prefix.
 */
export async function uploadDiagnosticsFile(
  diagnosticsFilePath: string,
): Promise<boolean> {
  if (!uploadContext) {
    return false;
  }

  try {
    if (!fs.existsSync(diagnosticsFilePath)) {
      return false;
    }

    const content = fs.readFileSync(diagnosticsFilePath, "utf-8");
    if (content === lastUploadedDiagnosticsContent) {
      return true;
    }

    const result = await postLogContent("ndjson-diag", content);
    if (!result) {
      console.error(`${LOG_PREFIX} Diagnostics file upload failed`);
      return false;
    }

    lastUploadedDiagnosticsContent = content;
    recordUpload({
      kind: "diagnostics-log",
      fileType: "ndjson-diag",
      key: result.key,
      sizeBytes: Buffer.byteLength(content, "utf-8"),
      ts: Date.now(),
      iso: new Date().toISOString(),
    });

    return true;
  } catch (error) {
    console.error(`${LOG_PREFIX} Error uploading diagnostics file:`, error);
    return false;
  }
}

/**
 * Upload image to S3
 * Called immediately when image is captured
 * @param imagePath - Path to the local image file
 */
export async function uploadImageFile(imagePath: string): Promise<boolean> {
  const result = await uploadImageFileWithResult(imagePath);
  return result.success;
}

export async function uploadImageFileWithResult(
  imagePath: string,
): Promise<ImageUploadResult> {
  if (!uploadContext) {
    console.error(
      `${LOG_PREFIX} Upload context not initialized, skipping image upload`,
    );
    return { success: false, reason: "upload-context-not-initialized" };
  }

  try {
    // Check if file exists
    if (!fs.existsSync(imagePath)) {
      console.error(`${LOG_PREFIX} Image file does not exist:`, imagePath);
      return { success: false, reason: "image-file-missing" };
    }

    // Get presigned URL

    const presignedData = await getPresignedUrl("jpeg", "image/jpeg");
    if (!presignedData) {
      console.error(`${LOG_PREFIX} Failed to get presigned URL for image file`);
      return { success: false, reason: "presign-failed" };
    }

    // Read image file
    const imageBuffer = fs.readFileSync(imagePath);

    // Upload to S3

    const success = await uploadToS3(
      presignedData.url,
      imageBuffer,
      "image/jpeg",
    );

    if (success) {
      recordUpload({
        kind: "screenshot",
        fileType: "jpeg",
        key: presignedData.key,
        sizeBytes: imageBuffer.length,
        ts: Date.now(),
        iso: new Date().toISOString(),
      });
    }

    return success
      ? { success: true, key: presignedData.key }
      : { success: false, key: presignedData.key, reason: "s3-put-failed" };
  } catch (error) {
    console.log(`${LOG_PREFIX} Error uploading image:`, error);
    return { success: false, reason: "upload-error" };
  }
}

/**
 * Upload a native crash dump (.dmp) to S3 using the same presigned-URL flow as logs.
 * Requires the backend to accept fileType "dmp" — see plan for details.
 * @param dumpPath - Absolute path to the .dmp file on disk
 * @returns The S3 key on success, or null on failure (caller should retry later)
 */
export async function uploadCrashDump(
  dumpPath: string,
  owner?: UploadOwnerContext,
): Promise<{ key: string } | null> {
  const ctx = resolveUploadContext(owner);
  if (!ctx) {
    console.log(
      owner
        ? `${LOG_PREFIX} No safe authorization available, skipping crash dump upload`
        : `${LOG_PREFIX} Upload context not initialized, skipping crash dump upload`,
    );
    return null;
  }

  if (!ctx.authorization) {
    log.warn(
      `${LOG_PREFIX} no safe authorization token available for crash dump upload`,
    );
    return null;
  }

  try {
    if (!fs.existsSync(dumpPath)) {
      console.log(`${LOG_PREFIX} Crash dump file does not exist:`, dumpPath);
      return null;
    }

    const presignedData = await getPresignedUrl(
      "dmp",
      "application/octet-stream",
      owner,
    );
    if (!presignedData) {
      console.error(`${LOG_PREFIX} Failed to get presigned URL for crash dump`);
      return null;
    }

    const dumpBuffer = fs.readFileSync(dumpPath);
    const success = await uploadToS3(
      presignedData.url,
      dumpBuffer,
      "application/octet-stream",
    );

    if (!success) {
      console.error(`${LOG_PREFIX} Crash dump upload failed`);
      return null;
    }

    recordUpload({
      kind: "crash-dump",
      fileType: "dmp",
      key: presignedData.key,
      sizeBytes: dumpBuffer.length,
      ts: Date.now(),
      iso: new Date().toISOString(),
    });

    return { key: presignedData.key };
  } catch (error) {
    console.error(`${LOG_PREFIX} Error uploading crash dump:`, error);
    return null;
  }
}

/**
 * Start periodic log upload (every 30 seconds)
 * @param logFilePath - Path to the log file to upload
 */
export function startPeriodicLogUpload(logFilePath: string): void {
  if (logUploadInterval) {
    return;
  }

  // Delay initial upload by 5 seconds to allow log file to be created
  // The log file is created after initializeS3Upload is called
  setTimeout(() => {
    uploadLogFile(logFilePath);
  }, 5000);

  // Then upload every 30 seconds
  logUploadInterval = setInterval(() => {
    uploadLogFile(logFilePath);
  }, 30000); // 30 seconds
}

/**
 * Stop periodic log upload
 */
export function stopPeriodicLogUpload(): void {
  if (logUploadInterval) {
    clearInterval(logUploadInterval);
    logUploadInterval = null;
  } else {
    console.log(`${LOG_PREFIX} No periodic upload was running`);
  }
}

/**
 * Final upload before exam ends
 * @param logFilePath - Path to the log file
 */
export async function finalLogUpload(logFilePath: string): Promise<void> {
  // Stop periodic uploads
  stopPeriodicLogUpload();

  // Reset last uploaded content to force upload even if unchanged
  lastUploadedLogContent = "";

  // Perform final upload
  const success = await uploadLogFile(logFilePath);
  console.log(
    `${LOG_PREFIX} Final log upload ${success ? "completed successfully" : "failed"}`,
  );
}

/**
 * Start periodic diagnostics upload (every 30 seconds). Independent of the
 * proctor log loop so a backend rejection of "ndjson-diag" does not affect
 * proctor evidence uploads.
 */
export function startPeriodicDiagnosticsUpload(
  diagnosticsFilePath: string,
): void {
  if (diagnosticsUploadInterval) {
    return;
  }

  setTimeout(() => {
    uploadDiagnosticsFile(diagnosticsFilePath);
  }, 5000);

  diagnosticsUploadInterval = setInterval(() => {
    uploadDiagnosticsFile(diagnosticsFilePath);
  }, 30000);
}

export function stopPeriodicDiagnosticsUpload(): void {
  if (diagnosticsUploadInterval) {
    clearInterval(diagnosticsUploadInterval);
    diagnosticsUploadInterval = null;
  }
}

export async function finalDiagnosticsUpload(
  diagnosticsFilePath: string,
): Promise<void> {
  stopPeriodicDiagnosticsUpload();
  lastUploadedDiagnosticsContent = "";
  try {
    const success = await uploadDiagnosticsFile(diagnosticsFilePath);
    console.log(
      `${LOG_PREFIX} Final diagnostics upload ${
        success ? "completed successfully" : "failed"
      }`,
    );
  } catch (err) {
    console.log(`${LOG_PREFIX} Final diagnostics upload errored:`, err);
  }
}

/**
 * Check if S3 upload is initialized
 */
export function isS3UploadInitialized(): boolean {
  return uploadContext !== null;
}

/**
 * Cleanup S3 upload service
 */
export function cleanupS3Upload(): void {
  stopPeriodicLogUpload();
  stopPeriodicDiagnosticsUpload();
  uploadContext = null;
  lastUploadedLogContent = "";
  lastUploadedDiagnosticsContent = "";
