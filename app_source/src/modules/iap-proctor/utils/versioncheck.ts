}
import { win } from "@common/root";
import { setIapProctorData, getIapProctorData } from "../main";
import { IapProctorUrls } from "../config/urls";

export const setupCustomUserAgent = () => {
  const customUserAgent = `WingSpanProctorApp/1.0.0 (Electron) Agent`;
  win.webContents.setUserAgent(customUserAgent);
  return customUserAgent;
};

export const fetchVersionFromAPI = async (
  customUserAgent: string,
  retries = 3,
  delay = 1000
) => {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // Get API URL from centralized config (automatically handles DEV/PROD)
      const apiUrl = IapProctorUrls.versionApi();

      const response = await fetch(apiUrl, {
        headers: {
          "User-Agent": customUserAgent,
        },
      });

      if (response.ok) {
        const data = await response.json();
        // Store the version data
        setIapProctorData({ ...getIapProctorData(), apiVersion: data });
        return data;
      } else {
        if (attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    } catch (err) {
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  return null;
};

/**
 * Compares two semantic versions (major.minor.patch) - minimum version check.
 * The API value is treated as the MINIMUM acceptable app version.
 *
 * @param current - Current app version (e.g., "2.9.3")
 * @param required - Minimum required version from the API (e.g., "2.9.3")
 * @returns true if current >= required, false otherwise
 *
 * Examples:
 *   - current: 2.9.3, required: 2.9.3 -> true  (equal, allowed)
 *   - current: 3.0.0, required: 2.9.3 -> true  (app is newer, allowed)
 *   - current: 2.10.0, required: 2.9.3 -> true (app is newer, allowed)
 *   - current: 2.9.2, required: 2.9.3 -> false (app is older, update required)
 *   - current: 1.9.9, required: 2.0.0 -> false (app is older, update required)
 */
export const isVersionCompatible = (
  current: string,
  required: string
): boolean => {
  const parseVersion = (version: string): [number, number, number] => {
    const parts = version.split(".").map(Number);
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  };

  const [currentMajor, currentMinor, currentPatch] = parseVersion(current);
  const [requiredMajor, requiredMinor, requiredPatch] = parseVersion(required);

  // Compare major version
  if (currentMajor > requiredMajor) {
    return true; // App major is higher than API, allowed
  }
  if (currentMajor < requiredMajor) {
    return false; // API requires higher major version, blocked
  }

  // Major versions equal, compare minor version
  if (currentMinor > requiredMinor) {
    return true; // App minor is higher than API, allowed
  }
  if (currentMinor < requiredMinor) {
    return false; // API requires higher minor version, blocked
  }

  // Major and minor equal, compare patch version
  return currentPatch >= requiredPatch; // App patch must be >= API patch
};

export const initializeVersionCheck = async () => {
  const userAgent = setupCustomUserAgent();
  const apiVersionData = await fetchVersionFromAPI(userAgent);

  if (apiVersionData && apiVersionData.version) {
    const { app } = require("electron");
    const currentVersion = app.getVersion();
    const requiredVersion = apiVersionData.version;

    const isCompatible = isVersionCompatible(currentVersion, requiredVersion);

    console.log(
      `Version Check: Current=${currentVersion}, Required=${requiredVersion}, Compatible=${isCompatible}`
    );

    // Store compatibility result
    setIapProctorData({
      ...getIapProctorData(),
      apiVersion: apiVersionData,
      isVersionCompatible: isCompatible,
      currentVersion,
      requiredVersion,
    });

    if (!isCompatible) {
      console.warn(
        "⚠️ App version is not compatible with required version. Update needed!"
      );
      // You can add UI notification or blocking logic here
    }

    return { isCompatible, currentVersion, requiredVersion };
  }

  return null;
}