}
import { db } from '@wingspan/utils/db'

const userPrefDomainTable = `
CREATE TABLE IF NOT EXISTS userPrefDomain (
  id INTEGER PRIMARY KEY,
  domain TEXT
);`

try {
  db.prepare(userPrefDomainTable).run()
  console.log('TABLE: userPrefDomain: Created')
} catch (err) {
  console.log(`TABLE: userPrefDomain: Creation Failed ${err}`)
}
export function addUserPreferredDomain(domain: string) {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const insertQuery = `
  INSERT OR REPLACE INTO userPrefDomain (id, domain)
  VALUES (?,?)
`

    try {
      db.prepare(insertQuery).run(1, domain)
      console.log(`TABLE: userPrefDomain: INSERT: Success`)
      resolve('success')
    } catch (err) {
      console.log(`TABLE: userPrefDomain: INSERT: Failed`)
      resolve(true)
    }
  })
}
export function getUserPreferredDomain(): Promise<string | null> {
  let res = new Promise<string | null>((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const selectQuery = 'SELECT * FROM  userPrefDomain'
    try {
      const row: any = db.prepare(selectQuery).get()

      console.log(`TABLE: userPrefDomain: SELECT: Success`)
      resolve(row?.domain || null)
    } catch (err) {
      console.log(`TABLE: userPrefDomain: SELECT: Failed ${err}`)
      resolve(null)
    }
  })
  return res
}

export function deleteUserPreferredDomain() {
  return new Promise((resolve, reject) => {
    // Prepare the SQL query with placeholders
    const deleteQuery = `DELETE from userPrefDomain WHERE id=? `
    try {
      db.prepare(deleteQuery).run(1)
      console.log(`TABLE: userPrefDomain: DELETE Success`)
      resolve(true)
    } catch (err) {
      console.log(`TABLE: userPrefDomain: DELETE Failed`)
      resolve(false)
    }
  })
