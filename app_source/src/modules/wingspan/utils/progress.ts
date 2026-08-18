}
import { ClientRequestConstructorOptions, net } from 'electron'
import { db } from './db'
import { token, userDetails } from './userDetails'
import { DOMAIN } from '@common/utils/constants'

const progressTable = `
CREATE TABLE IF NOT EXISTS progress (
  lexID TEXT,
   userID TEXT,
   data TEXT,
  status TEXT,
   PRIMARY KEY (lexID, userID)
);
`
interface progressRow {
  lexID: string
  userID: string
  data: string
  status: string
  id: number
}
const getAllRows = 'SELECT * from  progress WHERE  userID=?'

try {
  db.prepare(progressTable).run()
  console.log('TABLE: progress: Created')
} catch (err) {
  console.log(`TABLE: progress: Creation Failed ${err}`)
}
export function addProgressData(lexid: string, wid: string, data: string) {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const insertQuery = `
  INSERT OR REPLACE INTO progress (lexID,userID, data,status)
  VALUES (?, ?,?,?)
`

    try {
      db.prepare(insertQuery).run(lexid, wid, data, 'stored')
      console.log(`TABLE: progress: INSERT: Success`)
      resolve('success')
    } catch (err) {
      console.log(`TABLE: progress: INSERT: Failed ${err}`)
      resolve(true)
    }
  })
}

export async function syncProgressData() {
  await new Promise((resolve, reject) => {
    try {
      const rows: progressRow[] = db.prepare(getAllRows).all(userDetails.wid) as progressRow[]

      if (rows) {
        console.log(`TABLE: progress: SELECT: Success`)

        for (let row of rows) {
          const parsedData = JSON.parse(row.data || '{}')
          parsedData.userId = row.userID
          row.data = JSON.stringify(parsedData)
          sendProgressDataToBackend(row)
        }
        resolve(true)
      } else {
        console.log(`TABLE: progress: SELECT: Success: No Records`)
        resolve(true)
      }
    } catch (err) {
      console.log(`TABLE: progress: SELECT: Failed ${err}`)
      resolve(true)
    }
  })
}

function sendProgressDataToBackend(row: any) {
  console.log('API: Progress: Initiated')

  const request = net.request({
    method: 'POST',
    url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/progress/v1/progress/calculate`,
    headers: {
      'Content-Type': 'application/json',
      rootOrg: userDetails.root_org,
      org: userDetails.org,
      authorization: `Bearer ${token}`,
      wid: userDetails.wid,
      'x-wingspan-caller': 'wingspan',
    },
  } as ClientRequestConstructorOptions)
  request.write(row.data)
  request.on('response', response => {
    let responseData = ''
    response.on('data', chunk => {
      responseData += chunk
    })
    response.on('end', () => {
      if (response.statusCode >= 200 && response.statusCode < 300) {
        deleteRow(row.lexID, row.userID)
      }
    })
  })
  request.on('finish', () => {
    console.log(`API: Progress Success ${row.lexID}`)
  })

  request.on('error', error => {
    console.log(`API: Progress Failiure ${row.lexID}`)
  })

  request.end()
}
export function deleteRow(lexID: string, userID: string) {
  return new Promise((resolve, reject) => {
    const deleteRow = 'DELETE FROM quiz WHERE lexID = ? AND userID = ?'
    try {
      db.prepare(deleteRow).run(lexID, userID)
      console.log(`TABLE: progress: DELETE Success ${lexID}`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: progress: DELETE Failed ${lexID} ${err}`)
      resolve(false)
    }
  })
