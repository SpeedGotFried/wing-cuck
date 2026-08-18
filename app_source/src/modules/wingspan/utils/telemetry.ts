}
import { ClientRequestConstructorOptions, net } from 'electron'
import { db } from './db'
import { token, userDetails } from './userDetails'
import { DOMAIN } from '@common/utils/constants'

const telemetryTable = `
CREATE TABLE IF NOT EXISTS telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
   userID TEXT,
   data TEXT,
  status TEXT
);
`
interface telemetryRow {
  userID: string
  data: string
  status: string
  id: number
}
try {
  db.prepare(telemetryTable).run()
  console.log('TABLE: telemetry: Created')
} catch (err) {
  console.log(`TABLE: telemetry: Creation Failed ${err}`)
}

const getAllRows = 'SELECT * from  telemetry WHERE  userID=?'

export function addTelemetryData(wid: string, data: string) {
  return new Promise((resolve, reject) => {
    const insertQuery = `
  INSERT OR REPLACE INTO telemetry (userID, data,status)
  VALUES (?, ?,?)
`
    try {
      db.prepare(insertQuery).run(wid, data, 'stored')
      console.log(`TABLE: telemetry: INSERT: Success`)
      resolve('success')
    } catch (err) {
      console.log(`TABLE: telemetry: INSERT: Failed`, err, wid)
      resolve(true)
    }
  })
}

export async function syncTelemetryData() {
  await new Promise((resolve, reject) => {
    try {
      const rows: telemetryRow[] = db.prepare(getAllRows).all(userDetails.wid) as telemetryRow[]

      if (rows) {
        console.log(`TABLE: telemetry: SELECT: Success`)

        for (let row of rows) {
          const parsedData = JSON.parse(row.data || '{}')
          parsedData?.events?.forEach((event: any) => {
            event.actor.id = row.userID
          })
          row.data = JSON.stringify(parsedData)
          sendTelemetryDataToBackend(row)
        }
        resolve(true)
      } else {
        console.log(`TABLE: telemetry: SELECT: Success, No records`)
        resolve([])
      }
    } catch (err) {
      console.log(`TABLE: telemetry: SELECT: Failed`)
      resolve(true)
    }
  })
}

function sendTelemetryDataToBackend(row: telemetryRow) {
  console.log('API: Telemetry Initiated')

  const request = net.request({
    method: 'POST',
    url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/lex-sb-telemetry/v1/telemetry`,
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
    console.log(`API: Telemetry Success ${row.id}`)
  })

  request.on('error', error => {
    console.log(`API: Telemetry Failed ${row.id}`, error)
  })

  request.end()
}

export function deleteRow(id: number) {
  return new Promise((resolve, reject) => {
    const deleteRowfromTele = 'DELETE FROM telemetry WHERE id = ?'

    try {
      db.prepare(deleteRowfromTele).run(id)
      console.log(`TABLE: Telemetry: DELETE: Success ${id}}`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: Telemetry: DELETE: Failed ${id}}`)

      resolve(true)
    }
  })
