;
import { ipcRenderer } from "electron";

/**
 * Intercepts the exam START API call in the renderer process
 * Captures exam metadata from:
 * - URL path: /attempts/start/{examId}/{candidateId}
 * - Request headers: x-iap-org, x-iap-rootorg, x-iap-userid
 */
export class ExamStartAPIInterceptor {
  private static instance: ExamStartAPIInterceptor;
  private intercepted: boolean = false;

  private constructor() {
    this.setupFetchInterceptor();
  }

  static getInstance(): ExamStartAPIInterceptor {
    if (!this.instance) {
      this.instance = new ExamStartAPIInterceptor();
    }
    return this.instance;
  }

  /**
   * Setup fetch interceptor to catch exam start API calls
   */
  private setupFetchInterceptor(): void {
    const originalFetch = window.fetch;

    window.fetch = async (...args: any[]) => {
      const [resource, config] = args;
      const url = typeof resource === "string" ? resource : resource?.url;

      // Match exam start API pattern
      // Pattern: /api-gw/fe-apis/{TENANT}/iap-core-be/v1/attempts/start/{examId}/{candidateId}
      // Tenant is dynamic and varies by organization
      const examStartPattern =
        /\/api-gw\/fe-apis\/[^\/]+\/iap-core-be\/v1\/attempts\/start\/([^\/]+)\/([^\/\?]+)/i;

      console.log(
        "[ExamStartAPIInterceptor] Fetch intercepted:",
        url?.substring(0, 100)
      );

      if (examStartPattern.test(url)) {
        console.log(
          "[ExamStartAPIInterceptor] ✓ MATCHED exam start API call:",
          url
        );
        this.handleExamStartAPI(url, config);
      }

      // Call original fetch
      return originalFetch.apply(window, args as any);
    };
    console.log("[ExamStartAPIInterceptor] Fetch interceptor setup complete");
  }

  /**
   * Handle exam start API call and extract context
   */
  private handleExamStartAPI(url: string, config: any): void {
    try {
      // Parse URL to extract examId and candidateId
      const urlObj = new URL(url, window.location.origin);
      const pathParts = urlObj.pathname.split("/").filter(Boolean);

      // Find the indices for 'start', examId, and candidateId
      const startIndex = pathParts.findIndex((p) => p === "start");
      const examId = pathParts[startIndex + 1];
      const candidateIdFromUrl = pathParts[startIndex + 2];

      // Extract headers from request config
      const headers = config?.headers || {};
      const orgId = headers["x-iap-org"] || headers["X-Iap-Org"] || "";
      const rootOrgId =
        headers["x-iap-rootorg"] || headers["X-Iap-Rootorg"] || "";
      const userIdFromHeader =
        headers["x-iap-userid"] ||
        headers["X-Iap-Userid"] ||
        candidateIdFromUrl;
      const authorization =
        headers["Authorization"] || headers["authorization"] || "";
      const attemptId =
        headers["x-iap-attemptid"] || headers["X-Iap-Attemptid"] || "";

      const candidateId = userIdFromHeader || candidateIdFromUrl;

      if (!candidateId || !examId) {
        console.warn(
          "[ExamStartAPIInterceptor] Missing candidateId or examId:",
          {
            candidateId,
            examId,
          }
        );
        return;
      }

      const examContext = {
        candidateId,
        examId,
        attemptId,
        orgId,
        rootOrgId,
        authorization,
        startTimestamp: Date.now(),
      };

      console.log(
        "[ExamStartAPIInterceptor] Exam context captured:",
        examContext
      );

      // Send to main process only once
      if (!this.intercepted) {
        this.intercepted = true;
        ipcRenderer.send("IAP:EXAM_START_API_INTERCEPTED", examContext);
      }
    } catch (error) {
      console.log("[ExamStartAPIInterceptor] Error parsing exam API:", error);
    }
  }
}

/**
 * Initialize interceptor on page load
 */
export function initializeExamStartAPIInterceptor(): void {
  console.log("[ExamStartAPIInterceptor] Initializing...");
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      ExamStartAPIInterceptor.getInstance();
      console.log(
        "[ExamStartAPIInterceptor] ✓ Initialized on DOMContentLoaded"
      );
    });
  } else {
    ExamStartAPIInterceptor.getInstance();
    console.log(
      "[ExamStartAPIInterceptor] ✓ Initialized immediately (document already loaded)"
    );
  }
}

// Auto-initialize when module loads
initializeExamStartAPIInterceptor()