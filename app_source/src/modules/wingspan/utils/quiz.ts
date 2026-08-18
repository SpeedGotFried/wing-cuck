}
import { ClientRequestConstructorOptions, net } from 'electron'
import { DOMAIN } from '@common/utils/constants'
import { db } from './db'
import { token, userDetails } from './userDetails'

const quizTable = `
CREATE TABLE IF NOT EXISTS quiz (
  lexID TEXT,
   userID TEXT,
   data TEXT,
  status TEXT,
   PRIMARY KEY (lexID, userID)
);
`

interface quizRow {
  userID: string
  lexID: string
  data: string
  status: string
  id: number
}
const getAllRows = 'SELECT * from  quiz WHERE  userID=?'

try {
  db.prepare(quizTable).run()
  console.log('TABLE: quiz: Created')
} catch (err) {
  console.log(`TABLE: quiz: Creation Failed ${err}`)
}

export function addQuizData(wid: string, data: any) {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const insertQuery = `
  INSERT OR REPLACE INTO quiz (lexID,userID, data,status)
  VALUES (?, ?,?,?)
`

    try {
      db.prepare(insertQuery).run(data?.['identifier'], wid, JSON.stringify(data), 'stored')
      console.log(`TABLE: quiz: INSERT: Success`)
      resolve('success')
    } catch (err) {
      console.log(`TABLE: quiz: INSERT: Failed: ${err}`)
      resolve(true)
    }
  })
}

export async function syncQuizData() {
  await new Promise((resolve, reject) => {
    try {
      const rows: quizRow[] = db.prepare(getAllRows).all(userDetails.wid) as quizRow[]

      if (rows) {
        console.log(`TABLE: quiz: SELECT: Success`)

        for (let row of rows) {
          const parsedData = JSON.parse(row.data || '{}')
          parsedData.userId = row.userID
          row.data = JSON.stringify(parsedData)
          sendQuizDataToBackend(row)
        }
        resolve(true)
      } else {
        console.log(`TABLE: quiz: SELECT: Success: No Records`)
        resolve([])
      }
    } catch (err) {
      console.log(`TABLE: quiz: SELECT: Failed: ${err}`)
      resolve(true)
    }
  })
}

function sendQuizDataToBackend(row: quizRow) {
  console.log('API: Quiz Initiated')

  const request = net.request({
    method: 'POST',
    url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/submission/v1/quizzes/submit`,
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
        deleteRow(row.lexID)
      }
    })
  })
  request.on('finish', () => {
    console.log('API: Quiz Success ' + row.lexID)
  })

  request.on('error', error => {
    console.log(`API: Quiz Failed ${row.lexID} ${error}`)
  })

  request.end()
}
export function deleteRow(id: string) {
  return new Promise((resolve, reject) => {
    const deleteRow = 'DELETE FROM quiz WHERE lexID = ? AND userID = ?'
    try {
      db.prepare(deleteRow).run(id, userDetails.wid)
      console.log(`TABLE: quiz: DELETE Success ${id}`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: quiz: DELETE Failed ${id} ${err}`)

      resolve(true)
    }
  })
