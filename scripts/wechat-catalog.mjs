import { readFileSync } from 'node:fs'
import { decorateCourse } from '../server/catalog.mjs'
import { config } from '../server/config.mjs'

// Read the versioned export, never a developer's local database. This runs
// only in the build process. Nothing from the raw knowledge table ships.
function snapshotFromRepo() {
  return JSON.parse(readFileSync(new URL('../server/data/knowledge-snapshot.json', import.meta.url), 'utf8'))
}

export function wechatCatalog(baseUrl, snapshot) {
  // A local HTTP development server does not provide portable media URLs.
  if (!baseUrl || !/^https:\/\//i.test(baseUrl)) return null
  const base = new URL(baseUrl)
  if (base.username || base.password || base.search || base.hash) throw new Error('课程服务地址应为公开 HTTPS 地址')
  const prefix = base.href.replace(/\/+$/, '')
  const { schemaVersion, version, courses: rows } = snapshot ?? snapshotFromRepo()
  if (schemaVersion !== 1 || !Number.isSafeInteger(version) || !Array.isArray(rows)) {
    throw new Error('课程快照格式不匹配')
  }

  // Snapshot v1 positions follow exportSnapshot(). Mirror activeCourseRows:
  // keep the newest window, then present it in increasing sync_version order.
  const active = rows.map(([id, , , , payload_json, , sync_version, published_at]) =>
    ({ id, payload_json, sync_version, published_at }))
    .sort((a, b) => a.sync_version - b.sync_version)
    .slice(-config.activeCourseLimit)
  const courses = active.map(row => {
    const course = decorateCourse(row, prefix)
    const { id, verification, audio } = course
    if (id !== row.id || verification?.status !== 'metadata_verified'
      || !['morning', 'evening'].every(session => audio[session] === `${prefix}/audio/${id}-${session}.m4a`)) {
      throw new Error(`课程身份、核验状态或音频地址异常：${row.id}`)
    }
    // Allow-list client fields so future server-only additions stay off-device.
    const { week, day, track, trackName, title, difficulty, morning, evening,
      recallQuestion, takeaway, summary, reviewOffsets, syncVersion, publishedAt } = course
    const { status, scope, confidence, note } = verification
    // The v3 publication gate requires both complete voice pairs. Retain
    // those URLs in the offline catalog too so cold CloudBase instances
    // agree on the selected voice for every part of a file.
    const deepAudio = prefix === 'https://ruxin-han.github.io/ridelearn' ? {
      morning: prefix + '/deep/audio/' + id + '-morning.m4a',
      evening: prefix + '/deep/audio/' + id + '-evening.m4a'
    } : undefined
    return {
      id, week, day, track, trackName, title, difficulty, morning, evening,
      recallQuestion, takeaway, summary, reviewOffsets, syncVersion, publishedAt,
      remote: true, audio, ...(deepAudio ? { deepAudio } : {}), verification: { status, scope, confidence, note },
      sources: course.sources.map(({ name, url, role }) => ({ name, url, role }))
    }
  })
  return { version, courses, activeIds: courses.map(course => course.id) }
}
