}
import * as fs from "fs";
import AnomalyLoggerManager from "./anomalyLoggerManager";
import { AnomalyLogFile } from "./anomalyLoggerV2";

/**
 * Utilities for exporting and managing anomaly logs
 */
class AnomalyLogExporter {
  /**
   * Get session logs object
   */
  static getSessionLogs(): AnomalyLogFile | null {
    try {
      const logger = AnomalyLoggerManager.getInstance();
      return logger.getSessionLogs();
    } catch (error) {
      console.log("Error getting session logs:", error);
      return null;
    }
  }

  /**
   * Get the local log file path
   */
  static getLogFilePath(): string {
    try {
      const logger = AnomalyLoggerManager.getInstance();
      return logger.getLogFilePath();
    } catch (error) {
      console.log("Error getting log file path:", error);
      return "";
    }
  }

  /**
   * Read raw log file (JSONL format)
   */
  static readRawLogFile(): string {
    const filePath = this.getLogFilePath();
    if (!filePath || !fs.existsSync(filePath)) {
      return "";
    }
    return fs.readFileSync(filePath, "utf-8");
  }

  /**
   * Parse JSONL log file into array of log entries
   */
  static parseLogFile(): any[] {
    const content = this.readRawLogFile();
    if (!content) return [];

    return content
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  /**
   * Export logs to a specific file path
   */
  static exportToFile(filePath: string): boolean {
    try {
      const content = this.readRawLogFile();
      fs.writeFileSync(filePath, content, "utf-8");
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Clear logs (use with caution)
   */
  static clearLogs(): boolean {
    try {
      const filePath = this.getLogFilePath();
      fs.writeFileSync(filePath, "", "utf-8");
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Get log statistics
   */
  static getLogStatistics() {
    const logs = this.getSessionLogs();
    if (!logs) {
      return null;
    }
    return {
      sessionId: logs.sessionId,
      totalAnomalies: logs.totalAnomalies,
      startTime: new Date(logs.startTime).toISOString(),
      endTime: logs.endTime ? new Date(logs.endTime).toISOString() : null,
      anomaliesByType: logs.anomaliesByType,
      durationMinutes: logs.endTime
        ? (logs.endTime - logs.startTime) / (1000 * 60)
        : 0,
    };
  }
}

export default AnomalyLogExporter