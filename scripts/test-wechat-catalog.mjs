import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { config } from '../server/config.mjs'
import { wechatCatalog } from './wechat-catalog.mjs'

const host = 'https://example.test/ridelearn'
const snapshot = JSON.parse(readFileSync(new URL('../server/data/knowledge-snapshot.json', import.meta.url)))

test('WeChat ships only the latest active window, in public catalog order', () => {
  const catalog = wechatCatalog(host + '/', { ...snapshot, courses: [...snapshot.courses].reverse() })
  const active = snapshot.courses.slice(-config.activeCourseLimit)
  assert.equal(catalog.version, snapshot.version)
  assert.deepEqual(catalog.activeIds, active.map(row => row[0]))
  assert.deepEqual(catalog.courses.map(c => c.id), catalog.activeIds)
  assert(Buffer.byteLength(JSON.stringify(catalog)) < 300_000)
  for (const [index, course] of catalog.courses.entries()) {
    const [id, , , , payload, , syncVersion, publishedAt] = active[index]
    const original = JSON.parse(payload)
    assert.equal(course.syncVersion, syncVersion)
    assert.equal(course.publishedAt, publishedAt)
    for (const session of ['morning', 'evening']) {
      assert.equal(course.audio[session], host + '/' + original.audioPath[session])
      assert.deepEqual(course[session], original[session])
    }
    assert.equal(course.id, id)
    assert.equal(course.remote, true)
    assert.equal(course.difficulty, original.difficulty)
    assert.equal(course.verification.note, original.verification.note)
    assert.equal(course.summary, original.summary)
    assert.equal(course.sources.length, original.sources.length)
    assert(!('audioScript' in course || 'audioPath' in course))
  }
})

test('build excludes raw knowledge, server-only fields and source metadata', () => {
  const row = [...snapshot.courses.at(-1)]
  const course = JSON.parse(row[4])
  course.extra = course.verification.extra = course.sources[0].extra = 'server-only'
  row[4] = JSON.stringify(course)
  const catalog = wechatCatalog(host, { ...snapshot, courses: [row], knowledge: ['server-only'] })
  assert(!JSON.stringify(catalog).includes('server-only'))
})

test('the package cannot embed invalid endpoints, unverified lessons or unrelated audio', () => {
  assert.equal(wechatCatalog(''), null)
  assert.equal(wechatCatalog('http://localhost:8787'), null)
  assert.throws(() => wechatCatalog(host + '?query=excluded'), /HTTPS/)
  const row = [...snapshot.courses.at(-1)]
  const data = { ...snapshot, courses: [row] }
  const course = JSON.parse(row[4])
  row[4] = JSON.stringify({ ...course, verification: { status: 'pending' } })
  assert.throws(() => wechatCatalog(host, data), /核验/)
  row[4] = JSON.stringify({ ...course, audioPath: { morning: 'audio/wrong.m4a' } })
  assert.throws(() => wechatCatalog(host, data), /音频/)
})

test('published v3 catalog and cold cloud instances agree on every male recording path', () => {
  const origin = 'https://ruxin-han.github.io/ridelearn'
  const packaged = wechatCatalog(origin + '/', snapshot)
  for (const { id, audio, deepAudio } of packaged.courses) {
    for (const session of ['morning', 'evening']) {
      assert.equal(deepAudio[session], origin + '/deep/audio/' + id + '-' + session + '.m4a')
      assert.equal(deepAudio[session], audio[session].replace('/audio/', '/deep/audio/'))
    }
  }
  assert(wechatCatalog(host, snapshot).courses.every(item => !item.deepAudio))
})
