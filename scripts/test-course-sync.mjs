// Run with node --test scripts/test-course-sync.mjs. No network or device needed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const base = 'https://ruxin-han.github.io/ridelearn'
const courseKey = 'ridelearn-remote-courses'
const versionKey = 'ridelearn-knowledge-version'
const source = readFileSync(new URL('../src/services/courseSync.ts', import.meta.url), 'utf8')
  .replace(/\/\/ #ifndef MP-WEIXIN[\s\S]*?\/\/ #endif/g, '')
  .replaceAll('import.meta.env.VITE_KNOWLEDGE_API_BASE', JSON.stringify(base))
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
})
const service = new Script(outputText, { filename: 'services/courseSync.ts' })

function lesson(n) {
  const id = 'remote-' + n.toString(16).padStart(16, '0')
  return {
    id, syncVersion: n, remote: true, day: 0, week: 0, title: '课程 ' + n,
    track: 'english', trackName: '英语能力', difficulty: 'foundation',
    morning: ['3 分钟准备', '15 分钟精听', '8 分钟练习', '4 分钟总结'],
    evening: ['5 分钟回忆', '12 分钟输出', '8 分钟校准', '5 分钟复习'],
    recallQuestion: '你记住了什么？', takeaway: '复述并核对', summary: '练习复述',
    verification: { status: 'metadata_verified', scope: 'metadata', confidence: 1, note: '已核验' },
    sources: [{ name: '样例', url: 'https://example.test/source' }],
    audio: { morning: base + '/audio/' + id + '-morning.m4a', evening: base + '/audio/' + id + '-evening.m4a' }
  }
}

function catalog(version, ...numbers) {
  const courses = numbers.map(lesson)
  return { version, courses, activeIds: courses.map(c => c.id) }
}

function harness({ cloud = true, snapshot = catalog(2, 1, 2), cache, response } = {}) {
  const storage = new Map()
  const requests = []
  function save(data) {
    storage.set(courseKey, structuredClone(data.courses))
    storage.set(versionKey, data.version)
  }
  if (cache) save(cache)
  const uni = {
    getStorageSync: key => structuredClone(storage.get(key) ?? ''),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    request(options) {
      requests.push(options.url)
      if (response === undefined) options.fail({ errno: 600002, errMsg: 'request:fail url not in domain list' })
      else options.success({ statusCode: 200, data: response })
    }
  }
  const bridge = {
    cloudEnabled: () => cloud,
    async fetchCloudCatalog() {
      requests.push('cloud')
      if (response === undefined) throw new Error('cloud unavailable')
      return response
    }
  }
  const api = {}
  service.runInNewContext({
    exports: api, uni, wx: uni, __RIDELEARN_MP_CATALOG__: snapshot,
    setTimeout, clearTimeout, URL,
    require(name) {
      assert.equal(name, './wechatCloud')
      return bridge
    }
  })
  return { sync: api.syncRemoteCourses, requests, save, storage }
}

function expectCatalog(actual, source, expected) {
  assert.equal(actual.source, source)
  assert.equal(actual.version, expected.version)
  assert.deepEqual(Array.from(actual.courses, c => c.id), expected.activeIds)
  for (const [i, course] of actual.courses.entries()) {
    assert.equal(course.day, 29 + i)
    assert.equal(course.week, Math.ceil(course.day / 7))
    assert.equal(course.audio.morning, expected.courses[i].audio.morning)
    assert.equal(course.audio.evening, expected.courses[i].audio.evening)
  }
}

test('offline first launch uses the bundled catalog without retrying a blocked HTTP domain', async () => {
  const h = harness()
  expectCatalog(await h.sync(), 'snapshot', catalog(2, 1, 2))
  assert.deepEqual(h.requests, ['cloud'])
})

test('without cloud configuration a 600002 error falls back to the bundled catalog', async () => {
  const h = harness({ cloud: false })
  expectCatalog(await h.sync(), 'snapshot', catalog(2, 1, 2))
  assert.deepEqual(h.requests, [base + '/v1/sync.json'])
})

test('without cloud configuration the normal HTTPS sync endpoint remains usable', async () => {
  const response = catalog(3, 2, 3)
  const h = harness({ cloud: false, response })
  expectCatalog(await h.sync(), 'remote', response)
  assert.deepEqual(h.requests, [base + '/v1/sync.json'])
})

test('an unavailable cloud function keeps a newer cache and does not send an HTTP request', async () => {
  const cache = catalog(4, 3, 4)
  const h = harness({ cache })
  expectCatalog(await h.sync(), 'cache', cache)
  assert.deepEqual(h.requests, ['cloud'])
})

test('a warm cloud backup is explicitly identified as cached content', async () => {
  const response = { ...catalog(5, 4, 5), lastKnown: true }
  const h = harness({ response })
  expectCatalog(await h.sync(), 'cloud-cache', response)
  assert.equal(h.storage.get(versionKey), 5)
})

test('an app update with a newer bundled catalog supersedes an outdated cache', async () => {
  const h = harness({ cache: catalog(1, 1) })
  expectCatalog(await h.sync(), 'snapshot', catalog(2, 1, 2))
})

test('a fresh cloud catalog updates the cache and removes retired courses', async () => {
  const response = { ...catalog(5, 4, 5), deletedIds: [lesson(2).id] }
  const h = harness({ cache: catalog(4, 2, 3, 4), response })
  expectCatalog(await h.sync(), 'remote', response)
  assert.deepEqual(h.requests, ['cloud'])
  assert.equal(h.storage.get(versionKey), 5)
  assert.deepEqual(Array.from(h.storage.get(courseKey), c => c.id), response.activeIds)
})

test('a stale response cannot replace the bundled version', async () => {
  const h = harness({ response: catalog(1, 1) })
  expectCatalog(await h.sync(), 'snapshot', catalog(2, 1, 2))
})

test('a stale response cannot roll back a newer cache', async () => {
  const cache = catalog(5, 4, 5)
  const h = harness({ cache, response: catalog(3, 2, 3) })
  expectCatalog(await h.sync(), 'cache', cache)
  assert.equal(h.storage.get(versionKey), 5)
})

test('an older in-flight request cannot undo another successful sync', async () => {
  const pending = Promise.withResolvers()
  const h = harness({ response: pending.promise })
  const inFlight = h.sync()
  const newest = catalog(6, 5, 6)
  h.save(newest)
  pending.resolve(catalog(4, 3, 4))
  expectCatalog(await inFlight, 'cache', newest)
  assert.equal(h.storage.get(versionKey), 6)
  assert.deepEqual(Array.from(h.storage.get(courseKey), c => c.id), newest.activeIds)
})

for (const [name, response] of [
  ['null response', null],
  ['missing version', { courses: [lesson(4)] }],
  ['invalid version', { ...catalog(4, 4), version: 'invalid' }],
  ['missing course list', { version: 4 }],
  ['invalid course list', { version: 4, courses: 'invalid' }],
  ['incomplete lesson', { version: 4, courses: [{ id: lesson(4).id }] }]
]) {
  test(name + ' does not poison the last valid cache', async () => {
    const cache = catalog(3, 2, 3)
    const h = harness({ cache, response })
    expectCatalog(await h.sync(), 'cache', cache)
    assert.equal(h.storage.get(versionKey), 3)
    assert.deepEqual(h.storage.get(courseKey), cache.courses)
  })
}

test('an installation without any usable catalog remains on built-in lessons', async () => {
  const h = harness({ snapshot: null })
  expectCatalog(await h.sync(), 'builtin', catalog(0))
})
