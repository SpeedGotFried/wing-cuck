}
import { ClientRequestConstructorOptions, net } from 'electron'
import { NsContent } from '@common/models/common.model'
import { DOMAIN } from '@common/utils/constants'
import { token, userDetails } from './userDetails'
import { db } from './db'
import fs from 'fs'
import { unzipFile } from './helper'
import { preparePath } from '@common/utils/helper'
import path from 'path'

const FLAG_IMAGE_BASE_URL = `${DOMAIN}/web/assets/images/common/flags/`
const FLAG_SRC_REGEX = /\/web\/assets\/images\/common\/flags\/([^"'?]+)(?:\?[^"']*)?$/i

const interactionTable = `
CREATE TABLE IF NOT EXISTS interaction (
  lexID TEXT,
  userID TEXT,
  isChildOf TEXT,
  interactionData TEXT,
   PRIMARY KEY (lexID, userID,isChildOf)
);
`
interface interactionRow {
  lexID: string
  userID: string
  interactionData: string
}
try {
  db.prepare(interactionTable).run()
  console.log('TABLE: interaction: Created')
} catch (err) {
  console.log(`TABLE: interaction: Creation Failed ${err}`)
}
export function downloadInteraction(content: NsContent.IContent, parent?: NsContent.IContent) {
  console.log(`API: interaction Initated`)
  downloadInteractionFiles(content, parent)
  return new Promise(async (resolve, reject) => {
    console.log('API: Interaction: Initiated')
    const idList = content.interactionList || []
    const request = net.request({
      method: 'POST',
      url: `${DOMAIN}/iwa-api-gw/wn-apis/${userDetails.root_org}/iap-core-video-interactions-api/v1/interactions-wn?rootOrg=${userDetails.root_org}`,
      headers: {
        'Content-Type': 'application/json',
        rootOrg: userDetails.root_org,
        'x-iap-rootorg': userDetails.root_org,
        'x-iap-userid': userDetails.wid,
        org: userDetails.org,
        authorization: `Bearer ${token}`,
        wid: userDetails.wid,
      },
    } as ClientRequestConstructorOptions)
    request.write(JSON.stringify({ idList }))
    request.on('response', response => {
      let responseData = ''
      response.on('data', chunk => {
        responseData += chunk
      })
      response.on('end', async () => {
        if (responseData && response.statusCode >= 200 && response.statusCode < 300) {
          console.log(`API: Interaction Success has data ${content.identifier}`)
          // console.log('Downloaded interaction data' + responseData)
          await downloadFlagImagesForInteraction(content, responseData, parent)
          saveInteractionData(content, responseData, parent)
          resolve(true)
        } else {
          console.log(`API: Interaction Success No data ${content.identifier}`)
          resolve(true)
        }
      })
    })
    request.on('finish', () => {
      console.log(`API: Interaction Success ${content.identifier}`)
      resolve(true)
    })
    request.on('abort', async () => {
      console.log(`API: Interaction Failed Aborted ${content.identifier}`)
      resolve(true)
    })
    request.on('error', async err => {
      console.log(`API: Interaction Failed ${content.identifier} ${err}`)
      resolve(true)
    })
    request.end()
  })
}
export function downloadInteractionFiles(content: NsContent.IContent, parent?: NsContent.IContent) {
  console.log(`API: interaction files Initated`)
  return new Promise(async (resolve, reject) => {
    console.log('API: Interaction files: Initiated')
    const idList = content.interactionList || []
    // Create a unique folder for interactions per user/content
    let { downloadPath } = getInteractionPath(content.identifier, parent?.identifier)
    // const interactionsFolder = preparePath(
    //   `/downloads/interactions/${userDetails.wid}/${content.identifier}`,
    // )
    if (!fs.existsSync(downloadPath)) {
      fs.mkdirSync(downloadPath, { recursive: true })
    }
    const zipPath = path.join(downloadPath, 'interaction.zip')
    const request = net.request({
      method: 'POST',
      url: `${DOMAIN}/iwa-api-gw/wn-apis/${userDetails.root_org}/iap-core-video-interactions-api/v1/download-interactions?rootOrg=${userDetails.root_org}`,
      headers: {
        'Content-Type': 'application/json',
        rootOrg: userDetails.root_org,
        'x-iap-rootorg': userDetails.root_org,
        'x-iap-userid': userDetails.wid,
        org: userDetails.org,
        authorization: `Bearer ${token}`,
        wid: userDetails.wid,
      },
    } as ClientRequestConstructorOptions)
    request.write(JSON.stringify({ idList }))
    request.on('response', response => {
      const fileStream = fs.createWriteStream(zipPath)
      let responseData = ''
      response.on('data', chunk => {
        fileStream.write(chunk)
      })
      response.on('end', () => {
        fileStream.end()
        fileStream.on('finish', async () => {
          if (response.statusCode >= 200 && response.statusCode < 300) {
            await unzipFile(downloadPath, zipPath)
            console.log(`API: Interaction files Success has data ${content.identifier}`)
            // saveInteractionData(content, responseData, parent)
            resolve(true)
          } else {
            console.log(`API: Interaction files Success No data ${content.identifier}`)
            resolve(true)
          }
        })
      })
    })
    request.on('finish', () => {
      console.log(`API: Interaction files Success ${content.identifier}`)
      resolve(true)
    })
    request.on('abort', async () => {
      console.log(`API: Interaction files Failed Aborted ${content.identifier}`)
      resolve(true)
    })
    request.on('error', async err => {
      console.log(`API: Interaction files Failed ${content.identifier} ${err}`)
      resolve(true)
    })
    request.end()
  })
}

async function downloadFlagImagesForInteraction(
  content: NsContent.IContent,
  interactionData: string,
  parent?: NsContent.IContent,
) {
  const { downloadPath } = getInteractionPath(content.identifier, parent?.identifier)
  const flagFileNames = extractFlagFileNames(interactionData)

  if (!flagFileNames.length) {
    return
  }

  await Promise.all(flagFileNames.map(fileName => downloadFlagImage(downloadPath, fileName)))
}

function extractFlagFileNames(interactionData: string): string[] {
  const matches = interactionData.match(/\/web\/assets\/images\/common\/flags\/[^"'\s?]+/gi) || []
  const fileNames = matches
    .map(src => getFlagFileNameFromSrc(src))
    .filter((value): value is string => Boolean(value))
  return [...new Set(fileNames)]
}

function getFlagFileNameFromSrc(src: string): string | null {
  const normalizedSrc = src.split('#')[0]
  const matched = normalizedSrc.match(FLAG_SRC_REGEX)
  if (!matched || !matched[1]) {
    return null
  }

  const fileName = path.basename(matched[1])
  return fileName || null
}

function downloadFlagImage(downloadPath: string, flagFileName: string) {
  return new Promise(resolve => {
    const flagDir = path.join(downloadPath, 'images', 'common', 'flags')
    if (!fs.existsSync(flagDir)) {
      fs.mkdirSync(flagDir, { recursive: true })
    }

    const safeFileName = path.basename(flagFileName)
    const flagPath = path.join(flagDir, safeFileName)
    const request = net.request({
      method: 'GET',
      url: `${FLAG_IMAGE_BASE_URL}${safeFileName}`,
    } as ClientRequestConstructorOptions)

    request.on('response', response => {
      if (response.statusCode && (response.statusCode < 200 || response.statusCode >= 300)) {
        console.log(`API: Interaction flag download failed status ${response.statusCode}`)
        resolve(true)
        return
      }

      const fileStream = fs.createWriteStream(flagPath)
      response.on('data', chunk => {
        fileStream.write(chunk)
      })
      response.on('end', () => {
        fileStream.end()
        fileStream.on('finish', () => {
          console.log(`API: Interaction flag downloaded ${flagPath}`)
          resolve(true)
        })
      })
      response.on('error', err => {
        console.log(`API: Interaction flag response error ${err}`)
        resolve(true)
      })
    })

    request.on('error', err => {
      console.log(`API: Interaction flag request error ${err}`)
      resolve(true)
    })

    request.end()
  })
}

function getInteractionPath(contentIdentifier: string, context: string = '') {
  const downloadPath = preparePath(
    '/downloads/interactions/' +
      userDetails.wid +
      (context ? `/${context}` : '') +
      `/${contentIdentifier}`,
  )
  return { downloadPath }
}

function updateImgTags(htmlContent: string, downloadPath: string): string {
  // Replace img src attributes to point to local downloaded files
  return htmlContent.replace(
    /<img([^>]*)\ssrc=["']([^"']+)["']([^>]*)>/gi,
    (match, attrs, src, remaining) => {
      const flagFileName = getFlagFileNameFromSrc(src)
      if (flagFileName) {
        const flagPath = path
          .join(downloadPath, 'images', 'common', 'flags', flagFileName)
          .replace(/\\/g, '/')
        return `<img${attrs} src="file:///${flagPath}"${remaining}>`
      }
      // Extract filename from URL
      const filename = src.split('/').pop() || src
      // Create local file path
      const localPath = path.join(downloadPath + '/images', filename).replace(/\\/g, '/')
      return `<img${attrs} src="file:///${localPath}"${remaining}>`
    },
  )
}

function saveInteractionData(
  content: NsContent.IContent,
  interactionData: string,
  parent?: NsContent.IContent,
) {
  return new Promise((resolve, reject) => {
    const insertQuery = `
  INSERT OR REPLACE INTO interaction (lexID,userID,isChildOf, interactionData)
  VALUES (?,?,?,?)
`
    try {
      // Get the local download path for this content
      const { downloadPath } = getInteractionPath(content.identifier, parent?.identifier)

      // Parse the response data (array of JSON objects)
      let parsedData = JSON.parse(interactionData)

      // Update img tags in each object's data field
      if (Array.isArray(parsedData)) {
        parsedData = parsedData.map(item => {
          if (item.data && typeof item.data === 'string') {
            item.data = updateImgTags(item.data, downloadPath)
          }
          return item
        })
      }

      // Convert back to string for storage
      const updatedInteractionData = JSON.stringify(parsedData)

      db.prepare(insertQuery).run(
        content.identifier,
        userDetails.wid,
        parent ? parent!.identifier : 'NONE',
        updatedInteractionData,
      )
      console.log(
        `TABLE: interaction: INSERT: Success lexid ${content.identifier} and wid ${userDetails.wid}`,
      )
      resolve(true)
    } catch (err) {
      console.log(
        `TABLE: interaction: INSERT: Failed lexid ${content.identifier} and wid ${userDetails.wid} ${err}`,
      )
      resolve(true)
    }
  })
}

export async function getInteractionData(lexid: string, wid: string): Promise<any> {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const selectQuery = 'SELECT * FROM interaction WHERE lexID = ? AND userID = ?'

    try {
      const row: interactionRow = db.prepare(selectQuery).get(lexid, wid) as interactionRow
      if (row) {
        console.log(`TABLE: interaction: SELECT: Success lexid ${lexid} and wid ${wid}`)
        resolve(JSON.parse(row.interactionData || '{}'))
      } else {
        console.log(
          `TABLE: interaction: SELECT: Success No record for lexid ${lexid} and wid ${wid}`,
        )
        resolve(null)
      }
    } catch (err) {
      console.log(`TABLE: interaction: SELECT: Faileod lexid ${err}`)
      resolve(null)
    }
  })
