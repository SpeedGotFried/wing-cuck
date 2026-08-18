};
import {
  insertuserDetails,
  setToken,
  setUserDetails,
  token,
  userDetails,
} from '@wingspan/utils/userDetails'
import { checkNetworkAndShowWindow, init, isQuitting, loadOfflinePlayer, win } from '@common/root'
import { getAccessPaths, insertAccessPaths } from '@wingspan/utils/accessPaths'
import { decrypt, deleteFiles, encrypt } from '@wingspan/utils/cryption'
import { getDirectoryAndFileName } from '@wingspan/utils/helper'
import { addUserPrefData, getUserPrefData } from '@wingspan/utils/user-preference'
import { setLocalStorage } from '@wingspan/utils/renderer/localstorage'
import { ClientRequestConstructorOptions, ipcMain, net, session } from 'electron'
import {
  addContentData,
  deleteContentData,
  deleteIsChildOfContentData,
  getAllContents,
  getContentMetaDB,
  getContentRow,
  getCountOfContentTypes,
  getFailedChildren,
  computeChildrenDownloadStatus,
  isChildDownloadInProgress,
  isDownloadInProgress,
  nextInQueue,
  nextInQueueChild,
  recentlyDownloadedAndNotCompleted,
  updateChildren,
  updateContentData,
} from '@wingspan/utils/content'
import {
  DownloadStatus,
  DownloadStatusToBeShared,
  NsContent,
  NsPlayList,
} from '@common/models/common.model'
import { addTelemetryData, syncTelemetryData } from '@wingspan/utils/telemetry'
import {
  addContinueLearningData,
  syncContinueLearningData,
} from '@wingspan/utils/continue-learning'
import { addProgressData, syncProgressData } from '@wingspan/utils/progress'
import { addQuizData, syncQuizData } from '@wingspan/utils/quiz'
import { downloadInteraction, getInteractionData } from '@wingspan/utils/interactions'
import { DOMAIN } from '@common/utils/constants'

import url from 'url'
import fs from 'fs'
import path from 'path'
import axios from 'axios'
import { Download } from '@common/models/download.model'
import { downloadadditionalResourceConfig } from '@wingspan/utils/additionalResourceConfig'
import { deleteFolder, preparePath } from '@common/utils/helper'

interface DownloadTracker {
  totalBytes: number
  receivedBytes: number
  speed: number
  abortController: AbortController
  cancelled: boolean
  paused: boolean
  getTotalBytes(): number
  getReceivedBytes(): number
  getCurrentBytesPerSecond(): number
  cancel(): void
  pause(): void
  resume(): void
  canResume(): boolean
}

const downloadingItems: { [key: string]: DownloadTracker } = {}
// Holds the native Electron DownloadItem references when using the will-download fallback
const sessionDownloadItems: { [key: string]: Electron.DownloadItem } = {}

// Retry tracking: identifier -> retry count
const retryCountMap: { [key: string]: number } = {}
const MAX_RETRIES = 3
const RETRY_BASE_DELAY_MS = 3000

// Cooldown between sequential child downloads to prevent session exhaustion
const DOWNLOAD_COOLDOWN_MS = 1000

// Counter for session cleanup
let completedDownloadCount = 0
const SESSION_CLEANUP_INTERVAL = 10 // cleanup session cache every N downloads

// Axios timeout (30 seconds for the initial connection, no limit on download)
const AXIOS_CONNECT_TIMEOUT_MS = 30000

// Track whether we fell back to will-download (sticky for the session)
let useSessionFallback = false

// Guard against concurrent checkQueuedItemsAndDownload execution
let isCheckingQueue = false

// Helper function to safely convert axios header values to string
function headerToString(value: any): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return '' // Booleans shouldn't appear in headers, return empty for safety
  if (Array.isArray(value)) return value[0] ? String(value[0]) : ''
  // For AxiosHeaders or other objects
  return String(value || '')
}
// Collection-level retry tracking: parentIdentifier -> retry attempt count
const collectionRetryCountMap: { [key: string]: number } = {}
const MAX_COLLECTION_RETRIES = 2

// Throttle state for status/list updates to avoid excessive IPC + DB queries
let statusScheduled = false
let statusResolvers: (() => void)[] = []
let listScheduled = false
let listResolvers: (() => void)[] = []
const STATUS_THROTTLE_MS = 300
const LIST_THROTTLE_MS = 500

// Track window visibility — skip IPC sends when window is hidden/unfocused
let windowIsVisible = true

// Progress DB write interval (in-memory progress is still updated every 500ms for UI)
const PROGRESS_DB_WRITE_INTERVAL_MS = 3000

export function wingspanInitialize() {
  win.on('close', async event => {
    console.log('APP: Window: Closed')

    if (userDetails) {
      await insertuserDetails(userDetails)
      await insertAccessPaths()
    }
    deleteFolder(preparePath('/downloads/decryptedcontents'))

    if (process.platform === 'darwin') {
      if (!isQuitting) {
        event.preventDefault()
        if (win.isFullScreen()) {
          win.setVisibleOnAllWorkspaces(false, { visibleOnFullScreen: true })
          win.once('leave-full-screen', () => {
            win.hide()
          })
          win.setFullScreen(false)
        } else {
          win.hide()
        }
      }
    }
  })

  win.on('focus', () => {
    if (!windowIsVisible) {
      windowIsVisible = true
      // Send fresh status on refocus so the UI is immediately up-to-date
      _sendDownloadStatusImmediate()
      sendDownloadListData()
    }
  })
  win.on('blur', () => {
    windowIsVisible = false
  })
  win.on('show', () => {
    windowIsVisible = true
    _sendDownloadStatusImmediate()
    sendDownloadListData()
  })
  win.on('hide', () => {
    windowIsVisible = false
  })

  win.webContents.on('did-fail-load', (_event, error) => {
    console.log('APP: Window: Failed' + error)
    loadOfflinePlayer()
  })
  win.webContents.on('did-finish-load', async () => {
    const fromOfflinePlayer =
      win.webContents.getURL().includes('/index-offline.html') ||
      win.webContents.getURL().includes('/localhost:3019')
    if (fromOfflinePlayer) {
      console.log('APP: Offline Player Loaded')
      win.webContents.send('loadOfflineDownload')

      const theme = await getUserPrefData()
      sendPostMessage({ requestId: 'OFFLINE_PLAYER_THEME', ...theme })
      win.webContents.executeJavaScript(setLocalStorage())
    }
  })
  ipcMain.on('CHECK-NETWORK', async (event, data) => {
    console.log(`APP: ${net.isOnline() ? 'ONLINE' : 'OFFLINE'}`)
    checkNetworkAndShowWindow()
  })

  ipcMain.on('LOAD-OFFLINE-PLAYER', async (event, goToOfflinePlayer) => {
    console.log(`APP: Window Offline Player Initiated`)
    if (goToOfflinePlayer) {
      loadOfflinePlayer()
    } else {
      if (net.isOnline()) {
        init()
      }
    }
  })

  ipcMain.on('PAUSE_DOWNLOAD', async (event, identifier) => {
    console.log('APP: ACTION: Pause', identifier)
    const downloadInProgress = await isDownloadInProgress()
    await updateContentData(identifier, userDetails.wid, {
      status: DownloadStatus.PAUSED,
    })

    const content = await getContentMetaDB(identifier, userDetails.wid)

    if (content?.children?.length) {
      await updateChildren(
        identifier,
        userDetails.wid,
        { status: DownloadStatus.PAUSED },
        { status: DownloadStatus.COMPLETED },
      )
    }
    if (content) {
      checkHierarchyTo('PAUSE', content)
    }
    sendDownloadListData()
    sendDownloadStatus()
    checkQueuedItemsAndDownload()
  })
  ipcMain.on('RESUME_DOWNLOAD', async (event, identifier: string) => {
    const content = await getContentMetaDB(identifier, userDetails.wid)

    // Reset retry counts so resumed children get fresh attempts
    delete retryCountMap[identifier]
    delete collectionRetryCountMap[identifier]
    if (content?.children?.length) {
      for (const child of content.children) {
        delete retryCountMap[child.identifier]
      }
    }

    // Check if there's a live paused download (will-download case)
    const activeId = content ? findActiveDownloadInHierarchy(content) : null

    if (activeId) {
      // Resume the paused will-download directly
      console.log(`APP: ACTION: Resume (will-download) [${activeId}]`)
      await updateContentData(identifier, userDetails.wid, {
        status: DownloadStatus.IN_PROGRESS,
      })
      if (content?.children?.length) {
        await updateChildren(
          identifier,
          userDetails.wid,
          { status: DownloadStatus.IN_QUEUE },
          { status: DownloadStatus.COMPLETED },
        )
        // Set the actively downloading child back to IN_PROGRESS
        await updateContentData(
          activeId,
          userDetails.wid,
          { status: DownloadStatus.IN_PROGRESS },
          identifier,
        )
      }
      checkHierarchyTo('RESUME', content!)
    } else {
      // No active download — re-queue for fresh download (e.g. axios with Range headers)
      await updateContentData(identifier, userDetails.wid, {
        status: DownloadStatus.IN_QUEUE,
      })
      if (content?.children?.length) {
        await updateChildren(
          identifier,
          userDetails.wid,
          { status: DownloadStatus.IN_QUEUE },
          { status: DownloadStatus.COMPLETED },
        )
      }
    }
    sendDownloadListData()
    sendDownloadStatus()
    checkQueuedItemsAndDownload()
  })
  ipcMain.on('CANCEL_DOWNLOAD', async (event, identifier) => {
    await updateContentData(identifier, userDetails.wid, {
      status: DownloadStatus.CANCELLED,
      progress: 0,
    })
    const content = await getContentMetaDB(identifier, userDetails.wid)
    if (content) {
      checkHierarchyTo('CANCEL', content)
      delete retryCountMap[identifier]
      delete collectionRetryCountMap[identifier]
      await deleteIsChildOfContentData(identifier, userDetails.wid)
      await deleteAllFiles(content)
    }
    sendDownloadListData()
    sendDownloadStatus()
    checkQueuedItemsAndDownload()
  })

  ipcMain.on('DELETE_DOWNLOAD', async (event, identifier) => {
    const content = await getContentMetaDB(identifier, userDetails.wid)
    await deleteContentData(identifier, userDetails.wid)
    delete collectionRetryCountMap[identifier]
    if (content) {
      await deleteAllFiles(content)
    }
    sendDownloadListData()
    sendDownloadStatus()
  })
  ipcMain.on(
    'START_DOWNLOAD',
    async (
      event,
      data: {
        lexId?: string
        playlistId?: string
        downloadUrl?: string
        size?: number
        override?: boolean
      },
    ) => {
      console.log('APP: ACTION: DOWNLOAD: Starting ', data.lexId || data.playlistId)

      if (data.override) {
        const content = await getContentMetaDB(data.lexId || data.playlistId || '', userDetails.wid)
        if (content) {
          await deleteAllFiles(content)
        }
        await initOfDownloadProcess(data)
      } else if (data.lexId || data.playlistId) {
        const contentRow = await getContentRow(data.lexId || data.playlistId || '', userDetails.wid)
        if (contentRow && contentRow.isMainContent) {
          let additionalData = {}
          if (data.downloadUrl) {
            additionalData = {
              downloadUrl: data.downloadUrl,
              size: data.size,
            }
          }

          if (data.playlistId) {
            additionalData = {
              ...additionalData,
              playlistId: data.playlistId,
            }
          }
          sendPostMessage({
            requestId: 'ALREADY_IN_DOWNLOADS',
            data: contentRow,
            additionalData,
          })
        } else {
          await initOfDownloadProcess(data)
        }
      }
    },
  )

  ipcMain.on('TOKEN', (event, { token }) => {
    console.log(`APP: ACTION: TOKEN ${token ? 'Received' : 'Not Received'}`)
    setToken(token)

    if (token) {
      syncTelemetryData()
      syncContinueLearningData()
      syncProgressData()
      syncQuizData()
      sendDownloadStatus()

      checkQueuedItemsAndDownload()
    }
  })
  ipcMain.on('POST_MESSAGE', (event, data) => {
    sendPostMessage(data)
  })
  ipcMain.on('DOWNLOAD_STATUS', (event, data) => {
    sendDownloadStatus()
  })
  ipcMain.on('GET_INTERACTION_DATA', async (event, data) => {
    const interactionData: any = await getInteractionData(data.identifier, userDetails.wid)

    sendPostMessage({
      requestId: 'INTERACTION_DATA',
      data: interactionData,
    })
  })
  ipcMain.on('LOCATION_DETAILS', (event, data) => {
    if (data.location === 'download-list') {
      deleteFolder(preparePath('/downloads/decryptedcontents'))
    }
  })
  ipcMain.on('USER_DETAILS', async (event, data) => {
    setUserDetails(data)
    if (data) {
      await insertuserDetails(data)
      await insertAccessPaths()
    }
  })
  ipcMain.on(
    'UPDATE_THEME',
    async (
      event,
      theme: { themeClass: string; darkMode: boolean; colorVariables: { [key: string]: any } },
    ) => {
      const currentTheme = await getUserPrefData()
      const fromOfflinePlayer =
        win.webContents.getURL().includes('/index-offline.html') ||
        win.webContents.getURL().includes('/localhost:3019')
      if (
        !fromOfflinePlayer &&
        theme &&
        (currentTheme?.themeClass !== theme?.themeClass ||
          currentTheme?.darkMode !== theme?.darkMode) &&
        userDetails?.wid
      ) {
        await addUserPrefData(JSON.stringify(theme))
      }
    },
  )
  ipcMain.on('SEND_OFFLINE_USER_DETAILS', async () => {
    const hasDownloads = await getAllContents(userDetails.wid)
    sendPostMessage({
      requestId: 'OFFLINE_USER_DETAILS',
      data: JSON.stringify({ userDetails: userDetails, hasDownloads: hasDownloads.length }),
    })
  })
  ipcMain.on('SEND_DOWNLOAD_LIST_DATA', (event, data) => {
    sendDownloadListData()
  })
  ipcMain.on(
    'SEND_DATA_TO_VIEWER',
    async function (
      event,
      data: {
        upcomingRoute: {
          resourceId: string
          collectionId: string
          location: string
        }
        currentRoute: {
          resourceId: string
          collectionId: string
          location: string
        }
      },
    ) {
      const upcomingCollection = await getContentMetaDB(
        data.upcomingRoute.collectionId,
        userDetails.wid,
      )
      let upcomingResource = await getContentMetaDB(
        data.upcomingRoute.resourceId,
        userDetails.wid,
        data.upcomingRoute.collectionId,
      )
      if (upcomingCollection && data.upcomingRoute.resourceId) {
        upcomingResource = getResourceFromCollection(
          upcomingCollection,
          data.upcomingRoute.resourceId,
        )
      }

      const { directory, filename } = getDirectoryAndFileName(
        upcomingResource?.downloadUrl || '',
        userDetails.wid,
        upcomingCollection?.downloadedVersion ? upcomingCollection?.identifier || '' : '',
      )
      const filePath = preparePath(directory + '/' + filename)
      const newPath = filePath.replace(/\.[^/.]+$/, '.lex')
      if (upcomingResource && upcomingResource?.downloadUrl) {
        upcomingResource.artifactUrl = await decrypt(upcomingResource, newPath)
      }

      let currentResource = await getContentMetaDB(
        data.currentRoute.resourceId,
        userDetails.wid,
        data.currentRoute.collectionId,
      )

      const currentResourceFile = getDirectoryAndFileName(
        currentResource?.downloadUrl || '',
        userDetails.wid,
        upcomingCollection?.downloadedVersion ? upcomingCollection?.identifier || '' : '',
      )
      const currentResourceFilename = currentResourceFile.filename
      const currentResourceFilefilePath = preparePath(directory + '/' + currentResourceFilename)
      if (
        currentResource?.identifier != upcomingResource?.identifier &&
        currentResource?.downloadUrl
      ) {
        deleteFiles(currentResourceFilefilePath)
      }
      const additionalData: any = {}
      if (
        upcomingResource?.mimeType === NsContent.EMimeTypes.MP4 ||
        upcomingResource?.mimeType === NsContent.EMimeTypes.M3U8
      ) {
        additionalData['interaction'] = await getInteractionData(
          upcomingResource.identifier,
          userDetails.wid,
        )
        additionalData['accessPaths'] = await getAccessPaths()
      }

      if (upcomingCollection?.appIcon) {
        upcomingCollection.appIcon = url.pathToFileURL(upcomingCollection?.appIcon).href
      }
      if (upcomingResource?.appIcon) {
        upcomingResource.appIcon = url.pathToFileURL(upcomingResource?.appIcon).href
      }
      if (upcomingResource?.additionalResourceConfig) {
        upcomingResource.additionalResourceConfig = url.pathToFileURL(
          upcomingResource?.additionalResourceConfig,
        ).href
      }
      sendPostMessage({
        requestId: 'NAVIGATE',
        resource: JSON.stringify(upcomingResource),
        collection: JSON.stringify(upcomingCollection),
        additionalData: JSON.stringify(additionalData),
        location: 'viewer',
      })
    },
  )

  ipcMain.on('TELEMETRY_V8', (event, data) => {
    addTelemetryData(userDetails.wid, data)
  })
  ipcMain.on('CONTINUE_LEARNING', (event, data) => {
    addContinueLearningData(userDetails.wid, data)
  })
  ipcMain.on('QUIZ_SUBMIT', (event, data) => {
    addQuizData(userDetails.wid, data)
  })
  ipcMain.on('REAL_TIME_PROGRESS_V8', (event, data) => {
    addProgressData(data['ID'], userDetails.wid, JSON.stringify(data['DATA']))
  })
}
async function initOfDownloadProcess(data: {
  lexId?: string
  playlistId?: string
  downloadUrl?: string
  size?: number
}) {
  if (data.lexId) {
    await addContentData(data.lexId, userDetails.wid, '', 1, 'NONE', 0, 'IN_QUEUE')
    const content = await getContentMeta(data.lexId)

    if (content) {
      await updateContentData(data.lexId, userDetails.wid, {
        contentData: JSON.stringify(content),
        contentType: content.contentType,
      })

      await sendDownloadListData()
      await initiateDownload(content)
    } else {
      await updateContentData(data.lexId, userDetails.wid, { status: DownloadStatus.FAILED })
      await sendDownloadStatus()
    }

    if (data.downloadUrl) {
      const contentRow = await getContentRow(data.lexId, userDetails.wid)
      const contentData = JSON.parse(contentRow?.contentData || '{}')

      contentData.downloadUrl = data.downloadUrl
      if (data.size) {
        contentData.size = data.size
      }
      await updateContentData(data.lexId, userDetails.wid, {
        contentData: JSON.stringify(contentData),
      })
    }
  } else if (data.playlistId) {
    await addContentData(data.playlistId, userDetails.wid, '', 1, 'NONE', 0, 'IN_QUEUE')
    const content = await getPlaylistMeta({ playlistId: data.playlistId, wid: userDetails.wid })
    if (content) {
      await updateContentData(data.playlistId, userDetails.wid, {
        contentData: JSON.stringify(content),
        contentType: content.contentType,
      })
      await sendDownloadListData()
      await initiateDownload(content)
    } else {
      await updateContentData(data.playlistId, userDetails.wid, { status: DownloadStatus.FAILED })
      await sendDownloadStatus()
    }
  }
  await checkQueuedItemsAndDownload()
}
function sendPostMessage(data: any) {
  win.webContents.executeJavaScript(`window.postMessage(${JSON.stringify(data)}, '*')`)
}
function getContentMeta(identifier: string): Promise<NsContent.IContent | null> {
  return new Promise((resolve, reject) => {
    console.log('API: ContentData Initiated')
    const request = net.request({
      method: 'GET',
      url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/hierarchy-service/hierarchy/${identifier}?dt=UI_LITE&sourceFields=appIconLarge,interactionList,additionalResourceConfig`,
      headers: {
        'Content-Type': 'application/json',
        rootOrg: userDetails.root_org,
        org: userDetails.org,
        authorization: `Bearer ${token}`,
        wid: userDetails.wid,
      },
    } as ClientRequestConstructorOptions)
    request.on('response', response => {
      let responseData = ''
      response.on('data', chunk => {
        responseData += chunk
      })
      response.on('end', async () => {
        if (responseData && response.statusCode >= 200 && response.statusCode < 300) {
          try {
            const parsedContentData = JSON.parse(responseData)
            // to know content is downloaded at which version
            parsedContentData.downloadedVersion = 'v2.6.2'
            console.log('API: ContentData Success')
            resolve(parsedContentData)
          } catch (e) {
            console.log('API: ContentData JSON parse error:', e)
            resolve(null)
          }
        } else {
          console.log('API: ContentData Failed')
          resolve(null)
        }
      })
    })
    request.on('finish', () => {
      console.log('API: ContentData Finished')
    })
    request.on('abort', async () => {
      resolve(null)
    })
    request.on('error', async error => {
      resolve(null)
    })
    request.end()
  })
}

function search(identifiers: string[]): Promise<NsContent.IContent[] | null> {
  const body = {
    uuid: userDetails.wid,
    pageSize: identifiers.length,
    query: '',
    filters: [
      {
        andFilters: [
          {
            identifier: identifiers,
          },
          {
            status: ['Live', 'MarkedForDeletion'],
          },
        ],
      },
    ],
    sourceFields: [
      'appIcon',
      'addedOn',
      'artifactUrl',
      'downloadUrl',
      'additionalResourceConfig',
      'interactionList',
      'appIconLarge',
      'category',
      'categoryType',
      'children',
      'complexityLevel',
      'contentType',
      'description',
      'duration',
      'hasAccess',
      'hasTranslations',
      'identifier',
      'isInIntranet',
      'isTranslationOf',
      'lastUpdatedOn',
      'locale',
      'mimeType',
      'name',
      'resourceCategory',
      'resourceType',
      'status',
      'scheduledEvents',
      'scheduledEventsCount',
      'aiAugmentedMeta',
      'isExternal',
      'multilingualMeta',
    ],
    rootOrg: userDetails.root_org,
  }
  return new Promise((resolve, reject) => {
    console.log('API: ContentData Initiated')
    const request = net.request({
      method: 'POST',
      url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/content-search/v6/search/auth`,
      headers: {
        'Content-Type': 'application/json',
        rootOrg: userDetails.root_org,
        org: userDetails.org,
        authorization: `Bearer ${token}`,
        wid: userDetails.wid,
      },
    } as ClientRequestConstructorOptions)

    request.write(JSON.stringify(body))
    request.on('response', response => {
      let responseData = ''
      response.on('data', chunk => {
        responseData += chunk
      })
      response.on('end', async () => {
        if (responseData && response.statusCode >= 200 && response.statusCode < 300) {
          try {
            const parsedContentData = JSON.parse(responseData)
            console.log('API: ContentData Success')
            resolve(parsedContentData?.result || [])
          } catch (e) {
            console.log('API: Search JSON parse error:', e)
            resolve(null)
          }
        } else {
          console.log('API: ContentData Failed')
          resolve(null)
        }
      })
    })
    request.on('finish', () => {
      console.log('API: ContentData Finished')
    })
    request.on('abort', async () => {
      resolve(null)
    })
    request.on('error', async error => {
      resolve(null)
    })
    request.end()
  })
}
function getPlaylistMeta(data: {
  wid: string
  playlistId: string
}): Promise<NsPlayList.Playlist | null> {
  return new Promise((resolve, reject) => {
    console.log('API: PlaylistData Initiated')
    data.wid = userDetails.wid
    const request = net.request({
      method: 'GET',
      url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/playlist/v2/playlists/${data.playlistId}?sourceFields=undefined&user_id=${data.wid}`,
      headers: {
        'Content-Type': 'application/json',
        rootOrg: userDetails.root_org,
        org: userDetails.org,
        authorization: `Bearer ${token}`,
        wid: data.wid,
      },
    } as ClientRequestConstructorOptions)
    request.on('response', response => {
      let responseData = ''
      response.on('data', chunk => {
        responseData += chunk
      })
      response.on('end', async () => {
        if (responseData && response.statusCode >= 200 && response.statusCode < 300) {
          try {
            const parsedContentData: NsPlayList.Playlist = JSON.parse(responseData)
            parsedContentData.playlist_id = data.playlistId
            parsedContentData.contentType = NsContent.EContentTypes.PLAYLIST
            parsedContentData.identifier = data.playlistId
            parsedContentData.name = parsedContentData.playlistTitle
            // to know content is downloaded at which version
            parsedContentData.downloadedVersion = 'v2.6.2'
            console.log('API: PlaylistData Success')

            await fetchPlaylistChildren(parsedContentData)
            resolve(parsedContentData)
          } catch (e) {
            console.log('API: PlaylistData JSON parse error:', e)
            resolve(null)
          }
        } else {
          console.log('API: PlaylistData Failed')
          resolve(null)
        }
      })
    })
    request.on('finish', () => {
      console.log('API: PlaylistData Finished')
    })
    request.on('abort', async () => {
      resolve(null)
    })
    request.on('error', async error => {
      resolve(null)
    })
    request.end()
  })
}

async function fetchPlaylistChildren(data: NsPlayList.Playlist) {
  const contentHash: { [identifier: string]: NsContent.IContent } = {}
  const resources = []
  for (let i = 0; i < data.resource_ids.length; i++) {
    const content: NsContent.IContent = data.resource_ids[i]
    if (content.status === 'Live') {
      if (content.contentType === NsContent.EContentTypes.RESOURCE) {
        resources.push(content.identifier)
      } else {
        const contentData = await getContentMeta(content.identifier)
        if (contentData) {
          contentHash[content.identifier] = contentData
        }
      }
    }
  }

  const resourceContentData = (await search(resources)) || []

  resourceContentData.forEach(content => {
    contentHash[content.identifier] = content
  })

  const children: NsContent.IContent[] = []

  data.resource_ids?.forEach((content: NsContent.IContent) => {
    if (content.status === 'Live' && contentHash[content.identifier]) {
      children.push(contentHash[content.identifier])
    }
  })

  data.children = children
}
async function downloadItem(data: Download.Item, parent?: NsContent.IContent) {
  if (
    (data.content.mimeType === NsContent.EMimeTypes.MP4 ||
      data.content.mimeType === NsContent.EMimeTypes.M3U8) &&
    data?.content?.interactionList?.length
  ) {
    await downloadInteraction(data.content, parent)

    if (data.content.additionalResourceConfig) {
      await downloadadditionalResourceConfig(data.content, parent)
    }
  }
  console.log(`API: downloadUrl Initiated [${data.content.identifier}]`)
  const downloadPath = preparePath(data.filePath)
  const downloadUrl = DOMAIN + data.url
  const parentIdentifier = parent ? parent.identifier : 'NONE'

  // Get session cookies
  const cookies = await session.defaultSession.cookies.get({ url: DOMAIN })
  const cookieString = cookies.map(c => `${c.name}=${c.value}`).join('; ')

  // If we already know SSL fails, skip axios entirely
  if (useSessionFallback) {
    console.log('API: Using will-download (sticky SSL fallback)')
    try {
      await downloadViaSession(data, parent, downloadPath, downloadUrl, parentIdentifier)
    } catch (e: any) {
      console.log(`API: will-download session error [${data.content.identifier}]:`, e)
    }
    return
  }

  try {
    await downloadViaAxios(data, parent, downloadPath, downloadUrl, parentIdentifier, cookieString)
  } catch (error: any) {
    const shouldFallbackToSession =
      // SSL / TLS errors
      error?.code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
      error?.message?.includes('unable to get local issuer certificate') ||
      error?.message?.includes('self signed certificate') ||
      error?.code === 'CERT_HAS_EXPIRED' ||
      error?.code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
      error?.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
      // Connection / network errors
      error?.code === 'ECONNRESET' ||
      error?.code === 'ECONNREFUSED' ||
      error?.code === 'ECONNABORTED' ||
      error?.code === 'EPIPE' ||
      error?.code === 'ETIMEDOUT' ||
      error?.code === 'EAI_AGAIN' ||
      error?.message?.includes('socket hang up') ||
      error?.message?.includes('network socket disconnected') ||
      // Redirect errors
      error?.message?.includes('maximum redirects exceeded') ||
      error?.code === 'ERR_FR_TOO_MANY_REDIRECTS' ||
      error?.message?.includes('maxRedirects') ||
      // Axios-specific network errors
      error?.code === 'ERR_NETWORK' ||
      error?.code === 'ERR_BAD_RESPONSE'

    if (shouldFallbackToSession) {
      console.log(
        'API: Axios error, falling back to will-download (sticky):',
        error?.code,
        error?.message,
      )
      useSessionFallback = true // Don't try axios again for this session
      delete downloadingItems[data.content.identifier]
      try {
        await downloadViaSession(data, parent, downloadPath, downloadUrl, parentIdentifier)
      } catch (e: any) {
        console.log(`API: will-download session error [${data.content.identifier}]:`, e)
      }
    } else {
      console.log(`API: Axios downloadUrl Failed [${data.content.identifier}]:`, error)
      delete downloadingItems[data.content.identifier]
      await handleDownloadFailure(data, parentIdentifier)
    }
  }
}

async function handleDownloadFailure(data: Download.Item, parentIdentifier: string) {
  const id = data.content.identifier
  const retryCount = retryCountMap[id] || 0

  if (retryCount < MAX_RETRIES) {
    retryCountMap[id] = retryCount + 1
    const delay = RETRY_BASE_DELAY_MS * Math.pow(2, retryCount)
    console.log(`API: Retry ${retryCount + 1}/${MAX_RETRIES} for [${id}] in ${delay}ms`)

    // Set status back to IN_QUEUE so it gets picked up again
    await updateContentData(
      id,
      userDetails.wid,
      { status: DownloadStatus.IN_QUEUE },
      parentIdentifier,
    )
    await sendDownloadStatus()
    setTimeout(() => {
      checkQueuedItemsAndDownload()
    }, delay)
  } else {
    console.log(`API: Max retries reached for [${id}], marking FAILED`)
    delete retryCountMap[id]
    const currentContent = await getContentRow(id, userDetails.wid, parentIdentifier)
    if (
      currentContent?.status === DownloadStatus.IN_PROGRESS ||
      currentContent?.status === DownloadStatus.IN_QUEUE
    ) {
      await updateContentData(
        id,
        userDetails.wid,
        { progress: 0, status: DownloadStatus.FAILED },
        parentIdentifier,
      )
    }
    await sendDownloadStatus()
    await sendDownloadListData()
    checkQueuedItemsAndDownload()
  }
}

async function downloadViaAxios(
  data: Download.Item,
  parent: NsContent.IContent | undefined,
  downloadPath: string,
  downloadUrl: string,
  parentIdentifier: string,
  cookieString: string,
) {
  // Check if partial file exists for resume
  let startByte = 0
  try {
    const stats = fs.statSync(downloadPath)
    if (stats.size > 0) {
      startByte = stats.size
      console.log(`API: Resuming download from byte ${startByte}`)
    }
  } catch {
    // File doesn't exist, start from beginning
  }

  const abortController = new AbortController()

  const tracker: DownloadTracker = {
    totalBytes: 0,
    receivedBytes: startByte,
    speed: 0,
    abortController,
    cancelled: false,
    paused: false,
    getTotalBytes() {
      return this.totalBytes
    },
    getReceivedBytes() {
      return this.receivedBytes
    },
    getCurrentBytesPerSecond() {
      return this.speed
    },
    cancel() {
      this.cancelled = true
      this.abortController.abort()
    },
    pause() {
      this.paused = true
      this.abortController.abort()
    },
    resume() {
      /* no-op; handled by re-downloading */
    },
    canResume() {
      return false
    },
  }

  downloadingItems[data.content.identifier] = tracker

  let lastReceivedBytes = startByte
  let lastTime = Date.now()
  let lastProgressUpdate = 0

  const requestHeaders: Record<string, string> = {
    Cookie: cookieString,
    Authorization: `Bearer ${token}`,
    rootOrg: userDetails.root_org || '',
    org: userDetails.org || '',
    wid: String(userDetails.wid),
  }

  if (startByte > 0) {
    requestHeaders['Range'] = `bytes=${startByte}-`
  }

  try {
    const response = await axios.get(downloadUrl, {
      responseType: 'stream',
      signal: abortController.signal,
      headers: requestHeaders,
      timeout: AXIOS_CONNECT_TIMEOUT_MS,
    })

    const isResumed = response.status === 206
    let totalBytes: number

    if (isResumed) {
      const contentRange = headerToString(response.headers['content-range'] || '')
      const match = contentRange.match(/\/(\d+)/)
      totalBytes = match
        ? parseInt(match[1], 10)
        : startByte + parseInt(headerToString(response.headers['content-length'] || '0'), 10)
      console.log(`API: Server supports Range. Resuming from ${startByte}, total: ${totalBytes}`)
    } else {
      startByte = 0
      tracker.receivedBytes = 0
      totalBytes =
        parseInt(headerToString(response.headers['content-length'] || '0'), 10) ||
        data.content.size ||
        0
      console.log(`API: Server does not support Range. Starting from beginning.`)
    }
    tracker.totalBytes = totalBytes

    const dir = path.dirname(downloadPath)
    fs.mkdirSync(dir, { recursive: true })

    const writer = fs.createWriteStream(downloadPath, { flags: isResumed ? 'a' : 'w' })
    const stream = response.data as NodeJS.ReadableStream

    // Ensure writer is destroyed on abort/error to prevent file handle leaks
    const cleanup = () => {
      if (!writer.destroyed) writer.destroy()
    }
    abortController.signal.addEventListener('abort', cleanup, { once: true })

    stream.on('data', (chunk: Buffer) => {
      tracker.receivedBytes += chunk.length

      const now = Date.now()
      const timeDiff = (now - lastTime) / 1000
      if (timeDiff >= 1) {
        tracker.speed = (tracker.receivedBytes - lastReceivedBytes) / timeDiff
        lastReceivedBytes = tracker.receivedBytes
        lastTime = now
      }

      if (now - lastProgressUpdate >= PROGRESS_DB_WRITE_INTERVAL_MS) {
        lastProgressUpdate = now
        const progress = tracker.totalBytes
          ? (tracker.receivedBytes / tracker.totalBytes) * 100
          : data.content.size
            ? (tracker.receivedBytes / data.content.size) * 100
            : 0

        getContentRow(data.content.identifier, userDetails.wid, parentIdentifier).then(
          currentContent => {
            if (currentContent?.status === DownloadStatus.IN_PROGRESS && progress) {
              updateContentData(
                data.content.identifier,
                userDetails.wid,
                { progress },
                parentIdentifier,
              ).then(() => sendDownloadStatus())
            }
          },
        )
      } else if (now - lastProgressUpdate >= 500) {
        // Send in-memory progress to renderer without DB write
        sendDownloadStatus()
      }
    })

    await new Promise<void>((resolve, reject) => {
      stream.pipe(writer)
      writer.on('finish', resolve)
      writer.on('error', err => {
        cleanup()
        reject(err)
      })
      stream.on('error', err => {
        cleanup()
        reject(err)
      })
    })

    abortController.signal.removeEventListener('abort', cleanup)
    await onDownloadComplete(data, parent, parentIdentifier)
  } catch (error: any) {
    delete downloadingItems[data.content.identifier]

    if (error?.code === 'ERR_CANCELED' || error?.name === 'AbortError' || tracker.cancelled) {
      console.log(`API: downloadUrl Cancelled`)
      await sendDownloadStatus()
      await sendDownloadListData()
      checkQueuedItemsAndDownload()
    } else {
      // Re-throw so the caller (downloadItem) can detect SSL errors and fallback
      throw error
    }
  }
}

async function downloadViaSession(
  data: Download.Item,
  parent: NsContent.IContent | undefined,
  downloadPath: string,
  downloadUrl: string,
  parentIdentifier: string,
) {
  console.log(`API: downloadUrl via will-download Initiated [${data.content.identifier}]`)

  return new Promise<void>((resolveDownload, rejectDownload) => {
    const abortController = new AbortController()
    let lastReceivedBytes = 0
    let lastTime = Date.now()
    let lastProgressUpdate = 0

    const tracker: DownloadTracker = {
      totalBytes: 0,
      receivedBytes: 0,
      speed: 0,
      abortController,
      cancelled: false,
      paused: false,
      getTotalBytes() {
        return this.totalBytes
      },
      getReceivedBytes() {
        return this.receivedBytes
      },
      getCurrentBytesPerSecond() {
        return this.speed
      },
      cancel() {
        this.cancelled = true
        const item = sessionDownloadItems[data.content.identifier]
        if (item) item.cancel()
      },
      pause() {
        this.paused = true
        const item = sessionDownloadItems[data.content.identifier]
        if (item) item.pause()
      },
      resume() {
        this.paused = false
        const item = sessionDownloadItems[data.content.identifier]
        if (item) item.resume()
      },
      canResume() {
        const item = sessionDownloadItems[data.content.identifier]
        return item ? item.canResume() : false
      },
    }

    downloadingItems[data.content.identifier] = tracker

    const downloadListener = (
      _event: any,
      item: Electron.DownloadItem,
      _webContents: Electron.WebContents,
    ) => {
      sessionDownloadItems[data.content.identifier] = item
      item.setSavePath(downloadPath)

      tracker.totalBytes = item.getTotalBytes() || data.content.size || 0

      item.on('updated', async (_ev, state) => {
        if (state === 'interrupted') {
          // Distinguish user-initiated pause from a real network interruption
          if (tracker.paused || item.isPaused()) {
            console.log(`API: will-download paused (not a failure) [${data.content.identifier}]`)
            return
          }
          console.log(`API: will-download downloadUrl Interrupted [${data.content.identifier}]`)
          item.cancel()
          session.defaultSession.removeListener('will-download', downloadListener)
          delete downloadingItems[data.content.identifier]
          delete sessionDownloadItems[data.content.identifier]
          // Use retry mechanism instead of immediate failure
          await handleDownloadFailure(data, parentIdentifier)
          resolveDownload()
        } else if (state === 'progressing') {
          const receivedBytes = item.getReceivedBytes() || 0
          const totalBytes = item.getTotalBytes() || tracker.totalBytes
          tracker.receivedBytes = receivedBytes
          if (totalBytes > 0) tracker.totalBytes = totalBytes

          const now = Date.now()
          const timeDiff = (now - lastTime) / 1000
          if (timeDiff >= 1) {
            tracker.speed = (receivedBytes - lastReceivedBytes) / timeDiff
            lastReceivedBytes = receivedBytes
            lastTime = now
          }

          if (now - lastProgressUpdate >= PROGRESS_DB_WRITE_INTERVAL_MS) {
            lastProgressUpdate = now
            const progress = tracker.totalBytes
              ? (receivedBytes / tracker.totalBytes) * 100
              : data.content.size
                ? (receivedBytes / data.content.size) * 100
                : 0

            const currentContent = await getContentRow(
              data.content.identifier,
              userDetails.wid,
              parentIdentifier,
            )
            if (currentContent?.status === DownloadStatus.IN_PROGRESS && progress) {
              await updateContentData(
                data.content.identifier,
                userDetails.wid,
                { progress },
                parentIdentifier,
              )
            }
            await sendDownloadStatus()
          } else if (now - lastProgressUpdate >= 500) {
            // Send in-memory progress to renderer without DB write
            await sendDownloadStatus()
          }
        }
      })

      item.once('done', async (_ev, state) => {
        delete sessionDownloadItems[data.content.identifier]
        session.defaultSession.removeListener('will-download', downloadListener)

        if (state === 'completed') {
          await onDownloadComplete(data, parent, parentIdentifier)
          resolveDownload()
        } else if (state === 'cancelled') {
          console.log(`API: will-download downloadUrl Cancelled`)
          delete downloadingItems[data.content.identifier]
          const contentRow = await getContentRow(
            data.content.identifier,
            userDetails.wid,
            parentIdentifier,
          )
          if (
            contentRow?.status !== DownloadStatus.FAILED &&
            contentRow?.status === DownloadStatus.IN_PROGRESS &&
            !tracker.paused
          ) {
            await updateContentData(
              data.content.identifier,
              userDetails.wid,
              { progress: 0, status: DownloadStatus.CANCELLED },
              parentIdentifier,
            )
          }
          await sendDownloadStatus()
          await sendDownloadListData()
          checkQueuedItemsAndDownload()
          resolveDownload()
        } else {
          console.log(`API: will-download downloadUrl Failed [${data.content.identifier}]`, state)
          delete downloadingItems[data.content.identifier]
          await handleDownloadFailure(data, parentIdentifier)
          resolveDownload()
        }
      })
    }

    session.defaultSession.on('will-download', downloadListener)
    session.defaultSession.downloadURL(downloadUrl)
  })
}

async function onDownloadComplete(
  data: Download.Item,
  parent: NsContent.IContent | undefined,
  parentIdentifier: string,
) {
  delete downloadingItems[data.content.identifier]
  delete retryCountMap[data.content.identifier]
  console.log(`API: downloadUrl Success [${data.content.identifier}]`)

  // Track completed downloads for periodic session cleanup
  completedDownloadCount++
  if (completedDownloadCount % SESSION_CLEANUP_INTERVAL === 0) {
    console.log(`API: Session cleanup after ${completedDownloadCount} downloads`)
    try {
      await session.defaultSession.clearCache()
    } catch (e) {
      console.log('API: Session cache cleanup failed:', e)
    }
  }

  const currentContent = await getContentRow(
    data.content.identifier,
    userDetails.wid,
    parentIdentifier,
  )
  if (currentContent?.status === DownloadStatus.IN_PROGRESS) {
    await updateContentData(
      data.content.identifier,
      userDetails.wid,
      { progress: 100, status: DownloadStatus.ENCRYPTING },
      parentIdentifier,
    )
  }
  await sendDownloadStatus()

  const { directory, filename } = getDirectoryAndFileName(
    data.content.downloadUrl || '',
    userDetails.wid,
    parent?.identifier,
  )
  const filePath = preparePath(directory + '/' + filename)
  const completed = await encrypt(data.content, parent, filePath, userDetails.wid)
  if (completed) {
    const encContent = await getContentRow(
      data.content.identifier,
      userDetails.wid,
      parentIdentifier,
    )
    if (encContent?.status === DownloadStatus.ENCRYPTING) {
      await updateContentData(
        data.content.identifier,
        userDetails.wid,
        { progress: 100, status: DownloadStatus.COMPLETED },
        parentIdentifier,
      )
    }
    await sendDownloadListData()
  } else {
    const failContent = await getContentRow(
      data.content.identifier,
      userDetails.wid,
      parentIdentifier,
    )
    if (failContent?.status === DownloadStatus.ENCRYPTING) {
      await updateContentData(
        data.content.identifier,
        userDetails.wid,
        { progress: 0, status: DownloadStatus.FAILED },
        parentIdentifier,
      )
    }
  }

  await sendDownloadStatus()
  await sendDownloadListData()

  // Cooldown before starting the next download to prevent session exhaustion
  await new Promise(resolve => setTimeout(resolve, DOWNLOAD_COOLDOWN_MS))
  checkQueuedItemsAndDownload()
}
async function initiateDownload(contentData: NsContent.IContent | NsPlayList.Playlist) {
  if ((contentData as NsContent.IContent)?.children?.length) {
    contentData = contentData as NsContent.IContent
    const hasDownloadableChildren = [false]
    await prepareChildren(contentData, contentData, hasDownloadableChildren)
    if (!hasDownloadableChildren[0]) {
      await updateContentData(contentData.identifier, userDetails.wid, {
        status: DownloadStatus.FAILED,
      })
      sendDownloadStatus()
      sendDownloadListData()
    }
  } else if (contentData.resource_ids?.length) {
    contentData = contentData as NsPlayList.Playlist
  }
}

async function checkQueuedItemsAndDownload() {
  if (isCheckingQueue) return
  isCheckingQueue = true
  try {
    const downloadInProgress = await isDownloadInProgress()
    const inQueue = await nextInQueue()
    if (!downloadInProgress && inQueue) {
      const content = inQueue.contentData ? JSON.parse(inQueue.contentData) : null
      if (content.children?.length) {
        const inQueueChild = await nextInQueueChild(content)
        if (inQueueChild) {
          const childContent = JSON.parse(inQueueChild.contentData)
          await updateContentData(inQueue.lexID, userDetails.wid, {
            status: DownloadStatus.IN_PROGRESS,
          })
          await updateContentData(
            inQueueChild.lexID,
            userDetails.wid,
            { status: DownloadStatus.IN_PROGRESS },
            content.identifier,
          )
          await sendDownloadStatus()

          if (
            content.contentType === NsContent.EContentTypes.PLAYLIST &&
            !content?.appIcon?.includes(preparePath(''))
          ) {
            content.appIcon = content.resource_ids?.[0]?.appIcon
          }
          if (content?.appIcon && !content?.appIcon?.includes(preparePath(''))) {
            await downloadAppIcon(content)
          }

          const item = prepareDownloadItem(childContent, content.identifier)
          if (childContent) {
            await downloadAppIcon(childContent, content)
          }

          if (content.contentType === NsContent.EContentTypes.PLAYLIST) {
            content.resource_ids?.forEach((child: NsContent.IContent) => {
              if (child.identifier === childContent.identifier) {
                child.appIcon = childContent.appIcon
              }
            })

            await updateContentData(content.identifier, userDetails.wid, {
              contentData: JSON.stringify(content),
            })
          }
          downloadItem(item, content).catch(e =>
            console.log('API: downloadItem unhandled error:', e),
          )
        }
      } else {
        await updateContentData(inQueue.lexID, userDetails.wid, {
          status: DownloadStatus.IN_PROGRESS,
        })
        await sendDownloadStatus()
        const item = prepareDownloadItem(content)
        if (content) {
          await downloadAppIcon(content)
        }
        downloadItem(item).catch(e => console.log('API: downloadItem unhandled error:', e))
      }
    } else if (downloadInProgress) {
      const content = JSON.parse(downloadInProgress.contentData)
      if (content.children?.length) {
        const childDownlnProgress = await isChildDownloadInProgress(content.identifier)
        if (!childDownlnProgress) {
          const inQueueChild = await nextInQueueChild(content)
          if (inQueueChild) {
            const childContent = JSON.parse(inQueueChild.contentData)
            await updateContentData(downloadInProgress.lexID, userDetails.wid, {
              status: DownloadStatus.IN_PROGRESS,
            })
            await updateContentData(
              inQueueChild.lexID,
              userDetails.wid,
              { status: DownloadStatus.IN_PROGRESS },
              content.identifier,
            )
            await sendDownloadStatus()

            if (
              content.contentType === NsContent.EContentTypes.PLAYLIST &&
              !content?.appIcon?.includes(preparePath(''))
            ) {
              content.appIcon = content.resource_ids?.[0]?.appIcon
            }
            if (content?.appIcon && !content?.appIcon?.includes(preparePath(''))) {
              await downloadAppIcon(content)
            }

            const item = prepareDownloadItem(childContent, content.identifier)
            if (childContent) {
              await downloadAppIcon(childContent, content)
            }

            if (content.contentType === NsContent.EContentTypes.PLAYLIST) {
              content.resource_ids?.forEach((child: NsContent.IContent) => {
                if (child.identifier === childContent.identifier) {
                  child.appIcon = childContent.appIcon
                }
              })

              await updateContentData(content.identifier, userDetails.wid, {
                contentData: JSON.stringify(content),
              })
            }
            downloadItem(item, content).catch(e =>
              console.log('API: downloadItem unhandled error:', e),
            )
          } else {
            // No child in queue and none in progress — collection download finished
            // Check for failed children and retry them
            await retryFailedChildrenOfCollection(content.identifier)
          }
        }
      }
    }
  } finally {
    isCheckingQueue = false
  }
}

async function retryFailedChildrenOfCollection(parentIdentifier: string) {
  const retryAttempt = collectionRetryCountMap[parentIdentifier] || 0

  if (retryAttempt >= MAX_COLLECTION_RETRIES) {
    console.log(
      `API: Collection [${parentIdentifier}] max retries (${MAX_COLLECTION_RETRIES}) reached, not retrying failed children`,
    )
    delete collectionRetryCountMap[parentIdentifier]
    // Settle the parent so it doesn't block new downloads AND the user can still
    // open whichever children did download. COMPLETED when anything landed (failed
    // count rides along in childrenDownloadStatus), FAILED only when literally
    // nothing downloaded. PARTIALLY_COMPLETED would re-trigger this same retry path
    // via isDownloadInProgress and lock things up.
    // Also refresh childrenDownloadStatus — updateMainContent only writes counts
    // while parent is IN_PROGRESS, so a direct transition here would otherwise
    // leave a stale snapshot in the DB.
    const finalStatus = await computeChildrenDownloadStatus(parentIdentifier)
    const newStatus = finalStatus.downloaded > 0 ? DownloadStatus.COMPLETED : DownloadStatus.FAILED
    await updateContentData(parentIdentifier, userDetails.wid, {
      status: newStatus,
      progress: newStatus === DownloadStatus.COMPLETED ? 100 : 0,
      childrenDownloadStatus: JSON.stringify(finalStatus),
    })
    await sendDownloadStatus()
    await sendDownloadListData()
    return
  }

  const failedChildren = await getFailedChildren(parentIdentifier)

  if (failedChildren.length === 0) {
    // All children completed successfully, mark parent as completed.
    // See note above on refreshing childrenDownloadStatus.
    delete collectionRetryCountMap[parentIdentifier]
    const finalStatus = await computeChildrenDownloadStatus(parentIdentifier)
    await updateContentData(parentIdentifier, userDetails.wid, {
      status: DownloadStatus.COMPLETED,
      progress: 100,
      childrenDownloadStatus: JSON.stringify(finalStatus),
    })
    await sendDownloadStatus()
    await sendDownloadListData()
    return
  }

  collectionRetryCountMap[parentIdentifier] = retryAttempt + 1
  console.log(
    `API: Collection [${parentIdentifier}] retry attempt ${retryAttempt + 1}/${MAX_COLLECTION_RETRIES} — re-queuing ${failedChildren.length} failed children`,
  )

  // Re-queue children IMMEDIATELY so UI never shows a "completed" gap
  for (const child of failedChildren) {
    delete retryCountMap[child.lexID]
  }
  await updateChildren(
    parentIdentifier,
    userDetails.wid,
    { status: DownloadStatus.IN_QUEUE, progress: 0 },
    { status: DownloadStatus.COMPLETED },
  )

  // Ensure parent is IN_PROGRESS so the queue check picks up re-queued children
  await updateContentData(parentIdentifier, userDetails.wid, {
    status: DownloadStatus.IN_PROGRESS,
  })

  await sendDownloadStatus()
  await sendDownloadListData()

  // Clear session AFTER status update so the UI already reflects the retry state
  if (useSessionFallback) {
    try {
      await session.defaultSession.clearCache()
      await session.defaultSession.clearStorageData({ storages: ['cachestorage'] })
      console.log('API: Session cleared before retrying failed children')
    } catch (e) {
      console.log('API: Session cleanup before retry failed:', e)
    }
    // Let session stabilize
    await new Promise(resolve => setTimeout(resolve, 2000))
  }

  // Trigger queue processing — defer so the outer checkQueuedItemsAndDownload
  // can release isCheckingQueue before this re-entry runs
  setTimeout(() => checkQueuedItemsAndDownload(), 0)
}

async function downloadAppIcon(
  content: NsContent.IContent,
  parent?: NsContent.IContent,
): Promise<boolean> {
  console.log(`API: appIcon Initiated [${content.identifier}]`)
  let { downloadPath, url: iconUrl } = getAppIconPath(content.appIcon, parent?.identifier)
  content.appIcon = downloadPath

  await updateContentData(
    content.identifier,
    userDetails.wid,
    { contentData: JSON.stringify(content) },
    parent ? parent.identifier : 'NONE',
  )
  await sendDownloadListData()

  // Ensure directory exists
  const dir = path.dirname(downloadPath)
  fs.mkdirSync(dir, { recursive: true })

  // Use axios if not in fallback mode
  if (!useSessionFallback) {
    try {
      const cookies = await session.defaultSession.cookies.get({ url: DOMAIN })
      const cookieString = cookies.map(c => `${c.name}=${c.value}`).join('; ')
      const response = await axios.get(iconUrl, {
        responseType: 'stream',
        timeout: AXIOS_CONNECT_TIMEOUT_MS,
        headers: {
          Cookie: cookieString,
          Authorization: `Bearer ${token}`,
        },
      })
      const writer = fs.createWriteStream(downloadPath)
      await new Promise<void>((resolve, reject) => {
        ;(response.data as NodeJS.ReadableStream).pipe(writer)
        writer.on('finish', resolve)
        writer.on('error', reject)
      })
      console.log(`API: appIcon Success (axios) [${content.identifier}]`)
      return true
    } catch (err: any) {
      const isSSL =
        err?.message?.includes('unable to get local issuer certificate') ||
        err?.message?.includes('self signed certificate')
      if (isSSL) {
        useSessionFallback = true
        console.log('API: appIcon SSL error, using will-download fallback')
      } else {
        console.log(`API: appIcon axios failed [${content.identifier}]:`, err)
        return true // non-critical, continue
      }
    }
  }

  // Fallback: use will-download for app icon
  return new Promise<boolean>(resolve => {
    const downloadListener = (
      _event: any,
      item: Electron.DownloadItem,
      _webContents: Electron.WebContents,
    ) => {
      item.setSavePath(downloadPath)
      item.on('updated', (_ev, state) => {
        if (state === 'interrupted') {
          console.log(`API: appIcon Failed [${content.identifier}]`, state)
          session.defaultSession.removeListener('will-download', downloadListener)
          resolve(true)
        }
      })
      item.once('done', (_ev, state) => {
        console.log(
          `API: appIcon ${state === 'completed' ? 'Success' : 'Failed'} [${content.identifier}]`,
          state,
        )
        session.defaultSession.removeListener('will-download', downloadListener)
        resolve(true)
      })
    }
    session.defaultSession.on('will-download', downloadListener)
    session.defaultSession.downloadURL(iconUrl)
  })
}

function getAppIconPath(url: string, context: string = '') {
  if (
    url &&
    !(
      url.startsWith('/') ||
      url.startsWith('http://') ||
      url.startsWith('https://') ||
      url.startsWith('www.')
    )
  ) {
    url = `${DOMAIN}/${url}`
  }
  const filePath = decodeURIComponent(url?.split('content-store')?.[1])
  const downloadPath = preparePath(
    '/downloads/appicons/' + userDetails.wid + (context ? `/${context}` : '') + filePath,
  )
  return { url, downloadPath }
}
function prepareDownloadItem(contentData: NsContent.IContent, context: string = ''): Download.Item {
  let url = '/apis/proxies/v8/contentv3' + contentData?.downloadUrl?.split('contentv3')[1]
  url = url.replace(/\/\//g, '/')
  if (url?.includes('wingspan-content-service')) {
    url =
      '/apis/proxies/v8/content-service/v1/contentv3' +
      contentData?.downloadUrl?.split('contentv3')[1]
  }
  if (url.includes('?type=')) {
    url = url.replace('?type=', '?ns=true&type=')
  }
  let encodedPath = url.split('contentv3/download')[1]
  let decodedPath = decodeURIComponent(encodedPath)
  let actualPath = decodedPath.split('?')[0].split('/')
  let filename = actualPath.pop()
  const finalPath = actualPath.join('/')

  return {
    url,
    filePath:
      '/downloads/contents/' +
      userDetails.wid +
      (context ? `/${context}` : '') +
      finalPath +
      '/' +
      filename,
    content: contentData,
  }
}
async function prepareChildren(
  contentData: NsContent.IContent,
  topContent: NsContent.IContent,
  hasDownloadableChildren: boolean[],
) {
  if (contentData.children?.length) {
    for (const child of contentData.children) {
      await prepareChildren(child, topContent, hasDownloadableChildren)
    }
  } else if (contentData.downloadUrl) {
    hasDownloadableChildren[0] = true
    await addContentData(
      contentData.identifier,
      userDetails.wid,
      JSON.stringify(contentData),
      0,
      topContent.identifier,
      0,
      'IN_QUEUE',
    )
  }
}

async function _sendDownloadStatusImmediate() {
  // Skip if window is not visible — avoids queueing IPC messages that freeze the renderer on refocus
  if (!windowIsVisible) {
    return
  }
  const count = await getCountOfContentTypes()
  const recentlyDownloaded = await recentlyDownloadedAndNotCompleted()
  const downloadStatusToBeShared: DownloadStatusToBeShared = {}
  for (let i = 0; i < recentlyDownloaded.length; i++) {
    const row = recentlyDownloaded[i]
    const content = JSON.parse(row.contentData || '{}')
    const childrenDownloadStatus = row.childrenDownloadStatus
      ? JSON.parse(row.childrenDownloadStatus || '{}')
      : null
    let downloadSpeed = ''
    let expectedDownloadTime = 0
    let progress = row.progress
    let item = downloadingItems[content.identifier]
    if (childrenDownloadStatus) {
      if (row.status === DownloadStatus.IN_PROGRESS) {
        progress = 0
      }
      const downloadInProgress = await isChildDownloadInProgress(content.identifier)
      const child = JSON.parse(downloadInProgress?.contentData || '{}')
      if (child.identifier && downloadInProgress) {
        item = downloadingItems[child.identifier]
        progress = downloadInProgress?.progress
      }
    }

    if (item) {
      const totalBytes = item.getTotalBytes()
      const receivedBytes = item.getReceivedBytes()
      const remainingBytes = totalBytes - receivedBytes

      // Use live in-memory progress from tracker instead of stale DB value
      if (totalBytes > 0) {
        progress = (receivedBytes / totalBytes) * 100
      }

      const speed = item.getCurrentBytesPerSecond()
      if (speed > 0) {
        downloadSpeed =
          calculateDownloadSpeed(speed) +
          ` - ${formatBytes(receivedBytes)} of ${formatBytes(totalBytes)}`
        expectedDownloadTime = remainingBytes / speed
      } else {
        downloadSpeed = `0.00 KB/s - ${formatBytes(receivedBytes)} of ${formatBytes(totalBytes)}`
        expectedDownloadTime = 0
      }
    }
    downloadStatusToBeShared[row.lexID] = {
      content,
      progress,
      status: row.status,
      isChildOf: row.isChildOf,
      downloadSpeed,
      expectedDownloadTime,
      childrenDownloadStatus,
    }
  }
  sendPostMessage({
    requestId: 'DA_DOWNLOAD_STATUS',
    data: downloadStatusToBeShared,
    count,
  })
}

async function sendDownloadStatus(): Promise<void> {
  return new Promise<void>(resolve => {
    statusResolvers.push(resolve)
    if (statusScheduled) return
    statusScheduled = true
    setTimeout(async () => {
      try {
        await _sendDownloadStatusImmediate()
      } catch (e) {
        console.log('API: sendDownloadStatus error:', e)
      }
      const resolvers = statusResolvers
      statusResolvers = []
      statusScheduled = false
      resolvers.forEach(r => r())
    }, STATUS_THROTTLE_MS)
  })
}

function formatBytes(bytes: number, decimals: number = 2) {
  if (!+bytes) return '0 Bytes'

  const k = 1024
  const dm = decimals < 0 ? 0 : decimals
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']

  const i = Math.floor(Math.log(bytes) / Math.log(k))

  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`
}

function calculateDownloadSpeed(speed: number, level: number = 1) {
  const newSpeed = speed / 1024
  if (newSpeed > 1024 && level < 2) {
    return calculateDownloadSpeed(newSpeed, level + 1)
  } else {
    return newSpeed.toFixed(2) + (level === 2 ? ' MB/s' : ' KB/s')
  }
}
async function sendDownloadListData(): Promise<void> {
  return new Promise<void>(resolve => {
    listResolvers.push(resolve)
    if (listScheduled) return
    listScheduled = true
    setTimeout(async () => {
      try {
        // Skip if window is not visible — avoids queueing IPC messages that freeze the renderer on refocus
        if (!windowIsVisible) {
          const resolvers = listResolvers
          listResolvers = []
          listScheduled = false
          resolvers.forEach(r => r())
          return
        }
        const contents = await getAllContents(userDetails.wid)
        const expectedFormat = JSON.stringify(contents)
        sendPostMessage({
          requestId: 'DOWNLOAD_LIST_DATA',
          data: expectedFormat,
        })
      } catch (e) {
        console.log('API: sendDownloadListData error:', e)
      }
      const resolvers = listResolvers
      listResolvers = []
      listScheduled = false
      resolvers.forEach(r => r())
    }, LIST_THROTTLE_MS)
  })
}

function getResourceFromCollection(
  content: NsContent.IContent,
  resourceId: string,
): NsContent.IContent | null {
  for (let i = 0; i < content?.children?.length; i++) {
    const child = content?.children?.[i]
    if (child?.identifier === resourceId) {
      return child
    } else if (child?.children?.length) {
      const data = getResourceFromCollection(child, resourceId)
      if (data) {
        return data
      } else if (i === content.children.length - 1) {
        return null
      }
    }
  }
  return null
}

async function deleteAllFiles(content: NsContent.IContent, isChildOf: string = '') {
  if (content.appIcon) {
    const downloadPath = content.appIcon

    const folderToDelete = downloadPath.split(content.identifier)[0] + content.identifier
    deleteFolder(folderToDelete)
  }
  if (content.downloadUrl) {
    const { directory } = getDirectoryAndFileName(content.downloadUrl, userDetails.wid, isChildOf)
    const folderToDelete = preparePath(
      directory.split(content.identifier)?.[0] + content.identifier,
    )
    deleteFolder(folderToDelete)
  }
  if (content.children?.length) {
    const { directory } = getDirectoryAndFileName('', userDetails.wid, content.identifier)
    const folderToDelete = preparePath(directory)
    const appIconsPath = preparePath(
      '/downloads/appicons/' + userDetails.wid + '/' + content.identifier,
    )
    deleteFolder(folderToDelete)
    deleteFolder(appIconsPath)
  }
}
function findActiveDownloadInHierarchy(content: NsContent.IContent): string | null {
  if (downloadingItems[content.identifier]) {
    return content.identifier
  }
  if (content.children?.length) {
    for (const child of content.children) {
      const found = findActiveDownloadInHierarchy(child)
      if (found) return found
    }
  }
  return null
}
function checkHierarchyTo(action: 'PAUSE' | 'RESUME' | 'CANCEL', content: NsContent.IContent) {
  if (downloadingItems[content.identifier]) {
    if (action === 'PAUSE') {
      downloadingItems[content.identifier].pause()
    } else if (action === 'RESUME') {
      downloadingItems[content.identifier].resume()
    } else if (action === 'CANCEL') {
      downloadingItems[content.identifier].cancel()
    }
  }
  content.children?.forEach(child => {
    checkHierarchyTo(action, child)
  })
