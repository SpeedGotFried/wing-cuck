;
import AnomalyLoggerV2, {
  initializeAnomalyLogger,
  getAnomalyLogger,
} from "./anomalyLoggerV2";

class AnomalyLoggerManager {
  private static instance: AnomalyLoggerV2 | null = null;

  /**
   * Initialize the logger (call once at app startup)
   */
  static initialize(appVersion: string): AnomalyLoggerV2 {
    if (!this.instance) {
      this.instance = initializeAnomalyLogger(appVersion);
    }
    return this.instance;
  }

  /**
   * Get the logger instance
   */
  static getInstance(): AnomalyLoggerV2 {
    return getAnomalyLogger();
  }

  /**
   * Check if logger is initialized
   */
  static isInitialized(): boolean {
    return this.instance !== null;
  }

  /**
   * Destroy the logger instance
   */
  static destroy(): void {
    if (this.instance) {
      this.instance.cleanup();
      this.instance = null;
    }
  }
}

export default AnomalyLoggerManager