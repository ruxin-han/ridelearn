import { createServer } from 'node:http'
import { config } from './config.mjs'
import { currentVersion, openDatabase } from './db.mjs'
import { runPipeline } from './pipeline/run.mjs'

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
    if (request.method === 'GET' && url.pathname === '/health') {
      const db = openDatabase(config.dbPath)
      const body = { ok: true, version: currentVersion(db), time: new Date().toISOString() }
      db.close()
      return json(response, 200, body, cors)
    }
    if (request.method === 'GET' && url.pathname === '/v1/sync') {
      const after = Math.max(0, Number(url.searchParams.get('after') || 0))
      const db = openDatabase(config.dbPath)
      const version = currentVersion(db)
      const courses = db.prepare('SELECT payload_json, sync_version, published_at FROM courses WHERE sync_version > ? ORDER BY sync_version').all(after)
        .map(row => ({ ...JSON.parse(row.payload_json), syncVersion: row.sync_version, publishedAt: row.published_at }))
      db.close()
      return json(response, 200, { version, courses, deletedIds: [], generatedAt: new Date().toISOString() }, { ...cors, ETag: `"${version}"` })
    }
    if (request.method === 'POST' && url.pathname === '/v1/admin/refresh') {
      if (!config.adminToken || request.headers.authorization !== `Bearer ${config.adminToken}`) return json(response, 401, { error: 'unauthorized' }, cors)
      try { return json(response, 200, await runPipeline(), cors) }
      catch (error) { return json(response, 502, { error: 'refresh_failed', detail: String(error) }, cors) }
    }
    return json(response, 404, { error: 'not_found' }, cors)
  })
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const refresh = async () => {
    try { console.log('Knowledge refresh:', await runPipeline()) }
    catch (error) { console.error('Knowledge refresh failed:', error) }
  }
  if (config.autoRefresh) {
    void refresh()
    setInterval(refresh, config.refreshHours * 60 * 60 * 1000).unref()
  }
  createApiServer().listen(config.port, '0.0.0.0', () => console.log(`RideLearn knowledge API listening on http://0.0.0.0:${config.port}`))
}
