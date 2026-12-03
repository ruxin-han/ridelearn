import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from './config.mjs'
import { openDatabase } from './db.mjs'
import { syncPayload } from './catalog.mjs'
import { importSnapshot } from './snapshot.mjs'

const output = resolve(process.env.KNOWLEDGE_PUBLIC_DIR || 'public')
const db = openDatabase(config.dbPath)
await importSnapshot(db, config.snapshotPath)
const payload = syncPayload(db, { after: 0, publicBaseUrl: config.publicBaseUrl })
db.close()

await mkdir(resolve(output, 'v1'), { recursive: true })
await writeFile(resolve(output, 'v1/sync.json'), `${JSON.stringify(payload, null, 2)}\n`)
await writeFile(resolve(output, 'health.json'), `${JSON.stringify({ ok: true, version: payload.version, generatedAt: payload.generatedAt }, null, 2)}\n`)
await writeFile(resolve(output, 'index.html'), `<!doctype html><meta charset="utf-8"><title>RideLearn Knowledge</title><h1>RideLearn Knowledge</h1><p>Version ${payload.version}</p><p>Active courses: ${payload.activeIds.length}</p>`)
console.log(`Exported version ${payload.version} with ${payload.courses.length} active courses to ${output}`)
