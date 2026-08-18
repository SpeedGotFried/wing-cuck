}
import { ClientRequestConstructorOptions, net } from 'electron'
import { db } from './db'
import { token, userDetails } from './userDetails'
import { DOMAIN } from '@common/utils/constants'

const continueLearningTable = `
CREATE TABLE IF NOT EXISTS continueLearning (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
   userID TEXT,
   data TEXT,
  status TEXT
);
`
interface continueLearningRow {
  userID: string
  data: string
  status: string
  id: number
}

try {
  db.prepare(continueLearningTable).run()
  console.log('TABLE: continueLearning: Created')
} catch (err) {
  console.log(`TABLE: continueLearning: Creation Failed ${err}`)
}

const getAllRows = 'SELECT * from  continueLearning WHERE  userID=?'
export function addContinueLearningData(wid: string, data: string) {
  return new Promise((resolve, _reject) => {
    // Prepare the SQL query with placeholders
    const insertQuery = `
  INSERT OR REPLACE INTO continueLearning (userID, data,status)
  VALUES (?, ?,?)
`
    try {
      db.prepare(insertQuery).run(wid, JSON.stringify(data), 'stored')
      console.log(`TABLE: continueLearning: INSERT: Success: wid ${wid}`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: continueLearning: INSERT: Failed: wid ${wid} ${err}`)
      resolve(false)
    }
  })
}

export async function syncContinueLearningData() {
  await new Promise((resolve, reject) => {
    try {
      const rows: continueLearningRow[] = db
        .prepare(getAllRows)
        .all(userDetails.wid) as continueLearningRow[]

      if (rows) {
        console.log(`TABLE: continueLearning: SELECT: Success`)

        for (let row of rows) {
          const parsedData = JSON.parse(row.data || '{}')
          parsedData.userId = row.userID
          row.data = JSON.stringify(parsedData)
          sendContineLearningDataToBackend(row)
        }
        resolve(true)
      } else {
        console.log(`TABLE: continueLearning: SELECT: Success: No Records`)
        resolve([])
      }
    } catch (err) {
      console.log(`TABLE: continueLearning: SELECT: Failed ${err}`)
      resolve(true)
    }
  })
}

function sendContineLearningDataToBackend(row: continueLearningRow) {
  console.log('API: Continue learning Initiated')

  const request = net.request({
    method: 'POST',
    url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/continue-learning/v2/continue`,
    headers: {
      'Content-Type': 'application/json',
      rootOrg: userDetails.root_org,
      org: userDetails.org,
      authorization: `Bearer ${token}`,
      wid: userDetails.wid,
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
        deleteRow(row.id)
      }
    })
  })
  request.on('finish', () => {
    console.log(`API: Continue learning Success ${row.id}`)
  })

  request.on('error', error => {
    console.log(`API: Continue learning Failiure ${row.id}`)
  })

  request.end()
}

export function deleteRow(id: number) {
  return new Promise((resolve, reject) => {
    const deletRow = 'DELETE FROM continueLearning WHERE id = ?'
    try {
      db.prepare(deletRow).run(id)
      console.log(`TABLE: progress: DELETE Success ${id}`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: progress: DELETE Failed ${id} ${err}`)
      resolve(false)
    }
  })
