import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openDatabase } from '../db.mjs'
import { deduplicate, titleSimilarity } from '../pipeline/normalize.mjs'
import { runPipeline } from '../pipeline/run.mjs'

test('deduplicates DOI records and keeps the richer abstract', () => {
  const rows = deduplicate([
    { track: 'psychology', doi: '10.1/example', title: 'A Study', abstract: 'short' },
    { track: 'psychology', doi: '10.1/EXAMPLE', title: 'A Study', abstract: 'a much richer abstract' }
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].abstract, 'a much richer abstract')
})

test('title similarity detects matching records', () => {
  assert.ok(titleSimilarity('Emotion Regulation in Daily Life', 'Emotion regulation in daily-life') > 0.7)
})

test('pipeline accumulates verified knowledge without publishing duplicates', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ridelearn-'))
  const dbPath = join(directory, 'knowledge.sqlite')
  const candidate = { track: 'ai', arxivId: '1234.5678', title: 'Reliable Agent Evaluation', abstract: 'The study evaluates reliable agent behavior. It reports bounded evidence.', publishedAt: '2026-01-01', sourceName: 'Fixture', sourceUrl: 'https://example.test/paper' }
  const collector = async () => ({ candidates: [candidate, candidate], errors: [] })
  const verifier = async row => ({ ...row, verified: true, confidence: 0.9, verificationScope: 'fixture_crosscheck', sources: [{ name: 'A', url: 'https://a.test' }, { name: 'B', url: 'https://b.test' }] })
  const first = await runPipeline({ dbPath, collector, verifier })
  const second = await runPipeline({ dbPath, collector, verifier })
  assert.equal(first.published, 1)
  assert.equal(second.published, 0)
  const db = openDatabase(dbPath)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM knowledge_items').get().count, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM courses').get().count, 1)
  db.close()
  rmSync(directory, { recursive: true, force: true })
})
