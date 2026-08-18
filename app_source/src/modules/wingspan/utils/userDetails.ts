}
import { IUserProfile } from '@common/models/common.model'
import { db } from './db'
const createUserDetailsTable = `
CREATE TABLE IF NOT EXISTS user (
  id INTEGER PRIMARY KEY,
   userData TEXT,
   accessPaths TEXT
);
`

try {
  db.prepare(createUserDetailsTable).run()
  console.log('TABLE: user: Created')
} catch (err) {
  console.log(`TABLE: user: Creation Failed ${err}`)
}
export let userDetails!: IUserProfile

export let token: string
export function setUserDetails(data: IUserProfile) {
  userDetails = data
}

export function insertuserDetails(data: IUserProfile) {
  return new Promise((resolve, _reject) => {
    const query = 'INSERT OR REPLACE INTO user (id, userData,accessPaths) VALUES (?,?,?)'

    try {
      const info = db.prepare(query).run(1, JSON.stringify(data), '')
      console.log(info)
      console.log('TABLE: user: INSERT: UserDetails Success')
      resolve(true)
    } catch (err) {
      console.log('TABLE: user: INSERT: UserDetails Failed', err)
      resolve(false)
    }
  })
}
export function getUserDetailsDB() {
  let res = new Promise((resolve, _reject) => {
    const selectQuery = 'SELECT * FROM  user'
    try {
      const row: any = db.prepare(selectQuery).get()

      console.log(`TABLE: user: SELECT: UserDetails Success`, row?.userData)
      resolve(JSON.parse(row?.userData || '{}'))
    } catch (err) {
      console.log('TABLE: user: SELECT: UserDetails Failed', err)
      resolve(JSON.parse('{}'))
    }
  })
  return res
}

export function setToken(t: string) {
  token = t
