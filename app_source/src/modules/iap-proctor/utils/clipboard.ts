}
import { IpcMainEvent } from "electron";

/**
 * Clear the system clipboard
 */
export function clearClipboard(event: IpcMainEvent): void {
  try {
    const { clipboard } = require("electron");
    clipboard.clear();
    event.reply("IAP:CLIPBOARD_CLEARED", { success: true });
  } catch (error) {
    console.log("clearClipboard error:", error);
    event.reply("IAP:CLIPBOARD_CLEARED", { success: false, error });
  }
}

/**
 * Disable Windows Clipboard History (Win+V)
 */
export async function disableClipboardHistory(
  event: IpcMainEvent
): Promise<void> {
  try {
    if (process.platform === "win32") {
      const { exec } = require("child_process");
      const { promisify } = require("util");
      const execAsync = promisify(exec);

      // Disable Windows Clipboard History (Win+V) via registry
      const regCommand = `Set-ItemProperty -Path "HKCU:\\Software\\Microsoft\\Clipboard" -Name "EnableClipboardHistory" -Value 0 -Type DWord -Force`;
      await execAsync(`powershell -Command "${regCommand}"`);

      event.reply("IAP:CLIPBOARD_HISTORY_DISABLED", { success: true });
    } else {
      event.reply("IAP:CLIPBOARD_HISTORY_DISABLED", {
        success: false,
        error: "Not supported on this platform",
      });
    }
  } catch (error) {
    console.log("disableClipboardHistory error:", error);
    event.reply("IAP:CLIPBOARD_HISTORY_DISABLED", { success: false, error });
  }
}

/**
 * Re-enable Windows Clipboard History after exam
 */
export async function enableClipboardHistory(
  event: IpcMainEvent
): Promise<void> {
  try {
    if (process.platform === "win32") {
      const { exec } = require("child_process");
      const { promisify } = require("util");
      const execAsync = promisify(exec);

      // Re-enable Windows Clipboard History after exam
      const regCommand = `Set-ItemProperty -Path "HKCU:\\Software\\Microsoft\\Clipboard" -Name "EnableClipboardHistory" -Value 1 -Type DWord -Force`;
      await execAsync(`powershell -Command "${regCommand}"`);

      event.reply("IAP:CLIPBOARD_HISTORY_ENABLED", { success: true });
    } else {
      event.reply("IAP:CLIPBOARD_HISTORY_ENABLED", {
        success: false,
        error: "Not supported on this platform",
      });
    }
  } catch (error) {
    console.log("enableClipboardHistory error:", error);
    event.reply("IAP:CLIPBOARD_HISTORY_ENABLED", { success: false, error });
  }
