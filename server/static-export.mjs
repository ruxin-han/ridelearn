import { statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from './config.mjs'
import { openDatabase } from './db.mjs'
import { syncPayload } from './catalog.mjs'
import { importSnapshot } from './snapshot.mjs'
import { deepPath } from './audio/deep.mjs'

const output = resolve(process.env.KNOWLEDGE_PUBLIC_DIR || 'public')
const db = openDatabase(config.dbPath)
await importSnapshot(db, config.snapshotPath)
const payload = syncPayload(db, { after: 0, publicBaseUrl: config.publicBaseUrl })
db.close()

// A partially rendered pair must never replace either default session.
for (const course of payload.courses) {
  delete course.deepAudio
  const deepAudio = {}
  for (const session of ['morning', 'evening']) {
    const path = deepPath(course, session)
    if (!path) continue
    const file = statSync(resolve(output, path), { throwIfNoEntry: false })
    if (file?.isFile() && file.size) deepAudio[session] = `${config.publicBaseUrl}/${path}`
  }
  if (deepAudio.morning && deepAudio.evening) course.deepAudio = deepAudio
}

await mkdir(resolve(output, 'v1'), { recursive: true })
await writeFile(resolve(output, 'v1/sync.json'), `${JSON.stringify(payload, null, 2)}\n`)
await writeFile(resolve(output, 'health.json'), `${JSON.stringify({ ok: true, version: payload.version, generatedAt: payload.generatedAt }, null, 2)}\n`)
await writeFile(resolve(output, 'index.html'), `<!doctype html><meta charset="utf-8"><title>RideLearn Knowledge</title><h1>RideLearn Knowledge</h1><p>Version ${payload.version}</p><p>Active courses: ${payload.activeIds.length}</p>`)
console.log(`Exported version ${payload.version} with ${payload.courses.length} active courses to ${output}`)
