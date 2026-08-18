}
import { NsContent } from '@common/models/common.model'
import { userDetails } from './userDetails'
import { session } from 'electron/main'
import { DOMAIN } from '@common/utils/constants'
import { updateContentData } from './content'
import { preparePath } from '@common/utils/helper'

export function downloadadditionalResourceConfig(
  content: NsContent.IContent,
  parent?: NsContent.IContent,
) {
  console.log(`API: additionalResourceConfig Initiated`)
  return new Promise(async (resolve, reject) => {
    let { downloadPath, url } = getAdditionalResourcConfigPath(
      content.additionalResourceConfig || '',
    )
    content.additionalResourceConfig = downloadPath
    await updateContentData(
      content.identifier,
      userDetails.wid,
      {
        contentData: JSON.stringify(content),
      },
      parent ? parent.identifier : 'NONE',
    )
    const downloadListener = (
      _event: any,
      item: Electron.DownloadItem,
      _webContents: Electron.WebContents,
    ) => {
      item.setSavePath(downloadPath)
      item.on('updated', (event, state) => {
        if (state === 'interrupted') {
          console.log(`API: additionalResourceConfig Failed`)
          session.defaultSession.removeListener('will-download', downloadListener)
          resolve(true)
        }
      })
      item.once('done', (event, state) => {
        console.log(`API: additionalResourceConfig Success`)
        session.defaultSession.removeListener('will-download', downloadListener)
        resolve(true)
      })
    }
    session.defaultSession.on('will-download', downloadListener)
    session.defaultSession.downloadURL(url)
  })
}

function getAdditionalResourcConfigPath(url: string) {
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
  const filePath = decodeURIComponent(url.split('content-store')[1])
  const downloadPath = preparePath(
    '/downloads/additionalResourceConfig/' + userDetails.wid + filePath,
  )
  return { url, downloadPath }
