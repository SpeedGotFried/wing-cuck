}
import fs from 'fs'
import path from 'path'
import { NsContent } from '@common/models/common.model'
import { unzipFile } from './helper'
import url from 'url'
import crypto from 'crypto'

const ALOGORITHM = 'aes-256-cbc'
const KEY = Buffer.from('12345678901234561234567890123456')
const iv = Buffer.from('1234567890123456')

export function encrypt(
  contentData: NsContent.IContent,
  parent: NsContent.IContent | undefined,
  filePath: string,
  wid: string,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    try {
      const cipher = crypto.createCipheriv(ALOGORITHM, KEY, iv)
      const newPath = filePath.replace(/\.[^/.]+$/, '.lex')
      const input = fs.createReadStream(filePath)
      const output = fs.createWriteStream(newPath)

      input.pipe(cipher).pipe(output)

      input.on('error', () => {
        reject(false)
      })
      cipher.on('error', () => {
        reject(false)
      })
      output.on('error', () => {
        reject(false)
      })
      output.on('finish', () => {
        resolve(true)

        deleteFiles(filePath)
      })
    } catch (error) {
      reject(false)
    }
  })
}

export function deleteFiles(filePath: string) {
  try {
    fs.unlinkSync(filePath)
  } catch (_err) {}
}

export async function decrypt(contentData: NsContent.IContent, filePath: string) {
  let newPath = filePath.replace('contents', 'decryptedcontents')
  const fileExtension = path.extname(contentData.downloadUrl || '').split('?')[0]
  newPath = newPath.replace(/\.[^/.]+$/, fileExtension)
  const fileFolder = path.dirname(newPath)
  if (!fs.existsSync(fileFolder)) {
    fs.mkdirSync(fileFolder, { recursive: true })
  }
  const decrypting = new Promise((resolve, reject) => {
    const decipher = crypto.createDecipheriv(ALOGORITHM, KEY, iv)
    const input = fs.createReadStream(filePath)
    const output = fs.createWriteStream(newPath)

    input.pipe(decipher).pipe(output)

    decipher.on('error', error => {
      reject('Decryption failed')
    })
    input.on('error', () => {
      reject(false)
    })
    output.on('error', error => {
      reject('Decryption failed')
    })
    output.on('finish', () => {
      resolve(true)
    })
  })
  await decrypting
  if (contentData?.downloadUrl?.includes('.zip')) {
    const artifactFile = contentData.artifactUrl.split('/').pop()
    const pathOfTheArtifactFile = await unzipFile(fileFolder, newPath, artifactFile)
    if (pathOfTheArtifactFile) {
      newPath = pathOfTheArtifactFile
    }
  }
  return url.pathToFileURL(newPath).href
