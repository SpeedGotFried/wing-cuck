}
import { db } from './db'
import { userDetails } from './userDetails'

const userPrefTable = `
CREATE TABLE IF NOT EXISTS userPref (
  userID TEXT,
  theme TEXT,
  PRIMARY KEY (userID)
);`

try {
  db.prepare(userPrefTable).run()
  console.log('TABLE: userPrefTable: Created')
} catch (err) {
  console.log(`TABLE: userPrefTable: Creation Failed ${err}`)
}
export function addUserPrefData(theme: string) {
  return new Promise((resolve, reject) => {
    const insertQuery = 'INSERT OR REPLACE INTO userPref (userID, theme) VALUES (?,?)'

    try {
      db.prepare(insertQuery).run(userDetails.wid, theme)
      console.log(`TABLE: userPrefTable: INSERT: Success`)
      resolve(true)
    } catch (err) {
      console.log('TABLE: userPrefTable: INSERT: Failed', err)
      resolve(false)
    }
  })
}
export function getUserPrefData(): Promise<{
  themeClass?: string
  darkMode?: boolean
}> {
  let res = new Promise<{
    themeClass?: string
    darkMode?: boolean
  }>((resolve, _reject) => {
    const query = 'SELECT * FROM  userPref WHERE userID = ?'
    try {
      const row: { theme: string; userID: string } = db.prepare(query).get(userDetails.wid) as {
        theme: string
        userID: string
      }

      console.log(`TABLE: userPrefTable: SELECT: Success for ${row?.userID}`)
      resolve(
        (JSON.parse(row?.theme || '{}') as {
          themeClass: string
          darkMode: boolean
        }) || null,
      )
    } catch (err) {
      console.log(`TABLE: userPrefTable: SELECT: Failed`, err)
      resolve({})
    }
  })
  return res
}

export function deleteUserPref() {
  return new Promise((resolve, _reject) => {
    const deleteQuery = `DELETE from userPref WHERE userID=? `
    try {
      db.prepare(deleteQuery).run(userDetails.wid)
      console.log(`TABLE: userPrefTable: DELETE: Success`)
      resolve(true)
    } catch (err) {
      console.log('TABLE: userPrefTable: DELETE: Failed', err)
      resolve(false)
    }
  })
