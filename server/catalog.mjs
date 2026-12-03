import { config } from './config.mjs'

export function activeCourseRows(db, limit = config.activeCourseLimit) {
  return db.prepare(`SELECT id, payload_json, sync_version, published_at FROM (
    SELECT id, payload_json, sync_version, published_at FROM courses ORDER BY sync_version DESC LIMIT ?
  ) ORDER BY sync_version`).all(limit)
}

export function decorateCourse(row, publicBaseUrl = config.publicBaseUrl) {
  const payload = JSON.parse(row.payload_json)
  const prefix = publicBaseUrl ? `${publicBaseUrl}/` : '/'
  return {
    ...payload,
    audio: {
      morning: payload.audioPath?.morning ? `${prefix}${payload.audioPath.morning}` : undefined,
      evening: payload.audioPath?.evening ? `${prefix}${payload.audioPath.evening}` : undefined
    },
    syncVersion: row.sync_version,
    publishedAt: row.published_at
  }
}

export function syncPayload(db, { after = 0, publicBaseUrl = config.publicBaseUrl } = {}) {
  const activeRows = activeCourseRows(db)
  const activeIds = activeRows.map(row => row.id)
  const courses = activeRows.filter(row => row.sync_version > after).map(row => decorateCourse(row, publicBaseUrl))
  return { version: Number(db.prepare("SELECT value FROM metadata WHERE key='sync_version'").get()?.value || 0), courses, activeIds, deletedIds: [], generatedAt: new Date().toISOString() }
}
