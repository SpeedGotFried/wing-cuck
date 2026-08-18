}
import { app, dialog, session } from 'electron'
import { DEV_MODE } from './constants'
import fs from 'fs'

const path = require('node:path')
export function preparePath(filePath: string) {
  return path.join(
    DEV_MODE ? path.join(__dirname, '..', 'temp_files') : app.getPath('userData'),
    filePath,
  )
}

export function deleteFolder(filePath: string) {
  try {
    fs.rmdirSync(filePath, { recursive: true })
  } catch (_err) {}
}

export async function resetApp(closeDbFunc: () => Promise<boolean>, win: Electron.BrowserWindow) {
  const res = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Reset Application',
    message: 'Reset Application',
    detail:
      'This will delete all application data and restart the app. Are you sure you want to proceed?',
    noLink: true,
  })
  if (res.response === 0) {
    try {
      // 1. Close DB
      try {
        await closeDbFunc()
      } catch (err) {
        console.warn('Failed to close database:', err)
      }
      // 2. Delete downloads and DB
      await deleteDownloadsAndDB()
      // 3. Clear Electron data
      await clearElectronData()
      // 4. Relaunch app
      setTimeout(() => {
        app.relaunch()
        app.exit(0)
      }, 100)
    } catch (err) {
      console.error('Reset failed:', err)
      dialog.showErrorBox('Reset Failed', String(err))
    }
  }
}

async function deleteDownloadsAndDB() {
  const userDataPath = preparePath('')
  const dbPath = path.join(userDataPath, 'wingspan.db')
  const downloadsPath = path.join(userDataPath, 'downloads')

  // 1. Delete DB file
  if (fs.existsSync(dbPath)) {
    try {
      fs.unlinkSync(dbPath)
    } catch (err) {
      console.warn('Failed to remove database file:', err)
    }
  }

  // 2. Delete downloads folder
  if (fs.existsSync(downloadsPath)) {
    try {
      fs.rmSync(downloadsPath, { recursive: true, force: true })
    } catch (err) {
      console.warn('Failed to remove downloads folder:', err)
    }
  }
}

async function clearElectronData() {
  try {
    await session.defaultSession
      .clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'shadercache'],
      })
      .catch(() => {})
    await session.defaultSession.clearCache().catch(() => {})
  } catch (err) {
    console.warn('Failed to clear Electron data:', err)
  }
