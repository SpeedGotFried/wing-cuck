>
const path = require('path')

module.exports = {
  packagerConfig: {
    asar: {
      unpack: '**/site-config.json',
    },
    icon: './icons/icon.ico',
    download: {
      unsafelyDisableChecksums: true,
    },
  },
  rebuildConfig: {},
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {
        loadingGif: './app/assets/loadingScreen/wingspan.gif',
        setupIcon: './icons/icon.ico',
      },
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin'],
    },
    {
      name: '@electron-forge/maker-deb',
      config: {},
    },
    {
      name: '@electron-forge/maker-rpm',
      config: {},
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-auto-unpack-natives',
      config: {},
    },
  ],
