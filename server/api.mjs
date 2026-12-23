import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { config } from './config.mjs'
import { currentVersion, openDatabase } from './db.mjs'
import { refreshAll } from './refresh-all.mjs'
import { syncPayload } from './catalog.mjs'
import { importSnapshot } from './snapshot.mjs'
import { uploadWechat as defaultUploadWechat, UploadError } from './wechat/upload.mjs'

function json(response, status, body, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  response.end(status === 204 ? '' : JSON.stringify(body))
}

function corsHeaders(request) {
  const origin = request.headers.origin
  if (!origin || !config.allowedOrigins.includes(origin)) return {}
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' }
}

async function readUploadRequest(request) {
  const mediaType = request.headers['content-type']?.split(';')[0].trim().toLowerCase()
  if (mediaType !== 'application/json' || (request.headers['content-encoding'] || 'identity') !== 'identity') {
    throw new UploadError(415, 'unsupported_media_type')
  }
  const limit = 4096
  if (Number(request.headers['content-length']) > limit) throw new UploadError(413, 'body_too_large')
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw new UploadError(413, 'body_too_large')
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new UploadError(400, 'invalid_json')
  }
  if (!body || typeof body.version !== 'string' || typeof body.desc !== 'string' ||
      (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') ||
      Object.keys(body).some(key => !['version', 'desc', 'dryRun'].includes(key))) {
    throw new UploadError(400, 'invalid_upload_request')
  }
  return body
}

export function createApiServer({ uploadWechat = defaultUploadWechat } = {}) {
  return createServer(async (request, response) => {
    const cors = corsHeaders(request)
    if (request.method === 'OPTIONS') return json(response, 204, {}, { ...cors, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' })
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`)
    if (request.method === 'GET' && url.pathname.startsWith('/audio/')) {
      const file = resolve(config.publicDir, 'audio', basename(url.pathname))
      if (!existsSync(file)) return json(response, 404, { error: 'audio_not_found' }, cors)
      response.writeHead(200, { ...cors, 'Content-Type': 'audio/mp4', 'Cache-Control': 'public, max-age=604800, immutable' })
      return createReadStream(file).pipe(response)
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      const db = openDatabase(config.dbPath)
      await importSnapshot(db, config.snapshotPath)
      const body = { ok: true, version: currentVersion(db), time: new Date().toISOString() }
      db.close()
      return json(response, 200, body, cors)
    }
    if (request.method === 'GET' && url.pathname === '/v1/sync') {
      const after = Math.max(0, Number(url.searchParams.get('after') || 0))
      const db = openDatabase(config.dbPath)
      await importSnapshot(db, config.snapshotPath)
      const forwarded = String(request.headers['x-forwarded-proto'] || '').split(',')[0]
      const protocol = forwarded || 'http'
      const publicBaseUrl = config.publicBaseUrl || `${protocol}://${request.headers.host}`
      const body = syncPayload(db, { after, publicBaseUrl })
      db.close()
      return json(response, 200, body, { ...cors, ETag: `"${body.version}"` })
    }
    if (request.method === 'POST' && url.pathname === '/v1/admin/wechat/upload') {
      const token = config.wechatUploadToken
      if (token.length < 32 || token === config.adminToken) return json(response, 503, { error: 'upload_disabled' }, cors)
      const expected = Buffer.from(`Bearer ${token}`)
      const actual = Buffer.from(request.headers.authorization || '')
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        return json(response, 401, { error: 'unauthorized' }, cors)
      }
      if (url.search) return json(response, 400, { error: 'invalid_upload_request' }, cors)
      try {
        const payload = await readUploadRequest(request)
        return json(response, 200, await uploadWechat(payload), cors)
      } catch (error) {
        if (error instanceof UploadError) return json(response, error.status, { error: error.code }, cors)
        return json(response, 502, { error: 'upload_failed' }, cors)
      }
    }
    if (request.method === 'POST' && url.pathname === '/v1/admin/refresh') {
      if (!config.adminToken || request.headers.authorization !== `Bearer ${config.adminToken}`) return json(response, 401, { error: 'unauthorized' }, cors)
      try { return json(response, 200, await refreshAll(), cors) }
      catch (error) { return json(response, 502, { error: 'refresh_failed', detail: String(error) }, cors) }
    }
    return json(response, 404, { error: 'not_found' }, cors)
  })
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const refresh = async () => {
    try { console.log('Knowledge refresh:', await refreshAll()) }
    catch (error) { console.error('Knowledge refresh failed:', error) }
  }
  if (config.autoRefresh) {
    void refresh()
    setInterval(refresh, config.refreshHours * 60 * 60 * 1000).unref()
  }
  createApiServer().listen(config.port, '0.0.0.0', () => console.log(`RideLearn knowledge API listening on http://0.0.0.0:${config.port}`))
}
