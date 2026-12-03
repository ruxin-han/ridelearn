import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openDatabase(path) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS knowledge_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fingerprint TEXT NOT NULL UNIQUE,
      track TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      concepts_json TEXT NOT NULL,
      claims_json TEXT NOT NULL,
      sources_json TEXT NOT NULL,
      source_published_at TEXT,
      verification_status TEXT NOT NULL,
      verification_scope TEXT NOT NULL,
      confidence REAL NOT NULL,
      first_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY,
      knowledge_fingerprint TEXT NOT NULL UNIQUE,
      track TEXT NOT NULL,
      title TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      sync_version INTEGER NOT NULL UNIQUE,
      published_at TEXT NOT NULL,
      FOREIGN KEY (knowledge_fingerprint) REFERENCES knowledge_items(fingerprint)
    );
    CREATE TABLE IF NOT EXISTS pipeline_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      collected INTEGER NOT NULL DEFAULT 0,
      deduplicated INTEGER NOT NULL DEFAULT 0,
      verified INTEGER NOT NULL DEFAULT 0,
      published INTEGER NOT NULL DEFAULT 0,
      errors_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  return db
}

export function currentVersion(db) {
  return Number(db.prepare("SELECT value FROM metadata WHERE key = 'sync_version'").get()?.value || 0)
}

export function nextVersion(db) {
  const version = currentVersion(db) + 1
  db.prepare(`INSERT INTO metadata(key, value) VALUES('sync_version', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(version))
  return version
}
