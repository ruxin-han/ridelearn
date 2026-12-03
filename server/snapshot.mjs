import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { currentVersion } from './db.mjs'

export async function importSnapshot(db, path) {
  if (currentVersion(db) > 0 || !existsSync(path)) return false
  const snapshot = JSON.parse(await readFile(path, 'utf8'))
  const insertKnowledge = db.prepare(`INSERT OR IGNORE INTO knowledge_items(
    fingerprint, track, title, summary, concepts_json, claims_json, sources_json, source_published_at,
    verification_status, verification_scope, confidence, first_seen_at, updated_at
  ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insertCourse = db.prepare(`INSERT OR IGNORE INTO courses(
    id, knowledge_fingerprint, track, title, payload_json, content_hash, sync_version, published_at
  ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`)
  db.exec('BEGIN')
  try {
    for (const row of snapshot.knowledge || []) insertKnowledge.run(...row)
    for (const row of snapshot.courses || []) insertCourse.run(...row)
    db.prepare(`INSERT INTO metadata(key, value) VALUES('sync_version', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(String(snapshot.version || 0))
    db.exec('COMMIT')
    return true
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export async function exportSnapshot(db, path) {
  const knowledge = db.prepare(`SELECT fingerprint, track, title, summary, concepts_json, claims_json,
    sources_json, source_published_at, verification_status, verification_scope, confidence, first_seen_at, updated_at
    FROM knowledge_items ORDER BY id`).all().map(row => Object.values(row))
  const courses = db.prepare(`SELECT id, knowledge_fingerprint, track, title, payload_json, content_hash,
    sync_version, published_at FROM courses ORDER BY sync_version`).all().map(row => Object.values(row))
  const snapshot = { schemaVersion: 1, version: currentVersion(db), generatedAt: new Date().toISOString(), knowledge, courses }
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
  return snapshot
}
