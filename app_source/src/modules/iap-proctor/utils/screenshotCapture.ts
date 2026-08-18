}
import { desktopCapturer, screen } from "electron";
import * as fs from "fs";
import * as path from "path";
import { randomBytes } from "crypto";
import { getAnomalyLogger, AnomalyType } from "./anomalyLoggerV2";
import {
  uploadImageFileWithResult,
  isS3UploadInitialized,
} from "./s3UploadService";

let captureInterval: NodeJS.Timeout | null = null;
let isCapturing = false;
let imagesDir: string | null = null;
let activeCaptureContext: ScreenshotCaptureOptions | null = null;
let activeCaptureSequence = 0;

export interface ScreenshotCaptureOptions {
  triggerType?: AnomalyType;
  triggerAnomalyId?: string;
  evidenceSessionId?: string;
}

function createEvidenceSessionId(triggerType?: AnomalyType): string {
  const randomSuffix = randomBytes(4).toString("hex");
  return `${triggerType ?? "SCREENSHOT"}_${Date.now()}_${randomSuffix}`;
}

/**
 * Initialize the images directory for screenshot storage
 * Path: AppData/Roaming/Wingspan/eventlog/{examId}/images/
 */
function initializeImagesDirectory(): string | null {
  const anomalyLogger = getAnomalyLogger();
  const examContext = anomalyLogger.getExamContext();

  if (!examContext) {
    return null;
  }

  const wingspanDir = path.join(
    process.env.APPDATA ||
      path.join(process.env.USERPROFILE || "", "AppData", "Roaming"),
    "Wingspan",
  );

  const imgDir = path.join(
    wingspanDir,
    "eventlog",
    examContext.rootOrgId,
    examContext.orgId,
    examContext.examId,
    examContext.candidateId,
    examContext.attemptId,
    "images",
  );

  if (!fs.existsSync(imgDir)) {
    try {
      fs.mkdirSync(imgDir, { recursive: true });
    } catch (error) {
      console.log(
        "[ScreenshotCapture] Failed to create images directory:",
        error,
      );
      return null;
    }
  }

  return imgDir;
}

/**
 * Capture a screenshot of the entire screen
 * Saves to: {imagesDir}/{candidateId}_{timestamp}.jpeg
 */
export async function captureScreenshotOnce(
  options: ScreenshotCaptureOptions = {},
): Promise<string | null> {
  try {
    const anomalyLogger = getAnomalyLogger();
    const examContext = anomalyLogger.getExamContext();

    if (!examContext) {
      return null;
    }

    imagesDir = imagesDir ?? initializeImagesDirectory();
    if (!imagesDir) return null;

    // Get all displays
    const displays = screen.getAllDisplays();
    const primaryDisplay = screen.getPrimaryDisplay();

    // Get desktop capturer sources
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: {
        width: primaryDisplay.workAreaSize.width,
        height: primaryDisplay.workAreaSize.height,
      },
    });

    if (sources.length === 0) {
      return null;
    }

    // Use the first screen source (primary display)
    const source = sources[0];
    const thumbnail = source.thumbnail;

    if (!thumbnail || thumbnail.isEmpty()) {
      return null;
    }

    // Generate filename: {candidateId}_{timestamp}.jpeg
    const timestamp = Date.now();
    const filename = `${examContext.candidateId}_${timestamp}.jpeg`;
    const filePath = path.join(imagesDir, filename);
    const evidenceSessionId =
      options.evidenceSessionId ?? createEvidenceSessionId(options.triggerType);
    const captureSequence =
      activeCaptureContext &&
      options.evidenceSessionId === activeCaptureContext.evidenceSessionId
        ? ++activeCaptureSequence
        : 1;

    // Convert to JPEG and save locally
    const jpegBuffer = thumbnail.toJPEG(80); // 80% quality
    fs.writeFileSync(filePath, jpegBuffer);

    const captureEntry = anomalyLogger.logAnomaly(
      AnomalyType.SCREENSHOT_CAPTURED,
      {
        evidenceSessionId,
        triggerType: options.triggerType ?? null,
        triggerAnomalyId: options.triggerAnomalyId ?? null,
        imageFileName: filename,
        captureSequence,
        capturedAt: new Date(timestamp).toISOString(),
        sizeBytes: jpegBuffer.length,
        displayCount: displays.length,
        uploadAttempted: isS3UploadInitialized(),
      },
    );

    // Upload to S3 immediately (async, don't block)
    if (isS3UploadInitialized()) {
      uploadImageFileWithResult(filePath)
        .then((result) => {
          anomalyLogger.logAnomaly(AnomalyType.SCREENSHOT_UPLOAD_RESULT, {
            evidenceSessionId,
            screenshotAnomalyId: captureEntry?.id ?? null,
            triggerType: options.triggerType ?? null,
            triggerAnomalyId: options.triggerAnomalyId ?? null,
            imageFileName: filename,
            captureSequence,
            uploadedAt: new Date().toISOString(),
            uploadStatus: result.success ? "success" : "failed",
            s3Key: result.key ?? null,
            reason: result.reason ?? null,
          });
        })
        .catch((error) => {
          anomalyLogger.logAnomaly(AnomalyType.SCREENSHOT_UPLOAD_RESULT, {
            evidenceSessionId,
            screenshotAnomalyId: captureEntry?.id ?? null,
            triggerType: options.triggerType ?? null,
            triggerAnomalyId: options.triggerAnomalyId ?? null,
            imageFileName: filename,
            captureSequence,
            uploadedAt: new Date().toISOString(),
            uploadStatus: "failed",
            s3Key: null,
            reason: error instanceof Error ? error.message : String(error),
          });
          console.log("[ScreenshotCapture] S3 upload failed:", error);
        });
    } else {
      anomalyLogger.logAnomaly(AnomalyType.SCREENSHOT_UPLOAD_RESULT, {
        evidenceSessionId,
        screenshotAnomalyId: captureEntry?.id ?? null,
        triggerType: options.triggerType ?? null,
        triggerAnomalyId: options.triggerAnomalyId ?? null,
        imageFileName: filename,
        captureSequence,
        uploadedAt: new Date().toISOString(),
        uploadStatus: "skipped",
        s3Key: null,
        reason: "s3-upload-not-initialized",
      });
    }

    return filePath;
  } catch (error) {
    console.log("[ScreenshotCapture] Error capturing screenshot:", error);
    return null;
  }
}

/**
 * Start capturing screenshots every 5 seconds
 * Called when window loses focus (anomaly detected)
 */
export function startScreenshotCapture(
  options: ScreenshotCaptureOptions = {},
): void {
  if (isCapturing) {
    return; // Already capturing
  }

  const anomalyLogger = getAnomalyLogger();
  if (!anomalyLogger.isActive()) {
    return; // Exam logging not active
  }

  // Initialize images directory
  imagesDir = initializeImagesDirectory();
  if (!imagesDir) {
    return;
  }

  isCapturing = true;
  activeCaptureSequence = 0;
  activeCaptureContext = {
    ...options,
    evidenceSessionId:
      options.evidenceSessionId ?? createEvidenceSessionId(options.triggerType),
  };

  // Capture immediately
  captureScreenshotOnce(activeCaptureContext);

  // Then capture every 5 seconds
  captureInterval = setInterval(async () => {
    if (isCapturing) {
      await captureScreenshotOnce(activeCaptureContext ?? options);
    }
  }, 5000);
}

/**
 * Stop capturing screenshots
 * Called when window regains focus
 */
export function stopScreenshotCapture(): void {
  if (!isCapturing) {
    return;
  }

  isCapturing = false;
  activeCaptureContext = null;
  activeCaptureSequence = 0;

  if (captureInterval) {
    clearInterval(captureInterval);
    captureInterval = null;
  }
}

/**
 * Check if screenshot capture is currently active
 */
export function isScreenshotCaptureActive(): boolean {
  return isCapturing;
}

/**
 * Cleanup resources
 */
export function cleanupScreenshotCapture(): void {
  stopScreenshotCapture();
  imagesDir = null;
