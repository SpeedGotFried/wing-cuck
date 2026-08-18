/**
 * build-patcher.js
 *
 * Run this once to produce wingspan-patcher.exe
 * Usage: node build-patcher.js
 *
 * What it does:
 *   1. Compiles the modified TypeScript source  →  app/main.js
 *   2. Reads app/main.js and base64-encodes it
 *   3. Injects it into patcher/template.js      →  patcher-dist.js
 *   4. Compiles patcher-dist.js to a standalone  →  wingspan-patcher.exe
 *      Windows exe using pkg (auto-installed via npx)
 *   5. Cleans up temp files
 */

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;

function run(cmd, label) {
  console.log(`\n  › ${label}`);
  execSync(cmd, { cwd: ROOT, stdio: "inherit" });
}

async function main() {
  console.log("\n╔══════════════════════════════════════════╗");
  console.log("║   Wingspan Patcher Builder               ║");
  console.log("╚══════════════════════════════════════════╝");

  // ── Step 1: Compile TypeScript ────────────────────────────────────────────
  console.log("\n[1/4] Compiling TypeScript source...");
  // run("npm run tsbuild", "tsc + esbuild  →  app/main.js");

  // ── Step 2: Read & encode app/main.js ────────────────────────────────────
  console.log("\n[2/4] Encoding patched main.js...");
  const mainJsPath = path.join(ROOT, "app", "main.js");
  if (!fs.existsSync(mainJsPath)) {
    console.error("  ✗  app/main.js not found after build. Aborting.");
    process.exit(1);
  }
  const mainJsB64 = fs.readFileSync(mainJsPath).toString("base64");
  const sizeKb = (mainJsB64.length / 1024).toFixed(0);
  console.log(`  ✓  Encoded ${sizeKb} KB of base64`);

  // ── Step 3: Inject into template and write patcher-dist.js ───────────────
  console.log("\n[3/4] Generating self-contained patcher script...");
  const templatePath = path.join(ROOT, "patcher", "template.js");
  if (!fs.existsSync(templatePath)) {
    console.error("  ✗  patcher/template.js not found. Aborting.");
    process.exit(1);
  }
  const template = fs.readFileSync(templatePath, "utf8");
  const patcherSrc = template.replace("%%PATCHED_MAIN_JS_B64%%", mainJsB64);
  const distPath = path.join(ROOT, "patcher-dist.js");
  fs.writeFileSync(distPath, patcherSrc, "utf8");
  console.log(`  ✓  Written to patcher-dist.js`);

  // ── Step 4: Compile to .exe with pkg ─────────────────────────────────────
  console.log("\n[4/4] Compiling to wingspan-patcher.exe...");
  console.log("  (This may take 30-60 seconds on first run while pkg downloads Node)\n");
  run(
    `npx --yes pkg@5.8.1 ${distPath} --targets node16-win-x64 --output wingspan-patcher.exe --compress GZip`,
    "pkg  →  wingspan-patcher.exe"
  );

  // ── Cleanup ───────────────────────────────────────────────────────────────
  fs.unlinkSync(distPath);

  const exePath = path.join(ROOT, "wingspan-patcher.exe");
  const exeSize = (fs.statSync(exePath).size / 1024 / 1024).toFixed(1);

  console.log(`
╔══════════════════════════════════════════╗
║   ✅  wingspan-patcher.exe is ready!     ║
╚══════════════════════════════════════════╝

  File : wingspan-patcher.exe  (${exeSize} MB)
  
  Give this file to students. They double-click it
  before the exam — it patches Wingspan automatically
  and shows a confirmation dialog when done.

  The original main.js is backed up as main.js.original
  on each student machine, so it is safe to restore.
`);
}

main().catch((err) => {
  console.error("\n  ✗  Build failed:", err.message);
  process.exit(1);
});
