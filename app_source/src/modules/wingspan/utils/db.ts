}
import Database from 'better-sqlite3'
import { preparePath } from '@common/utils/helper'
export const db = new Database(preparePath('wingspan.db'))
db.pragma('journal_mode = WAL')

export function closeDatabase(): Promise<boolean> {
  return new Promise(resolve => {
    if (db) {
      db.close()
      resolve(true)
    } else {
      resolve(true)
    }
  })
