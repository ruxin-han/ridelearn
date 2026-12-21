// node --test scripts/test-wechat-function.mjs
// Test the deployable source with isolated in-memory files, HTTPS and clock.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import zlib from 'node:zlib'

const script = new Script(readFileSync(new URL('../cloudfunctions/ridelearnCourses/index.js', import.meta.url), 'utf8'),
  { filename: 'ridelearnCourses/index.js' })
const origin = 'https://ruxin-han.github.io/ridelearn'
const syncUrl = origin + '/v1/sync.json'
const root = '/cloud/ridelearnCourses'
const first = 'remote-0123456789abcdef'
const second = 'remote-fedcba9876543210'
const track = (id, session) => '/audio/' + id + '-' + session + '.m4a'
const localFile = (id, session) => root + '/' + id + '-' + session + '.m4a'

function catalog(version = 1, id = first) {
  const audio = { morning: origin + track(id, 'morning'), evening: origin + track(id, 'evening') }
  return {
    version, activeIds: [id],
    courses: [{
      id, title: '示例课', remote: true, syncVersion: version,
      morning: ['3 分钟：预测'], evening: ['5 分钟：复述'],
      verification: { status: 'metadata_verified' }, audio, audioPath: {}, audioScript: {}
    }]
  }
}

function withDeep(version = 1, id = first) {
  const data = catalog(version, id)
  data.courses[0].deepAudio = {
    morning: origin + '/deep' + track(id, 'morning'),
    evening: origin + '/deep' + track(id, 'evening')
  }
  return data
}

// Model MP4 box boundaries, without relying on a real or playable recording.
function box(type, bytes) {
  const out = Buffer.alloc(bytes.length + 8)
  out.writeUInt32BE(out.length)
  out.write(type, 4, 'latin1')
  bytes.copy(out, 8)
  return out
}
const audio = Buffer.concat([
  box('ftyp', Buffer.from('M4A ')), box('moov', Buffer.alloc(8)), box('mdat', Buffer.alloc(128 * 1024, 7))
])

function harness({ release, files = {}, replies = [] } = {}) {
  const requests = [], reads = []
  const timers = new Set()
  let now = 1_000_000
  const fs = {
    existsSync(path) {
      return path === root + '/release.json' ? !!release : Object.hasOwn(files, path)
    },
    promises: { async readFile(path) { reads.push(path); return files[path] } }
  }
  const https = {
    Agent: class {},
    get(url, options, callback) {
      const reply = replies[requests.length]
      requests.push({ url, headers: { ...options.headers } })
      const req = new EventEmitter()
      req.destroy = error => { req.emit('error', error); req.emit('close') }
      queueMicrotask(() => {
        if (!reply) return req.destroy(new Error('offline'))
        if (reply.stall) {
          assert.equal(timers.size, 1)
          const [timer] = timers
          now += timer.delay
          return timer.fn()
        }
        const response = new EventEmitter()
        response.statusCode = reply.status ?? 200
        response.headers = reply.headers ?? {}
        response.destroy = error => {
          response.destroyed = true
          if (error) response.emit('error', error)
        }
        callback(response)
        for (const bytes of reply.chunks ?? [reply.body]) {
          if (response.destroyed) break
          response.emit('data', bytes)
        }
        if (!response.destroyed) response.emit('end')
        req.emit('close')
      })
      return req
    }
  }
  const api = {}
  const modules = { https, fs, zlib, './release.json': release }
  script.runInNewContext({
    exports: api, __dirname: root, Buffer,
    require(name) { assert(Object.hasOwn(modules, name)); return modules[name] },
    Date: { now: () => now },
    setTimeout(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer },
    clearTimeout(timer) { timers.delete(timer) }
  })
  return {
    main: api.main, sync: () => api.main({ action: 'sync' }), reads, requests, timers,
    advance(ms) { now += ms }, now: () => now
  }
}

const json = data => ({ body: Buffer.from(JSON.stringify(data)) })

test('sync uses a fixed origin, validates gzip, strips scripts, and refreshes after five minutes', async () => {
  const compressed = zlib.gzipSync(json(catalog()).body)
  const h = harness({ replies: [
    { headers: { 'content-encoding': 'gzip' }, chunks: [compressed.subarray(0, 12), compressed.subarray(12)] },
    json(catalog(2, second))
  ] })
  const result = await h.main({ action: 'sync', url: 'https://example.test', token: 'not-forwarded' })
  const course = result.courses[0]
  assert.equal(course.id, first)
  assert.equal(course.audio.morning, origin + track(first, 'morning'))
  assert(!('audioPath' in course || 'audioScript' in course))
  h.advance(299_999)
  assert.equal((await h.sync()).version, 1)
  assert.deepEqual(h.requests, [{ url: syncUrl, headers: { 'Accept-Encoding': 'gzip' } }])
  h.advance(2)
  assert.equal((await h.sync()).version, 2)
  assert.equal(h.requests.length, 2)
  assert.equal(h.timers.size, 0)
})

for (const [reason, reply] of [
  ['offline', null], ['slow publisher', { stall: true }], ['older publisher', json(catalog(1))],
  ['failed upstream', { status: 503 }], ['invalid JSON', { body: Buffer.from('<html>') }]
]) {
  test(reason + ' serves the verified release and retries after one minute', async () => {
    const h = harness({ release: catalog(2), replies: [reply, json(catalog(3, second))] })
    const start = h.now()
    const fallback = await h.sync()
    assert.equal(fallback.version, 2)
    assert.equal(fallback.lastKnown, true)
    if (reply?.stall) assert(h.now() > start && h.now() - start < 3000)
    h.advance(59_999)
    assert.equal((await h.sync()).version, 2)
    assert.equal(h.requests.length, 1)
    h.advance(2)
    const current = await h.sync()
    assert.equal(current.version, 3)
    assert(!current.lastKnown)
    assert.equal(h.requests.length, 2)
    assert.equal(h.timers.size, 0)
  })
}

test('an outage after a successful refresh retains the newer catalog', async () => {
  const h = harness({ release: catalog(), replies: [json(catalog(2, second))] })
  await h.sync()
  h.advance(300_001)
  const data = await h.sync()
  assert.equal(data.version, 2)
  assert.equal(data.courses[0].id, second)
  assert.equal(data.lastKnown, true)
})

test('malformed, duplicate, unverified or mismatched records never become the active catalog', async () => {
  for (const corrupt of [
    data => { data.version = 0 },
    data => { data.activeIds = [] },
    data => { data.activeIds = [second] },
    data => { data.activeIds.push(second); data.courses.push(data.courses[0]) },
    data => { data.courses[0].verification.status = 'pending' },
    data => { data.courses[0].audio.morning = origin + track(second, 'morning') },
    data => { data.courses[0].audio.evening = 'https://example.test' + track(first, 'evening') }
  ]) {
    const data = catalog()
    corrupt(data)
    await assert.rejects(harness({ replies: [json(data)] }).sync())
    assert.throws(() => harness({ release: data }))
  }
})

test('HTTP redirects, oversized bodies and inflated gzip catalogs are rejected without a release', async () => {
  const bytes = json(catalog()).body
  const oversized = Buffer.concat([bytes, Buffer.alloc(768 * 1024, 32)])
  for (const reply of [
    { status: 302, headers: { location: 'https://example.test/redirect' } },
    { headers: { 'content-length': oversized.length }, body: bytes },
    { chunks: [bytes, oversized] },
    { headers: { 'content-encoding': 'gzip' }, body: zlib.gzipSync(oversized) }
  ]) {
    const h = harness({ replies: [reply] })
    await assert.rejects(h.sync())
    assert.deepEqual(h.requests.map(r => r.url), [syncUrl])
    assert.equal(h.timers.size, 0)
  }
})

test('invalid actions, course identifiers and sessions are rejected before any read', async () => {
  const h = harness({ release: catalog() })
  const valid = { action: 'audio', id: first, session: 'morning' }
  for (const event of [
    undefined, null, {}, { ...valid, action: 'other' }, { ...valid, id: [first] },
    { ...valid, id: first.toUpperCase() }, { ...valid, id: first + '/extra' },
    { ...valid, session: 'afternoon' }, { ...valid, session: ['morning'] }, { ...valid, session: null },
    { ...valid, voice: ['deep'] }, { ...valid, voice: '../deep' }, { ...valid, voice: 'https://example.test' }
  ]) await assert.rejects(h.main(event))
  assert.deepEqual(h.requests, [])
  assert.deepEqual(h.reads, [])
})

test('an unknown course cannot use a packaged file or cause an audio fetch', async () => {
  const h = harness({ release: catalog(), files: { [localFile(second, 'morning')]: audio } })
  await assert.rejects(h.main({ action: 'audio', id: second, session: 'morning' }))
  assert.deepEqual(h.requests.map(r => r.url), [syncUrl])
  assert.deepEqual(h.reads, [])
})

test('a newer catalog retires an old course even when its packaged file still exists', async () => {
  const h = harness({
    release: catalog(), files: { [localFile(first, 'morning')]: audio }, replies: [json(catalog(2, second))]
  })
  assert.equal((await h.sync()).version, 2)
  await assert.rejects(h.main({ action: 'audio', id: first, session: 'morning' }))
  assert.deepEqual(h.reads, [])
  assert.deepEqual(h.requests.map(r => r.url), [syncUrl])
})

for (const session of ['morning', 'evening']) {
  test(session + ' audio has the exact requested identity and bytes, locally and on the network', async () => {
    const path = track(first, session)
    for (const local of [true, false]) {
      const h = local
        ? harness({ release: catalog(), files: { [localFile(first, session)]: audio } })
        : harness({ replies: [json(catalog()), { body: audio }] })
      const result = await h.main({ action: 'audio', id: first, session, url: 'https://example.test/other' })
      assert.equal(result.id, first)
      assert.equal(result.session, session)
      assert.equal(result.bytes, audio.length)
      assert.deepEqual(Buffer.from(result.base64, 'base64'), audio)
      assert.deepEqual(h.reads, local ? [localFile(first, session)] : [])
      assert.deepEqual(h.requests.map(r => r.url), local ? [] : [syncUrl, origin + path])
      assert.equal(h.timers.size, 0)
    }
  })
}

test('short audio, non-media responses and oversized files cannot be returned as successful audio', async () => {
  for (const body of [audio.subarray(0, 100), Buffer.alloc(audio.length), Buffer.concat([audio, Buffer.alloc(1024 * 1024)])]) {
    for (const h of [
      harness({ replies: [json(catalog()), { body }] }),
      harness({ release: catalog(), files: { [localFile(first, 'evening')]: body } })
    ]) {
      await assert.rejects(h.main({ action: 'audio', id: first, session: 'evening' }))
      assert.equal(h.timers.size, 0)
    }
  }
})

test('only a published pair enables male narration, with a fixed origin and matching session', async () => {
  for (const session of ['morning', 'evening']) {
    const h = harness({
      release: catalog(), files: { [localFile(first, session)]: audio },
      replies: [json(withDeep()), { body: audio }]
    })
    const request = { action: 'audio', id: first, session, url: 'https://example.test/fake' }
    const result = await h.main({ ...request, voice: 'deep' })
    assert.equal(result.voice, 'deep')
    assert.equal(result.session, session)
    assert.deepEqual(Buffer.from(result.base64, 'base64'), audio)
    assert.deepEqual(h.reads, [])
    assert.equal((await h.sync()).courses[0].deepAudio[session], origin + '/deep' + track(first, session))
    assert(!('voice' in await h.main(request)))
    assert.deepEqual(h.reads, [localFile(first, session)])
    assert.deepEqual(h.requests.map(r => r.url), [syncUrl, origin + '/deep' + track(first, session)])
  }
})

const deepRequest = { action: 'audio', voice: 'deep', id: first, session: 'morning' }
test('missing, foreign, cross-course or partial pairs keep originals and never trigger a male fetch', async () => {
  for (const invalid of [undefined, 'https://example.test/fake', origin + '/deep' + track(second, 'morning'),
    origin + '/deep' + track(first, 'evening'), origin + '/deep' + track(first, 'morning') + '?key=test']) {
    const data = withDeep()
    data.courses[0].deepAudio.morning = invalid
    const h = harness({ replies: [json(data), { body: audio }] })
    assert(!('deepAudio' in (await h.sync()).courses[0]))
    assert(!('voice' in await h.main(deepRequest)))
    assert.deepEqual(h.requests.map(r => r.url), [syncUrl, origin + track(first, 'morning')])
  }
})

test('a retired course cannot use a male URL or its original packaged recording', async () => {
  const h = harness({
    release: withDeep(), files: { [localFile(first, 'morning')]: audio }, replies: [json(withDeep(2, second))]
  })
  await assert.rejects(h.main(deepRequest), /no longer available/)
  assert.deepEqual(h.requests.map(r => r.url), [syncUrl])
  assert.deepEqual(h.reads, [])
})

test('bad or slow male audio falls back within the deadline to packaged or online original audio', async () => {
  for (const failure of [{ stall: true }, { status: 404 }, { status: 302 }, { body: Buffer.alloc(audio.length) },
    { body: audio.subarray(0, audio.length - 1) }, { body: Buffer.alloc(1024 * 1024 + 1) }]) {
    for (const local of [true, false]) {
      const h = harness({
        ...(local ? { release: catalog(), files: { [localFile(first, 'morning')]: audio } } : {}),
        replies: [json(withDeep()), failure, { body: audio }]
      })
      const start = h.now()
      const result = await h.main(deepRequest)
      assert(!('voice' in result))
      assert.deepEqual(Buffer.from(result.base64, 'base64'), audio)
      assert(h.now() - start < 1900)
      assert.equal(h.timers.size, 0)
      const expected = [syncUrl, origin + '/deep' + track(first, 'morning')]
      if (!local) expected.push(origin + track(first, 'morning'))
      assert.deepEqual(h.requests.map(r => r.url), expected)
    }
  }
})

const partBytes = 576 * 1024
const largeAudio = Buffer.concat([
  box('ftyp', Buffer.from('M4A ')), box('moov', Buffer.alloc(8)),
  box('mdat', Buffer.alloc(2 * partBytes + 111, 12))
])
const firstPart = { action: 'audioPart', id: 'day-1', session: 'morning', part: 0 }
function rangeReply(data, part) {
  const start = part * partBytes
  const end = Math.min(start + partBytes, data.length)
  return {
    status: 206, body: data.subarray(start, end),
    headers: { 'content-range': 'bytes ' + start + '-' + (end - 1) + '/' + data.length, etag: '"media-v3"' }
  }
}

test('bounded audio parts use the matching built-in week and voice and reconstruct the exact file', async () => {
  for (const day of [1, 7, 8, 14, 15, 21, 22, 28]) {
    for (const deep of [false, true]) {
      const id = 'day-' + day
      const request = { ...firstPart, id, ...(deep ? { voice: 'deep' } : {}) }
      const folder = deep ? 'voice-' + Math.ceil(day / 14) : 'week-' + Math.ceil(day / 7)
      const h = harness({ replies: [0, 1, 2].map(index => rangeReply(largeAudio, index)) })
      const chunks = []
      for (let part = 0; part < 3; part++) {
        const result = await h.main({ ...request, part, url: 'https://example.test/other' })
        assert.equal(result.part, part)
        assert.equal(result.id, id)
        assert.equal(result.session, 'morning')
        assert.equal(result.voice, request.voice)
        assert.equal(result.total, largeAudio.length)
        assert.equal(result.revision, '"media-v3"')
        assert(result.base64.length <= 768 * 1024)
        assert.equal(h.requests[part].url, origin + '/' + folder + '/static' + track(id, 'morning') + '?v=3')
        assert.equal(h.requests[part].headers.Range, 'bytes=' + part * partBytes + '-' + ((part + 1) * partBytes - 1))
        assert.equal(h.requests[part].headers['Accept-Encoding'], 'identity')
        chunks.push(result.base64)
      }
      assert.deepEqual(Buffer.from(chunks.join(''), 'base64'), largeAudio)
      assert.equal(h.timers.size, 0)
    }
  }
})

test('updated course requests use approved current sources, including caches that ignore Range', async () => {
  for (const deep of [true, false]) {
    const h = harness({ replies: [json(deep ? withDeep() : catalog()), { body: largeAudio, headers: { etag: 'v' } }] })
    const result = await h.main({ ...firstPart, id: first, session: 'evening', part: 2, voice: 'deep' })
    assert.equal(result.voice, deep ? 'deep' : undefined)
    assert.equal(result.total, largeAudio.length)
    assert.deepEqual(Buffer.from(result.base64, 'base64'), largeAudio.subarray(2 * partBytes))
    assert.deepEqual(h.requests.map(r => r.url), [syncUrl, origin + (deep ? '/deep' : '') + track(first, 'evening') + '?v=3'])
  }
  const retired = harness({ release: catalog(1), replies: [json(catalog(2, second))] })
  await assert.rejects(retired.main({ ...firstPart, id: first }))
  assert.deepEqual(retired.requests.map(r => r.url), [syncUrl])
})

test('part requests reject wrong identities, path fragments and invalid indexes before network activity', async () => {
  const h = harness()
  for (const patch of [
    { id: 'day-0' }, { id: 'day-29' }, { id: 'day-01' }, { id: 'day-2/../day-1' }, { id: ['day-1'] },
    { part: undefined }, { part: '1' }, { part: -1 }, { part: 11 }, { part: 0.5 },
    { voice: 'other' }, { session: 'other' }
  ]) await assert.rejects(h.main({ ...firstPart, ...patch }))
  assert.deepEqual(h.requests, [])
})

test('part requests reject partial or incorrect ranges, missing validators, redirects and excessive sizes', async () => {
  const valid = rangeReply(largeAudio, 0)
  for (const reply of [
    { ...valid, body: valid.body.subarray(0, -1) },
    { ...valid, body: Buffer.alloc(partBytes) },
    { ...valid, headers: { ...valid.headers, etag: '' } },
    { ...valid, headers: { ...valid.headers, 'content-encoding': 'gzip' } },
    { ...valid, headers: { ...valid.headers, 'content-range': 'bytes 0-589823/6291457' } },
    { ...valid, headers: { ...valid.headers, 'content-range': 'bytes 1-589824/1500000' } },
    { ...valid, body: largeAudio, status: 206 },
    { status: 302, headers: { location: 'https://example.test/track' } },
    { body: largeAudio.subarray(0, -1), headers: { etag: 'incomplete' } },
    { stall: true }
  ]) {
    const h = harness({ replies: [reply] })
    await assert.rejects(h.main(firstPart))
    assert.equal(h.requests.length, 1)
    assert.equal(h.timers.size, 0)
  }
})
