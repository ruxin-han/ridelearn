// Run with node --test scripts/test-wechat-cloud-client.mjs. No device or network needed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/services/wechatCloud.ts', import.meta.url), 'utf8')
  .replace(/\/\/ #ifndef MP-WEIXIN[\s\S]*?\/\/ #endif/g, '')
  .replaceAll('import.meta.env.VITE_WECHAT_CLOUD_ENV', 'testEnv')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
})
const client = new Script(outputText, { filename: 'services/wechatCloud.ts' })
const id = 'remote-0123456789abcdef'
const url = 'https://ruxin-han.github.io/ridelearn/audio/' + id + '-morning.m4a'
const audio = { id, session: 'morning', bytes: 2048, base64: Buffer.alloc(2048, 7).toString('base64') }

function harness({ env = 'test-env', result = audio, writeError } = {}) {
  const api = {}, calls = [], init = [], writes = [], removed = [], timers = new Set()
  const fs = {
    writeFile({ filePath, data, encoding, success, fail }) {
      writes.push({ filePath, data, encoding })
      if (writeError) fail(writeError)
      else success()
    },
    unlink({ filePath }) { removed.push(filePath) }
  }
  const wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager: () => fs,
    cloud: {
      init(options) { init.push(structuredClone(options)) },
      async callFunction(options) {
        calls.push(structuredClone(options))
        return { result: await result }
      }
    }
  }
  client.runInNewContext({
    exports: api, wx, testEnv: env, Date: { now: () => 12345 },
    setTimeout(fn) { timers.add(fn); return fn },
    clearTimeout(timer) { timers.delete(timer) }
  })
  return { api, wx, init, calls, timers, writes, removed, fetch: () => api.fetchCloudAudio(url, 'morning') }
}

test('a missing environment or WeChat cloud API never triggers network access', async () => {
  const h = harness({ env: '' })
  assert.equal(h.api.cloudEnabled(), false)
  await assert.rejects(h.api.fetchCloudCatalog())
  assert.equal(h.calls.length, 0)
  const unavailable = harness()
  delete unavailable.wx.cloud
  await assert.rejects(unavailable.fetch())
  assert.equal(unavailable.writes.length, 0)
})

test('sync uses the selected environment once without sending learner data', async () => {
  const catalog = { version: 42, courses: [], activeIds: [] }
  const h = harness({ result: catalog })
  assert.equal(h.api.cloudEnabled(), true)
  for (let i = 0; i < 2; i++) assert.deepEqual(await h.api.fetchCloudCatalog(), catalog)
  assert.deepEqual(h.init, [{ env: 'test-env', traceUser: false }])
  assert.deepEqual(h.calls, Array(2).fill({ name: 'ridelearnCourses', data: { action: 'sync' } }))
  assert.equal(h.timers.size, 0)
})

test('matching audio is written to separate temporary files and each handle removes its own file', async () => {
  const h = harness()
  const [a, b] = await Promise.all([h.fetch(), h.fetch()])
  assert.deepEqual(h.calls, Array(2).fill({ name: 'ridelearnCourses', data: { action: 'audio', id, session: 'morning' } }))
  assert.notEqual(a.path, b.path)
  for (const [i, file] of [a, b].entries()) {
    assert.match(file.path, /^wxfile:\/\/usr\/ridelearn-[\d-]+\.m4a$/)
    assert.deepEqual(h.writes[i], { filePath: file.path, data: audio.base64, encoding: 'base64' })
  }
  assert.deepEqual(h.removed, [])
  b.remove()
  a.remove()
  assert.deepEqual(h.removed, [b.path, a.path])
  assert.equal(h.timers.size, 0)
})

test('invalid input is rejected before calling cloud; mismatched responses never reach storage', async () => {
  const h = harness()
  await assert.rejects(h.api.fetchCloudAudio(url, 'evening'))
  await assert.rejects(h.api.fetchCloudAudio(url.replace(id, 'unknown'), 'morning'))
  assert.equal(h.calls.length, 0)
  for (const patch of [{ id: 'other' }, { session: 'evening' }, { bytes: 0 }, { bytes: 2 ** 21 }, { base64: 'short' }]) {
    const bad = harness({ result: { ...audio, ...patch } })
    await assert.rejects(bad.fetch())
    assert.equal(bad.writes.length, 0)
  }
})

test('a write failure cleans up the partially written file', async () => {
  const h = harness({ writeError: new Error('quota exceeded') })
  await assert.rejects(h.fetch(), /quota exceeded/)
  assert.deepEqual(h.removed, [h.writes[0].filePath])
})

test('the male path requests a voice without sending a URL and accepts old cloud responses', async () => {
  const deepUrl = url.replace('/audio/', '/deep/audio/')
  for (const result of [audio, { ...audio, voice: 'deep' }]) {
    const h = harness({ result })
    const file = await h.api.fetchCloudAudio(deepUrl, 'morning')
    assert.deepEqual(h.calls, [{
      name: 'ridelearnCourses', data: { action: 'audio', id, session: 'morning', voice: 'deep' }
    }])
    assert.equal(file.voice, result.voice)
    assert.equal('voice' in file, 'voice' in result)
    file.remove()
    assert.deepEqual(h.removed, [file.path])
    assert(!('voice' in await h.fetch()))
    assert.deepEqual(h.calls[1].data, { action: 'audio', id, session: 'morning' })
  }
})

test('a cloud failure or timeout clears its timer and ignores late audio', async () => {
  const failed = harness({ result: Promise.reject(new Error('offline')) })
  await assert.rejects(failed.fetch(), /offline/)
  assert.equal(failed.timers.size, 0)
  const deferred = Promise.withResolvers()
  const h = harness({ result: deferred.promise })
  const pending = h.fetch()
  for (const expire of h.timers) expire()
  await assert.rejects(pending, /超时/)
  deferred.resolve(audio)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.timers.size, 0)
  assert.equal(h.writes.length, 0)
})
