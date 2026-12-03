import { createServer } from 'node:http'
import { createReadStream, existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { config } from './config.mjs'
import { currentVersion, openDatabase } from './db.mjs'
import { refreshAll } from './refresh-all.mjs'
import { syncPayload } from './catalog.mjs'
import { importSnapshot } from './snapshot.mjs'

function json(response, status, body, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  response.end(status === 204 ? '' : JSON.stringify(body))
}

function corsHeaders(request) {
  const origin = request.headers.origin
  if (!origin || !config.allowedOrigins.includes(origin)) return {}
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' }
}

export function createApiServer() {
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
