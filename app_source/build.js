const esbuild = require('esbuild')
const { resolve } = require('path')

esbuild
  .build({
    entryPoints: [
      'src/main.ts',
      'src/preload.ts',
      'src/assets/chooseDomainScreen/choose-domain.ts',
    ],
    bundle: true,
    platform: 'node',
    minify: true,
    sourcemap: true,
    outdir: 'app',
    target: 'node18',
    alias: {
      '@common': resolve(__dirname, 'src/modules/common'),
      '@wingspan': resolve(__dirname, 'src/modules/wingspan'),
      '@iap-proctor': resolve(__dirname, 'src/modules/iap-proctor'),
    },
    external: ['electron', 'better-sqlite3', 'node-vm-detect'],
  })
  })