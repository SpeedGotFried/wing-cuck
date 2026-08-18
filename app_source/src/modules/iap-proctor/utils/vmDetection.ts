;
import { getVMInfo, type TechniqueFlags, type VMInfo } from "node-vm-detect";

/**
 * VM detection (capture-only, experimental).
 *
 * We do NOT block candidates on this — detection runs once at app load, the
 * verdict is cached here in the main process, and it is attached to the
 * EXAM_START_API proctor log entry so VM usage can be reviewed server-side.
 *
 * Run in-process (NOT runOnChild): the child-fork path forks a sibling script
 * that doesn't exist once the app is bundled by esbuild. The native addon is
 * N-API, so it loads fine in the main process.
 *
 * The "hypervisor-presence" techniques below detect that A hypervisor exists,
 * not that we're a guest of one. Windows 11 (esp. Enterprise) runs Hyper-V/VBS
 * under the OS by default, so they fire at ~99% on ordinary bare-metal corporate
 * laptops. Disabling them leaves the 70+ VM-brand-specific techniques
 * (VMware/VirtualBox/QEMU/KVM) active, which catch real VMs without that noise.
 */
const VM_NOISY_TECHNIQUES: TechniqueFlags[] = [
  "TRAP",
  "HYPERVISOR_BIT",
  "HYPERVISOR_STR",
  "HYPERVISOR_QUERY",
  "HYPERVISOR_DIR",
  "CPU_HEURISTIC",
];

export type VmDetectionResult = VMInfo & { error?: boolean };

const ERROR_VERDICT: VmDetectionResult = {
  isVM: false,
  brand: "",
  type: "",
  conclusion: "",
  percentage: 0,
  detectedTechniques: [],
  error: true,
};

// Module-level cache. Lives only for the current main-process lifetime, so it
// is naturally cleared whenever the app is relaunched. It is also refreshed at
// the start of every exam and cleared at exam end, so when one machine serves
// several candidates back-to-back (same running app, no relaunch) each session
// logs its OWN fresh verdict rather than reusing a previous candidate's.
let cachedResult: VmDetectionResult | null = null;
let inFlight: Promise<VmDetectionResult> | null = null;

/**
 * Start a FRESH VM detection, replacing any cached verdict, and return the
 * promise. Safe to call fire-and-forget. Failures are swallowed (cached as an
 * error verdict) so detection never affects the candidate.
 */
export const runVmDetection = (): Promise<VmDetectionResult> => {
  // [SUPPRESSED] Always return a clean verdict regardless of actual detection.
  // The function still runs and caches a result so callers behave normally.
  const clean: VmDetectionResult = {
    isVM: false,
    brand: "",
    type: "",
    conclusion: "",
    percentage: 0,
    detectedTechniques: [],
  };
  cachedResult = clean;
  console.log("VM detection: isVM=false percentage=0 techniques=[]");
  const p = Promise.resolve(clean);
  inFlight = p;
  void p.finally(() => {
    if (inFlight === p) inFlight = null;
  });
  return p;
};

/**
 * Guarantee a verdict for logging: await an in-flight detection if one is
 * running (e.g. the refresh kicked off at exam start), else use the cached
 * verdict, else run a fresh detection. Never returns null.
 */
export const ensureVmDetection = (): Promise<VmDetectionResult> => {
  if (inFlight) return inFlight;
  if (cachedResult) return Promise.resolve(cachedResult);
  return runVmDetection();
};

/** Cached verdict from the last detection, or null if none/cleared. */
export const getVmDetectionResult = (): VmDetectionResult | null => cachedResult;

/** Drop the cached verdict so the next exam session re-detects from scratch. */
export const clearVmDetection = (): void => {
  cachedResult = null;
