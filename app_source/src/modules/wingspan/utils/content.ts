}
import {
  DownloadStatus,
  NsContent,
  childrenResourcesDownloadStatus,
} from '@common/models/common.model'
import { db } from './db'
import { userDetails } from './userDetails'

const contentTable = `
CREATE TABLE IF NOT EXISTS content (
  lexID TEXT,
  userID TEXT,
  contentData TEXT,
  isMainContent BOOLEAN,
  isChildOf TEXT,
  status TEXT,
  progress number,
  timeStamp number,
  contentType TEXT,
  childrenDownloadStatus TEXT,
   PRIMARY KEY (lexID, userID,isChildOf)
);
`
interface contentRow {
  lexID: string
  userID: string
  contentData: string
  isMainContent: boolean
  isChildOf: string
  status: DownloadStatus
  progress: number
  id: number
  childrenDownloadStatus?: string
}
try {
  db.prepare(contentTable).run()
  console.log('TABLE: content: Created')
} catch (err) {
  console.log('TABLE: content: Creation Failed', err)
}

export function addContentData(
  lexId: string,
  wid: string,
  contentData: string,
  isMainContent: number,
  isChildOf: string,
  progress: number,
  status: string,
) {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const insertQuery = `
  INSERT OR REPLACE INTO content (lexID,userID, contentData,isMainContent,isChildOf,status,progress,timeStamp)
  VALUES (?,?,?,?,?,?,?,?)
`

    try {
      db.prepare(insertQuery).run(
        lexId,
        wid,
        contentData,
        isMainContent,
        isChildOf,
        status,
        progress,
        new Date().valueOf(),
      )
      console.log(`TABLE: content: INSERT: Success ${lexId} and wid ${wid}`)
      resolve(true)
    } catch (err) {
      console.log('TABLE: content: INSERT: FAILED  ${lexId} and wid ${wid} ', err)
      resolve(true)
    }
  })
}

export function isDownloadInProgress(): Promise<contentRow | null> {
  return new Promise((resolve, reject) => {
    const downloadInProgress =
      'SELECT * FROM content WHERE status in (?,?,?) and userID = ? and isChildOf = ?'

    try {
      const row: contentRow = db
        .prepare(downloadInProgress)
        .get(
          'IN_PROGRESS',
          'ENCRYPTING',
          'PARTIALLY_COMPLETED',
          userDetails.wid,
          'NONE',
        ) as contentRow
      if (row) {
        console.log(`TABLE: content: SELECT: Success: Download is in progress`)
        resolve(row)
      } else {
        console.log(`TABLE: content: SELECT: Success: Download is NOT in progress`)
        resolve(null)
      }
    } catch (err) {
      console.log('TABLE: content: SELECT: FAILED , Download is in progress', err)
      resolve(null)
    }
  })
}

export function isChildDownloadInProgress(isChildOf: string): Promise<contentRow | null> {
  return new Promise((resolve, reject) => {
    const downloadInProgress =
      'SELECT * FROM content WHERE status in (?,?) and isChildOf = ? and userID = ?'

    try {
      const row: contentRow = db
        .prepare(downloadInProgress)
        .get('IN_PROGRESS', 'ENCRYPTING', isChildOf, userDetails.wid) as contentRow
      if (row) {
        console.log(`TABLE: content: SELECT: Success: Child Download is in progress`)
        resolve(row)
      } else {
        console.log(`TABLE: content: SELECT: Success: Child Download is not in progress`)
        resolve(null)
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: Child Download is in progress`)
      resolve(null)
    }
  })
}
export function recentlyDownloadedAndNotCompleted(): Promise<contentRow[]> {
  return new Promise((resolve, reject) => {
    const notCompleted =
      'SELECT * FROM content WHERE status IS NOT ? and isMainContent =? and userID = ?'
    const recentlyDownloaded =
      'SELECT * FROM content WHERE userID = ? and isMainContent =?  ORDER BY timeStamp DESC LIMIT 5'

    try {
      const rows: contentRow[] = db
        .prepare(notCompleted)
        .all('COMPLETED', 1, userDetails.wid) as contentRow[]
      const rows2: contentRow[] = db
        .prepare(recentlyDownloaded)
        .all(userDetails.wid, 1) as contentRow[]
      const recentlyDownloadedAndNotCompletedContents = [...rows, ...rows2]
      console.log(`TABLE: content: SELECT: Success: Recently Downloaded and Not Completed`)
      if (recentlyDownloadedAndNotCompletedContents.length) {
        resolve(recentlyDownloadedAndNotCompletedContents)
      } else {
        resolve([])
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: Recently Downloaded and Not Completed`)
      resolve([])
    }
  })
}

export function nextInQueue(): Promise<contentRow | null> {
  return new Promise((resolve, reject) => {
    const inQueue =
      'SELECT * FROM content WHERE status IS ? and userID = ? and isChildOf=? ORDER BY timeStamp desc LIMIT 1'
    try {
      const row: contentRow = db
        .prepare(inQueue)
        .get('IN_QUEUE', userDetails.wid, 'NONE') as contentRow
      console.log(`TABLE: content: SELECT: Success: Next In Queue For Download`)
      if (row) {
        resolve(row)
      } else {
        resolve(null)
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: Next In Queue For Download`)
      resolve(null)
    }
  })
}
export function getMainContentAndAllChildren(
  lexId: string,
  isChildOf: string,
): Promise<{ parent: contentRow | null; children: contentRow[] | null }> {
  return new Promise((resolve, reject) => {
    const getContent = 'SELECT * FROM content WHERE lexID IS ? and userID = ? and isChildOf = ?'
    const getChildren = 'SELECT * FROM content WHERE isChildOf IS ? and userID = ?'
    try {
      const currentContent: contentRow = db
        .prepare(getContent)
        .get(lexId, userDetails.wid, isChildOf) as contentRow
      const mainContent = db
        .prepare(getContent)
        .get(currentContent.isChildOf, userDetails.wid, 'NONE') as contentRow
      const children: contentRow[] = db
        .prepare(getChildren)
        .all(mainContent.lexID, userDetails.wid) as contentRow[]
      console.log(`TABLE: content: SELECT: Success: Main content and all children`)
      resolve({
        parent: mainContent,
        children: children,
      })
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed:  Main content and all children ${err}`)
      resolve({
        parent: null,
        children: null,
      })
    }
  })
}
export function nextInQueueChild(contentData: NsContent.IContent): Promise<contentRow | null> {
  return new Promise((resolve, reject) => {
    const inQueueChild =
      'SELECT * FROM content WHERE isChildOf = ? and status = ? and userID = ? ORDER BY timeStamp desc'
    try {
      const row: contentRow = db
        .prepare(inQueueChild)
        .get(contentData.identifier, 'IN_QUEUE', userDetails.wid) as contentRow
      console.log(`TABLE: content: SELECT: Success: Next in Quiue for download in child`)
      if (row) {
        resolve(row)
      } else {
        resolve(null)
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: Next in Quiue for download in child ${err}`)
      resolve(null)
    }
  })
}
export function updateContentData(
  lexId: string,
  wid: string,
  obj: { [column: string]: any } = {},
  isChildOf: string = 'NONE',
) {
  return new Promise(async (resolve, reject) => {
    let updateQuery = 'UPDATE content'
    let keys = Object.keys(obj)
    if (keys.length) {
      keys?.forEach((column, index) => {
        updateQuery += `${index > 0 ? ' ,' : ' SET '}  ${column}= ?`
      })
    } else {
      resolve('success')
      return
    }

    updateQuery += ' WHERE lexID=? AND userID=? AND isChildOf=?'

    try {
      db.prepare(updateQuery).run(...Object.values(obj), lexId, wid, isChildOf)
      console.log(
        `TABLE: content: UPDATE: Success: lexid ${lexId} and wid ${wid} and isChildOf ${isChildOf}`,
      )
      if (isChildOf !== 'NONE') {
        await updateMainContent(lexId, isChildOf)
      }
      resolve('success')
    } catch (err) {
      console.log(`TABLE: content: UPDATE: Failed: ${err}`)
      resolve(true)
    }
  })
}

export function updateChildren(
  lexId: string,
  wid: string,
  updateFields: { [column: string]: any } = {},
  notConditions: { [column: string]: any } = {},
) {
  return new Promise(async (resolve, reject) => {
    let updateQuery = 'UPDATE content'
    let columns = Object.keys(updateFields)
    if (columns.length) {
      columns?.forEach((column, index) => {
        updateQuery += `${index > 0 ? ' ,' : ' SET '}  ${column}= ?`
      })
    } else {
      resolve('success')
      return
    }

    updateQuery += ' WHERE userID=? AND isChildOf=?'

    let columns2 = Object.keys(notConditions)
    if (columns2.length) {
      columns2?.forEach((column, index) => {
        updateQuery += ` AND NOT ${column}= ?`
      })
    }

    try {
      db.prepare(updateQuery).run(
        ...Object.values(updateFields),
        wid,
        lexId,
        ...Object.values(notConditions),
      )
      console.log(
        `TABLE: content: UPDATE: children: Success: lexid ${lexId} and wid ${wid} and isChildOf ${lexId}`,
      )
      resolve('success')
    } catch (err) {
      console.log(`TABLE: content: UPDATE: children: Failed: ${err}`)
      resolve(true)
    }
  })
}

async function updateMainContent(lexId: string, isChildOf: string) {
  const { parent, children } = await getMainContentAndAllChildren(lexId, isChildOf)
  if (!parent || !children) {
    return
  }
  let parentProgress = 0
  let totalChildrenProgress = 0

  const childrenDownloadStatus: childrenResourcesDownloadStatus = {
    downloadable: 0,
    failed: 0,
    downloaded: 0,
  }
  let parentContentData = parent.contentData ? JSON.parse(parent.contentData) : ''

  let status = DownloadStatus.IN_PROGRESS
  const validStatus = [DownloadStatus.COMPLETED]
  const downloadingStatus = [
    DownloadStatus.IN_PROGRESS,
    DownloadStatus.ENCRYPTING,
    DownloadStatus.IN_QUEUE,
  ]
  let allChildrenDownloadCompleted = true

  let noneOftheChildrenDownloading = true

  children?.forEach(child => {
    totalChildrenProgress += child.progress

    if (child.status !== DownloadStatus.COMPLETED) {
      allChildrenDownloadCompleted = false
    }

    if (downloadingStatus.includes(child.status)) {
      noneOftheChildrenDownloading = false
    }
    if (child.status === DownloadStatus.FAILED) {
      const childContentData = child.contentData ? JSON.parse(child.contentData || '{}') : ''
      updateArtifactURLOfFailedChildInParent(parentContentData, childContentData)
      childrenDownloadStatus.failed += 1
    }
    if (child.status === DownloadStatus.COMPLETED) {
      childrenDownloadStatus.downloaded += 1
    }
  })

  childrenDownloadStatus.downloadable = children.length
  parentProgress = totalChildrenProgress / children.length

  if (parent.status === DownloadStatus.IN_PROGRESS) {
    if (allChildrenDownloadCompleted) {
      status = DownloadStatus.COMPLETED
      // notifyDownloadSuccess(JSON.parse(parent.contentData))
    } else if (noneOftheChildrenDownloading) {
      status = DownloadStatus.PARTIALLY_COMPLETED
    }
    await updateContentData(parent.lexID, userDetails.wid, {
      progress: parentProgress,
      status,
      childrenDownloadStatus: JSON.stringify(childrenDownloadStatus),
      contentData: JSON.stringify(parentContentData),
    })
  }
}

function updateArtifactURLOfFailedChildInParent(
  parent: NsContent.IContent,
  updateChild: NsContent.IContent,
) {
  const children = parent.children?.length ? parent.children : []

  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (child.identifier === updateChild.identifier) {
      child.artifactUrl = ''
      break
    }
    updateArtifactURLOfFailedChildInParent(child, updateChild)
  }
}
export function deleteContentData(lexId: string, wid: string) {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const deleteQuery = `DELETE from content WHERE (lexID=? AND isChildOf='NONE' or isChildOf=?) AND userID=?`
    try {
      db.prepare(deleteQuery).run(lexId, lexId, wid)
      console.log(`TABLE: content: DELETE Success ${lexId} ${wid}`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: content: DELETE Failed ${lexId} ${wid} ${err}`)
      resolve(true)
    }
  })
}
export function deleteIsChildOfContentData(lexId: string, wid: string) {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const deleteQuery = `DELETE from content WHERE isChildOf=? AND userID=?`
    try {
      db.prepare(deleteQuery).run(lexId, wid)
      console.log(`TABLE: content: DELETE: Children meta Success ${lexId} ${wid}`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: content: DELETE: Children meta Failed ${lexId} ${wid} ${err}`)
      resolve(true)
    }
  })
}
export async function getContentMetaDB(
  lexid: string,
  wid: string,
  isChildOf = 'NONE',
): Promise<NsContent.IContent | null> {
  const contentPromise: Promise<NsContent.IContent | null> = new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const selectQuery = `
  SELECT *
  FROM content
  WHERE lexID = ? AND userID = ? AND isChildOf = ?
`

    try {
      const row: any = db.prepare(selectQuery).get(lexid, wid, isChildOf)
      if (row) {
        console.log(`TABLE: content: SELECT: Success: Contentdata of ${lexid}`)
        resolve(JSON.parse(row.contentData || '{}'))
      } else {
        console.log(`TABLE: content: SELECT: Success: No Data of ${lexid}`)
        resolve(null)
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: Contentdata of ${lexid} ${err}`)
      resolve(null)
    }
  })
  const data = await contentPromise.then(data => data)
  return data
}
export function getAllContents(
  wid: string,
): Promise<{ content: NsContent.IContent; downloadCompleted: boolean }[]> {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const selectQuery =
      'SELECT * FROM content WHERE userID = ? AND isMainContent = ? ORDER BY timeStamp DESC'

    try {
      const rows: any[] = db.prepare(selectQuery).all(wid, 1)

      if (rows) {
        console.log(`TABLE: content: SELECT: Success: All content data`)

        const contents: { content: NsContent.IContent; downloadCompleted: boolean }[] = []
        rows.forEach(row => {
          let data = {
            content: JSON.parse(row.contentData || '{}'),
            downloadCompleted:
              row.status === DownloadStatus.COMPLETED ||
              row.status === DownloadStatus.PARTIALLY_COMPLETED,
          }
          contents.push(data)
        })
        resolve(contents)
      } else {
        console.log(
          `TABLE: content: SELECT: Success: No Records found while getting all content data`,
        )
        resolve([])
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: All content data ${err}`)
      resolve([])
    }
  })
}

export function getCountOfContentTypes(): Promise<{ [contentType: string]: number }> {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const selectQuery =
      "SELECT contentType, COUNT(*) AS count FROM content WHERE contentType IS NOT '' and isMainContent=? and status in (?,?) and userID = ? GROUP BY contentType;"

    try {
      const rows: any[] = db
        .prepare(selectQuery)
        .all(1, DownloadStatus.COMPLETED, DownloadStatus.PARTIALLY_COMPLETED, userDetails.wid)

      if (rows) {
        console.log(`TABLE: content: SELECT: Success: All content data`)

        const data: { [contentType: string]: number } = {}
        rows.forEach(row => {
          data[row.contentType] = row.count
        })
        resolve(data)
      } else {
        console.log(
          'TABLE: content: SELECT: Success: No Records found while getting grouped by ContentType',
        )
        resolve({})
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: Grouped by contentTYpe ${err}`)
      resolve({})
    }
  })
}

export function getContentRow(
  lexid: string,
  wid: string,
  isChildOf: string = 'NONE',
): Promise<contentRow | null> {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const selectQuery = `
  SELECT *
  FROM content
  WHERE lexID = ? AND userID = ? AND  isChildOf=?
`

    try {
      const row: any = db.prepare(selectQuery).get(lexid, wid, isChildOf)
      if (row) {
        console.log(`TABLE: content: SELECT: Success: content row of ${lexid} ${wid}`)
        resolve(row)
      } else {
        console.log(`TABLE: content: SELECT: Success: No Content rows`)
        resolve(null)
      }
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: content row ${err}`)
      resolve(null)
    }
  })
}

export function getFailedChildren(parentIdentifier: string): Promise<contentRow[]> {
  return new Promise((resolve, reject) => {
    const selectQuery = `SELECT * FROM content WHERE isChildOf = ? AND status = ? AND userID = ?`
    try {
      const rows: contentRow[] = db
        .prepare(selectQuery)
        .all(parentIdentifier, 'FAILED', userDetails.wid) as contentRow[]
      console.log(
        `TABLE: content: SELECT: Success: Failed children of ${parentIdentifier}: ${rows.length}`,
      )
      resolve(rows || [])
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: Failed children query ${err}`)
      resolve([])
    }
  })
}

export function computeChildrenDownloadStatus(
  parentIdentifier: string,
): Promise<childrenResourcesDownloadStatus> {
  return new Promise(resolve => {
    const selectQuery = `SELECT status FROM content WHERE isChildOf = ? AND userID = ?`
    try {
      const rows = db.prepare(selectQuery).all(parentIdentifier, userDetails.wid) as {
        status: string
      }[]
      const status: childrenResourcesDownloadStatus = {
        downloadable: rows.length,
        downloaded: rows.filter(r => r.status === DownloadStatus.COMPLETED).length,
        failed: rows.filter(r => r.status === DownloadStatus.FAILED).length,
      }
      resolve(status)
    } catch (err) {
      console.log(`TABLE: content: SELECT: Failed: children download status ${err}`)
      resolve({ downloadable: 0, downloaded: 0, failed: 0 })
    }
  })
