#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')

const ROOT = __dirname

console.log('=== Building universal app with universal native modules ===\n')

// Step 1: TypeScript build
console.log('[1/3] TypeScript build...')
execSync('npm run tsbuild', { cwd: ROOT, stdio: 'inherit' })

// Step 2: Build universal app
// Override env vars from .zshrc that force arm64 and build-from-source
// This allows @electron/rebuild to cross-compile x64 native modules properly
console.log('\n[2/3] Building universal app...')
const buildEnv = { ...process.env }
// Remove vars that force arm64 - let electron-builder set arch per build
delete buildEnv.npm_config_arch
delete buildEnv.npm_config_target_arch
// Remove build-from-source so prebuild-install can try downloading first
delete buildEnv.npm_config_build_from_source

execSync('npx electron-builder --config.asarUnpack=\'["**/*.node"]\' --universal --publish never', {
  cwd: ROOT,
  stdio: 'inherit',
  env: buildEnv,
})

// Step 3: Verify architectures
console.log('\n[3/3] Verification...')
const UNPACKED_REL = 'Contents/Resources/app.asar.unpacked'
const universalBase = path.join(ROOT, 'dist/mas-universal/Infosys Wingspan.app', UNPACKED_REL)

function findNodeFiles(dir) {
  const results = []
  if (!fs.existsSync(dir)) return results
  const walk = d => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.node')) results.push(full)
    }
  }
  walk(dir)
  return results
}

const nodeFiles = findNodeFiles(universalBase)
for (const f of nodeFiles) {
  const rel = path.relative(universalBase, f)
  const arch = execSync(`file -b "${f}"`).toString().trim()
  console.log(`  ${rel}: ${arch}`)
}

const mainBin = path.join(
  ROOT,
  'dist/mas-universal/Infosys Wingspan.app/Contents/MacOS/Infosys Wingspan',
)
if (fs.existsSync(mainBin)) {
  const arch = execSync(`file -b "${mainBin}"`).toString().trim()
  console.log(`  Main binary: ${arch}`)
}

console.log('\nDone!')