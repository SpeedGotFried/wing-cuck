}
import { ClientRequestConstructorOptions, net } from 'electron'
import { DOMAIN } from '@common/utils/constants'
import { token, userDetails } from './userDetails'
import { db } from './db'
import { IAccessPaths, IUserProfile } from '@common/models/common.model'

export async function insertAccessPaths() {
  const data = await getAccessPaths()
  return new Promise(async (resolve, _reject) => {
    if (data) {
      resolve(true)
    } else {
      try {
        console.log('API: AccessPaths Initiated')
        const request = net.request({
          method: 'POST',
          url: `${DOMAIN}/api-gw/wn-apis/${userDetails.root_org}/wn-acsars-service/v3/groups/getAccessPaths`,
          headers: {
            'Content-Type': 'application/json',
            rootOrg: userDetails.root_org,
            org: userDetails.org,
            authorization: `Bearer ${token}`,
            wid: userDetails.wid,
          },
        } as ClientRequestConstructorOptions)
        request.write(
          JSON.stringify({
            userIds: [userDetails?.wid!],
          }),
        )
        request.on('response', response => {
          let responseData = ''
          response.on('data', chunk => {
            responseData += chunk
          })
          response.on('end', async () => {
            if (responseData && response.statusCode >= 200 && response.statusCode < 300) {
              console.log('API: AccessPaths Success')
              await saveAccessPathsData(responseData)
              resolve(true)
            } else {
              console.log('API: AccessPaths Failed')
              resolve(false)
            }
          })
        })
        request.on('finish', () => {
          console.log('API: AccessPaths Success')
          resolve(true)
        })
        request.on('abort', async () => {
          console.log('API: AccessPaths Failed')
          resolve(false)
        })
        request.on('error', async error => {
          console.log(`API: AccessPaths Failed ${error}`)
          resolve(false)
        })
        request.end()
      } catch (err) {
        resolve(false)
      }
    }
  })
}

function saveAccessPathsData(data: any) {
  return new Promise((resolve, _reject) => {
    const query = 'INSERT OR REPLACE INTO user (id, accessPaths) VALUES (?,?)'
    try {
      db.prepare(query).run(1, data)
      console.log('TABLE: user: INSERT: AccessPaths Success')
      resolve(true)
    } catch (err) {
      console.log(`TABLE: user: INSERT: AccessPaths Failed ${err}`)
      resolve(false)
    }
  })
}

export function getAccessPaths(): Promise<IAccessPaths | null> {
  return new Promise((resolve, _reject) => {
    const selectQuery = 'SELECT * FROM  user'
    try {
      const row: { id: string; userData: IUserProfile; accessPaths: string } = db
        .prepare(selectQuery)
        .get() as { id: string; userData: IUserProfile; accessPaths: string }

      console.log(`TABLE: user: SELECT: AccessPaths Success`)
      resolve(row?.accessPaths ? JSON.parse(row.accessPaths || '{}') : null)
    } catch (err) {
      console.log('TABLE: user: SELECT: AccessPaths Failed', err)
      resolve(null)
    }
  })
