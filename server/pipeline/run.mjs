import { config } from '../config.mjs'
import { currentVersion, nextVersion, openDatabase } from '../db.mjs'
import { collectAll } from './sources.mjs'
import { deduplicate } from './normalize.mjs'
import { verifyCandidate } from './verify.mjs'
import { decomposeKnowledge, generateCourse } from './course.mjs'
import { exportSnapshot, importSnapshot } from '../snapshot.mjs'

export async function runPipeline({ dbPath = config.dbPath, snapshotPath = config.snapshotPath, perTrack = 6, collector = collectAll, verifier = verifyCandidate } = {}) {
  const db = openDatabase(dbPath)
  await importSnapshot(db, snapshotPath)
  const run = db.prepare('INSERT INTO pipeline_runs(started_at) VALUES(?)').run(new Date().toISOString())
  const { candidates, errors } = await collector({ perTrack })
  const unique = deduplicate(candidates)
  let verified = 0
  let published = 0
  const upsertKnowledge = db.prepare(`INSERT INTO knowledge_items(fingerprint, track, title, summary, concepts_json, claims_json, sources_json,
    source_published_at, verification_status, verification_scope, confidence, first_seen_at, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(fingerprint) DO UPDATE SET title=excluded.title, summary=excluded.summary,
      concepts_json=excluded.concepts_json, claims_json=excluded.claims_json, sources_json=excluded.sources_json,
      verification_status=excluded.verification_status, verification_scope=excluded.verification_scope,
      confidence=excluded.confidence, updated_at=excluded.updated_at`)
  const findCourse = db.prepare('SELECT content_hash FROM courses WHERE knowledge_fingerprint = ?')
  const insertCourse = db.prepare(`INSERT INTO courses(id, knowledge_fingerprint, track, title, payload_json,
    content_hash, sync_version, published_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`)
  const updateCourse = db.prepare(`UPDATE courses SET track=?, title=?, payload_json=?, content_hash=?, sync_version=?, published_at=?
    WHERE knowledge_fingerprint=?`)

  for (const candidate of unique) {
    const checked = await verifier(candidate)
    if (!checked.verified) {
      errors.push(`${candidate.title}: ${checked.verificationError || 'metadata mismatch'}`)
      continue
    }
    verified++
    const knowledge = decomposeKnowledge(checked)
    const now = new Date().toISOString()
    upsertKnowledge.run(checked.fingerprint, checked.track, checked.title, knowledge.summary,
      JSON.stringify(knowledge.concepts), JSON.stringify(knowledge.claims), JSON.stringify(checked.sources),
      checked.publishedAt || null, 'metadata_verified', checked.verificationScope, checked.confidence, now, now)
    const course = generateCourse(checked, knowledge)
    const existing = findCourse.get(checked.fingerprint)
    if (!existing || existing.content_hash !== course.contentHash) {
      const version = nextVersion(db)
      if (existing) {
        updateCourse.run(checked.track, course.payload.title, JSON.stringify(course.payload), course.contentHash, version, now, checked.fingerprint)
      } else {
        insertCourse.run(course.payload.id, checked.fingerprint, checked.track, course.payload.title,
          JSON.stringify(course.payload), course.contentHash, version, now)
      }
      published++
    }
  }
  const legacyRows = db.prepare(`SELECT k.fingerprint, k.track, k.title, k.summary, k.concepts_json, k.claims_json,
    k.sources_json, k.verification_scope, k.confidence, c.content_hash
    FROM knowledge_items k JOIN courses c ON c.knowledge_fingerprint = k.fingerprint`).all()
  for (const row of legacyRows) {
    const candidate = { fingerprint: row.fingerprint, track: row.track, title: row.title, abstract: row.summary,
      sources: JSON.parse(row.sources_json), verificationScope: row.verification_scope, confidence: row.confidence }
    const knowledge = { summary: row.summary, concepts: JSON.parse(row.concepts_json), claims: JSON.parse(row.claims_json) }
    const course = generateCourse(candidate, knowledge)
    if (row.content_hash === course.contentHash) continue
    const now = new Date().toISOString()
    const version = nextVersion(db)
    updateCourse.run(row.track, course.payload.title, JSON.stringify(course.payload), course.contentHash, version, now, row.fingerprint)
    published++
  }
  db.prepare(`UPDATE pipeline_runs SET finished_at=?, collected=?, deduplicated=?, verified=?, published=?, errors_json=? WHERE id=?`)
    .run(new Date().toISOString(), candidates.length, unique.length, verified, published, JSON.stringify(errors), run.lastInsertRowid)
  const result = { collected: candidates.length, deduplicated: unique.length, verified, published, version: currentVersion(db), errors }
  await exportSnapshot(db, snapshotPath)
  db.close()
  return result
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  runPipeline().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error); process.exitCode = 1 })
}
