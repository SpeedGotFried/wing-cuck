;
import { ipcMain } from "electron";

export interface ExamStartContext {
  candidateId: string;
  examId: string;
  attemptId: string;
  orgId: string;
  rootOrgId: string;
  startTimestamp: number;
  authorization: string;
}

/**
 * Manages exam start API interception and context tracking
 * Receives exam metadata from renderer when user clicks START in exam UI
 */
export class ExamAPIInterceptor {
  private static instance: ExamAPIInterceptor;
  private examContext: ExamStartContext | null = null;

  private constructor() {
    this.setupIpcListeners();
  }

  static getInstance(): ExamAPIInterceptor {
    if (!this.instance) {
      this.instance = new ExamAPIInterceptor();
    }
    return this.instance;
  }

  /**
   * Setup IPC listener for exam start API interception from renderer
   */
  private setupIpcListeners(): void {
    ipcMain.on(
      "IAP:EXAM_START_API_INTERCEPTED",
      (event, context: ExamStartContext) => {
        this.setExamContext(context);
      }
    );
  }

  /**
   * Store exam context when API is intercepted
   */
  setExamContext(context: ExamStartContext): void {
    this.examContext = {
      ...context,
      startTimestamp: Date.now(),
    };
    console.log("[ExamAPIInterceptor] Exam context captured:", {
      candidateId: context.candidateId,
      examId: context.examId,
      orgId: context.orgId,
      rootOrgId: context.rootOrgId,
    });
  }

  /**
   * Get current exam context
   */
  getExamContext(): ExamStartContext | null {
    return this.examContext;
  }

  /**
   * Check if exam is currently active
   */
  isExamActive(): boolean {
    return this.examContext !== null;
  }

  /**
   * Clear exam context (when exam ends)
   */
  clearExamContext(): void {
    this.examContext = null;
  }
}

export const getExamAPIInterceptor = () => ExamAPIInterceptor.getInstance()