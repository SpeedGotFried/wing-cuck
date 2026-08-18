}
import { BrowserWindow, ipcMain, Menu, net, session } from 'electron'
import path from 'node:path'
import { DEV_MODE, DOMAIN, loadLocalHostPlayer, setDomain, SOURCE } from '@common/utils/constants'
import { deleteFolder, resetApp } from '@common/utils/helper'
import { preparePath } from '@common/utils/helper'
import url from 'url'
import {
  getUserDetailsDB,
  insertuserDetails,
  setUserDetails,
  userDetails,
} from '@wingspan/utils/userDetails'
import { getUserPreferredDomain } from '@common/utils/domain'
import { insertAccessPaths } from '@wingspan/utils/accessPaths'
import { NsApp } from '@common/models/common.model'
import { closeDatabase } from '@wingspan/utils/db'

export let win: BrowserWindow
let splash: BrowserWindow

export let isQuitting = false
export const setQuit = (val: boolean) => {
  isQuitting = val
}

export const createWindow = async () => {
  win = new BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      session: session.defaultSession,
    },
  })
  createLoadingScreen()
  checkNetworkAndShowWindow()
  // win.setMenu(null)
  if (DEV_MODE) {
    win.webContents.openDevTools()
  }
  addNavBtns(win)
  deleteFolder(preparePath('/downloads/decryptedcontents'))

  win.on('ready-to-show', () => {
    if (!splash.isDestroyed()) {
      splash.webContents.executeJavaScript(
        `window.postMessage(${JSON.stringify({ type: 'main-application-loaded' })}, '*')`,
      )
    } else {
      win.show()
    }
  })

  let res: any = await getUserDetailsDB()
  setUserDetails(res)
}
function createLoadingScreen() {
  splash = new BrowserWindow({
    width: 600,
    height: 400,
    transparent: true,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      session: session.defaultSession,
    },
  })
  ipcMain.on('SPLASH_FINISHED', () => {
    console.log('APP: Window: Ready')
    if (!splash.isDestroyed()) {
      splash.destroy()
    }
    win.show()
  })
  if (DEV_MODE) {
    splash.webContents.openDevTools()
  }
  splash.loadFile(path.join(__dirname, 'assets/loadingScreen/splash.html'))
}

export const addNavBtns = (win: any) => {
  const isMac = process.platform === 'darwin'
  const toolbarMenuTemp = [
    {
      label: 'Back',
      click: () => {
        if (win.webContents.canGoBack()) {
          win.webContents.goBack()
        }
      },
    },
    {
      label: 'Forward',
      click: () => {
        if (win.webContents.canGoForward()) {
          win.webContents.goForward()
        }
      },
    },
    {
      label: 'Refresh',
      click: () => {
        win.webContents.reload()
      },
    },
    {
      label: 'Change Environment',
      click: async () => {
        loadLoginCodeScreen()
      },
    },
    {
      label: 'More',
      submenu: [
        {
          label: 'Reset Application',
          click: async () => {
            resetApp(closeDatabase, win)
          },
        },
      ],
    },
  ]

  const macOSToolbarMenuTemp: any = [
    {
      label: win.label,
      submenu: [
        {
          role: 'quit',
        },
      ],
    },
    {
      label: 'Navigation',
      submenu: [
        {
          label: 'Back',
          accelerator: 'CmdOrCtrl+Left',
          click: () => {
            if (win.webContents.canGoBack()) {
              win.webContents.goBack()
            }
          },
        },
        {
          label: 'Forward',
          accelerator: 'CmdOrCtrl+Right',
          click: () => {
            if (win.webContents.canGoForward()) {
              win.webContents.goForward()
            }
          },
        },
      ],
    },

    {
      role: 'editMenu',
    },
    {
      label: 'View',
      submenu: [
        {
          role: 'reload',
        },
        {
          role: 'zoomIn',
        },
        {
          role: 'zoomOut',
        },
        {
          role: 'togglefullscreen',
        },
      ],
    },
    {
      role: 'windowMenu',
    },
    {
      label: 'Environment',
      submenu: [
        {
          label: 'Change',
          accelerator: 'CmdOrCtrl+Shift+c',
          click: async () => {
            loadLoginCodeScreen()
          },
        },
      ],
    },
    {
      label: 'More',
      submenu: [
        {
          label: 'Reset Application',
          click: async () => {
            resetApp(closeDatabase, win)
          },
        },
      ],
    },
  ]
  if (DEV_MODE) {
    toolbarMenuTemp.push({
      label: 'Test Login',
      click: () => {
        win.loadURL(DOMAIN + '/new-login')
      },
    })
    macOSToolbarMenuTemp[1].submenu?.push({
      label: 'Test Login',
      accelerator: 'CmdOrCtrl+Shift+l',
      click: () => {
        win.loadURL(DOMAIN + '/new-login')
      },
    })
  }
  const toolbarMenu = Menu.buildFromTemplate(
    isMac ? (macOSToolbarMenuTemp as any) : toolbarMenuTemp,
  )
  Menu.setApplicationMenu(toolbarMenu)
}

function loadLoginCodeScreen() {
  const filePath = path.join(__dirname, 'assets/chooseDomainScreen/choose-domain.html')
  win.loadURL(url.format({ pathname: filePath, protocol: 'file:', slashes: true }))
}

export const init = async () => {
  await getUserPreferredDomain().then(domain => {
    if (domain) {
      setDomain(domain)
      loadWindowsOnOnline()
    } else {
      loadLoginCodeScreen()
    }
  })
}

function loadWindowsOnOnline() {
  win.loadURL(DOMAIN)
}

export const checkNetworkAndShowWindow = () => {
  if (SOURCE !== NsApp.Source.WINGSPAN) {
    return true
  }
  if (net.isOnline()) {
    init()
    deleteFolder(preparePath('/downloads/decryptedcontents'))
  } else {
    loadOfflinePlayer()
  }
}

export const loadOfflinePlayer = async () => {
  if (userDetails) {
    await insertuserDetails(userDetails)
    await insertAccessPaths()
  }
  if (loadLocalHostPlayer) {
    win.loadURL('http://localhost:3019/')
  } else {
    const filePath = path.join(__dirname, 'assets/app_player_and_toc_offline/index-offline.html')
    win.loadURL(url.format({ pathname: filePath, protocol: 'file:', slashes: true }))
  }
  let res: any = await getUserDetailsDB()
  setUserDetails(res)
