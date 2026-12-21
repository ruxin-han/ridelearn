import { config } from '../config.mjs'
import { activeCourseRows } from '../catalog.mjs'
import { openDatabase } from '../db.mjs'
import { importSnapshot } from '../snapshot.mjs'
import { publishTracks } from './publish.mjs'

const db = openDatabase(config.dbPath)
await importSnapshot(db, config.snapshotPath)
const courses = activeCourseRows(db).map(row => JSON.parse(row.payload_json))
db.close()
const voices = process.argv.includes('--deep') ? ['deep'] : process.argv.includes('--both') ? ['original','deep'] : ['original']
const stats = publishTracks(courses, config.publicDir, voices)
console.log('Verified',stats.length,'updated recordings.')
