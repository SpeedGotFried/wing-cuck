}
import { DOMAIN } from '@common/utils/constants'
import fs from 'fs'

import path from 'path'
import JSZip from 'jszip'

export function getDirectoryAndFileName(
  url: string,
  wid: string,
  context = '',
  folder = 'contents',
) {
  let encodedPath = url?.split('contentv3/download')[1]
  let decodedPath = decodeURIComponent(encodedPath)
  let actualPath = decodedPath?.split('?')?.[0]?.split('/')
  let filename = actualPath?.pop()
  const finalPath = actualPath?.join('/')

  return {
    directory: `/downloads/${folder}/` + wid + (context ? `/${context}` : '') + finalPath,
    filename,
  }
}

export function processUrl(url?: string) {
  if (
    url &&
    url?.startsWith('https://') &&
    url?.includes('content-store') &&
    !url.startsWith(DOMAIN)
  ) {
    url = '/content-store' + url.split('content-store')[1]
  }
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
  return url
}

export async function unzipFile(
  currentFolder: string,
  unzipFolder: string,
  pathRequiredFileName?: string,
) {
  const zipFileData = fs.readFileSync(unzipFolder, 'binary')
  const zip = new JSZip()
  let requiredFilePath = ''
  await zip.loadAsync(zipFileData).then(function (zip) {
    zip.forEach(function (filename, entry) {
      const zippedFileName = path.join(currentFolder, filename)
      const zipFileFolder = path.dirname(zippedFileName)
      if (!fs.existsSync(zipFileFolder)) {
        fs.mkdirSync(zipFileFolder, { recursive: true })
      }
      const fileNameInZip = filename.split('/').pop()

      if (pathRequiredFileName === fileNameInZip) {
        requiredFilePath = zippedFileName
      }
      const extension = filename.split('.')?.[1]

      const stringExtensions = ['txt', 'json', 'html', 'htm']
      if (extension && stringExtensions.includes(extension)) {
        entry?.async('string').then(function (content) {
          // fileData = file
          try {
            fs.writeFileSync(zippedFileName, content, 'utf8')
          } catch (err) {}
        })
      } else {
        entry?.async('uint8array').then(function (content) {
          // fileData = file
          try {
            fs.writeFileSync(zippedFileName, content, 'utf8')
          } catch (err) {}
        })
      }
    })
  })

  return requiredFilePath
