import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createApiServer } from '../api.mjs'
import { config } from '../config.mjs'
import { UploadError } from '../wechat/upload.mjs'

const token = 'u'.repeat(40)
const refreshToken = 'r'.repeat(40)
const release = { version: '1.6.0', desc: '更新课程音频' }

async function start(t, uploadWechat) {
  const { adminToken, wechatUploadToken } = config
  config.adminToken = refreshToken
  config.wechatUploadToken = token
  const server = createApiServer({ uploadWechat })
  t.after(async () => {
    Object.assign(config, { adminToken, wechatUploadToken })
    await new Promise(resolve => server.close(resolve))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/v1/admin/wechat/upload`
  return async ({ bearer = token, body = JSON.stringify(release), type = 'application/json', query = '' } = {}) => {
    const headers = { 'Content-Type': type }
    if (bearer) headers.Authorization = 'Bearer ' + bearer
    const response = await fetch(url + query, { method: 'POST', headers, body, duplex: 'half' })
    return [response.status, await response.json()]
  }
}

test('upload is opt-in and accepts only a dedicated bearer token', async t => {
  const upload = t.mock.fn()
  const post = await start(t, upload)
  for (const value of ['', 'u'.repeat(31), refreshToken]) {
    config.wechatUploadToken = value
    assert.deepEqual(await post({ bearer: value }), [503, { error: 'upload_disabled' }])
  }
  config.wechatUploadToken = token
  for (const bearer of ['', 'short', refreshToken, 'v'.repeat(token.length)]) {
    assert.deepEqual(await post({ bearer, body: '{' }), [401, { error: 'unauthorized' }])
  }
  assert.equal(upload.mock.callCount(), 0)
})

test('only accepts bounded JSON and rejects hidden controls before calling the uploader', async t => {
  const upload = t.mock.fn()
  const post = await start(t, upload)
  assert.equal((await post({ type: 'text/plain' }))[0], 415)
  assert.equal((await post({ query: '?dryRun=true' }))[0], 400)
  assert.deepEqual(await post({ body: '{' }), [400, { error: 'invalid_json' }])
  for (const value of [null, [], {}, { version: '1.6.0' }, { ...release, project: '/tmp' },
    { ...release, desc: [] }, { ...release, dryRun: 'true' }, { ...release, token: 'secret' }]) {
    assert.deepEqual(await post({ body: JSON.stringify(value) }), [400, { error: 'invalid_upload_request' }])
  }
  async function *chunked() {
    yield Buffer.alloc(2048)
    yield Buffer.alloc(2049)
  }
  for (const body of ['中'.repeat(1500), chunked()]) {
    assert.deepEqual(await post({ body }), [413, { error: 'body_too_large' }])
  }
  assert.equal(upload.mock.callCount(), 0)
})

test('posts the release or a dry run and returns its receipt', async t => {
  const upload = t.mock.fn(async input => ({ ok: true, dryRun: input.dryRun ?? false }))
  const post = await start(t, upload)
  const preview = { ...release, dryRun: true }
  assert.deepEqual(await post({ body: JSON.stringify(preview), type: 'application/json; charset=utf-8' }),
    [200, { ok: true, dryRun: true }])
  assert.deepEqual(await post(), [200, { ok: true, dryRun: false }])
  assert.deepEqual(upload.mock.calls.map(call => call.arguments), [[preview], [release]])
})

test('uses safe upload error codes and hides unexpected error details', async t => {
  const post = await start(t, async payload => {
    if (payload.dryRun) throw new UploadError(409, 'upload_in_progress')
    throw new Error('private/key ' + token)
  })
  assert.deepEqual(await post({ body: JSON.stringify({ ...release, dryRun: true }) }),
    [409, { error: 'upload_in_progress' }])
  assert.deepEqual(await post(), [502, { error: 'upload_failed' }])
})
