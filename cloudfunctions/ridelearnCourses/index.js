'use strict'

const https = require('https')
const fs = require('fs')
const zlib = require('zlib')
const agent = new https.Agent({ keepAlive: true, maxSockets: 4 })
const origin = 'https://ruxin-han.github.io/ridelearn'
const courseId = /^remote-[a-f0-9]{16}$/
const sessions = ['morning', 'evening']
const audioPath = (id, session) => '/audio/' + id + '-' + session + '.m4a'

// Only the fixed catalog and audio directories below may be fetched. Never follow a redirect,
// accept a caller's URL or forward any device credentials to the publisher.
function read(path, maxBytes, deadline, range) {
  return new Promise((resolve, reject) => {
    const headers = range ? { 'Accept-Encoding': 'identity', Range: range } : { 'Accept-Encoding': 'gzip' }
    const options = { agent, family: 4, headers }
    const request = https.get(origin + path, options, response => {
      const partial = range && response.statusCode === 206
      const limit = partial ? partSize : maxBytes
      if ((!partial && response.statusCode !== 200) || Number(response.headers['content-length']) > limit ||
          (range && response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
        response.destroy()
        reject(new Error('Course resource unavailable'))
        return
      }
      let size = 0
      const chunks = []
      response.on('data', chunk => {
        size += chunk.length
        if (size > limit) response.destroy(new Error('Course resource too large'))
        else chunks.push(chunk)
      })
      response.on('error', reject)
      response.on('end', () => {
        const bytes = Buffer.concat(chunks)
        if (range) return resolve({ bytes, partial, headers: response.headers })
        try {
          resolve(response.headers['content-encoding'] === 'gzip'
            ? zlib.gunzipSync(bytes, { maxOutputLength: maxBytes }) : bytes)
        } catch (error) { reject(error) }
      })
    })
    const timeout = setTimeout(() => request.destroy(new Error('Course resource timeout')), Math.max(1, deadline - Date.now()))
    request.on('close', () => clearTimeout(timeout))
    request.on('error', reject)
  })
}

// 576 KiB of audio gives a 768 KiB base64 payload. Offsets are determined by
// the server, with a strict cap on each request and on the whole recording.
const partSize = 576 * 1024
const trackLimit = 6 * 1024 * 1024
async function readPart(path, part, deadline) {
  const start = part * partSize
  const end = Math.min(trackLimit, start + partSize) - 1
  const { bytes, partial, headers } = await read(path + '?v=3', trackLimit, deadline, 'bytes=' + start + '-' + end)
  let total = bytes.length
  let chunk = bytes
  if (partial) {
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers['content-range'])
    if (!range || Number(range[1]) !== start || Number(range[2]) !== start + bytes.length - 1) {
      throw new Error('Invalid audio range')
    }
    total = Number(range[3])
  } else {
    // A cache may ignore Range and return the entire file instead.
    if (!completeTrack(bytes)) throw new Error('Incomplete recording')
    chunk = bytes.subarray(start, end + 1)
  }
  const revision = headers.etag || headers['last-modified'] || ''
  if (total < 1024 || total > trackLimit || total <= start ||
      chunk.length !== Math.min(partSize, total - start) ||
      (part === 0 && chunk.toString('ascii', 4, 8) !== 'ftyp') ||
      (total === chunk.length && !completeTrack(chunk)) || (total > partSize && !revision)) {
    throw new Error('Invalid audio part')
  }
  return { part, total, revision, bytes: chunk.length, base64: chunk.toString('base64') }
}

async function audioPart({ id, session, voice, part }, deadline) {
  if (!Number.isInteger(part) || part < 0 || part >= Math.ceil(trackLimit / partSize) ||
      typeof id !== 'string' || !sessions.includes(session) || (voice !== undefined && voice !== 'deep')) {
    throw new Error('Invalid audio part request')
  }
  const builtin = /^day-([1-9]|1\d|2[0-8])$/.exec(id)
  let path
  if (builtin) {
    const day = Number(builtin[1])
    const folder = voice ? 'voice-' + Math.ceil(day / 14) : 'week-' + Math.ceil(day / 7)
    path = '/' + folder + '/static' + audioPath(id, session)
  } else {
    if (!courseId.test(id)) throw new Error('Invalid course')
    const list = await catalog(deadline - 1350)
    const course = list.courses.find(item => item.id === id)
    if (!course) throw new Error('Course no longer available')
    if (!course.deepAudio) voice = undefined
    path = (voice ? '/deep' : '') + audioPath(id, session)
  }
  const result = await readPart(path, part, deadline)
  return { id, session, ...result, ...(voice ? { voice } : {}) }
}

function checkedCatalog(data) {
  const { version, courses, activeIds } = data
  if (!Number.isSafeInteger(version) || version < 1 || !Array.isArray(courses) ||
      !courses.length || courses.length > 100 || !Array.isArray(activeIds) ||
      activeIds.length !== courses.length || new Set(activeIds).size !== activeIds.length) {
    throw new Error('Invalid course list')
  }
  const items = courses.map(item => {
    const { id, verification, audio, deepAudio, audioPath: ignoredPath, audioScript: ignoredScript, ...lesson } = item
    if (!courseId.test(id) || !activeIds.includes(id) ||
        !verification || verification.status !== 'metadata_verified' ||
        !audio || !sessions.every(s => audio[s] === origin + audioPath(id, s))) {
      throw new Error('Invalid course')
    }
    // A missing or malformed optional pair must not invalidate the original course.
    if (deepAudio && sessions.every(s => deepAudio[s] === origin + '/deep' + audioPath(id, s))) {
      lesson.deepAudio = { morning: deepAudio.morning, evening: deepAudio.evening }
    }
    return { ...lesson, id, verification, audio }
  })
  if (new Set(items.map(item => item.id)).size !== activeIds.length) throw new Error('Duplicate course')
  return { version, courses: items, activeIds, deletedIds: [] }
}

// The CLI creates functions with a three-second execution limit. Keep a
// verified release in the function itself so a cold start or a slow origin
// never takes down the catalog. Re-check the upstream version on each TTL.
const release = fs.existsSync(__dirname + '/release.json') ? checkedCatalog(require('./release.json')) : null
let cached = release
let expiresAt = 0
async function catalog(deadline) {
  if (cached && Date.now() < expiresAt) return cached
  try {
    const next = checkedCatalog(JSON.parse((await read('/v1/sync.json', 768 * 1024, deadline)).toString('utf8')))
    if (cached && next.version < cached.version) throw new Error('Outdated catalog')
    cached = next
    expiresAt = Date.now() + 5 * 60 * 1000
  } catch (error) {
    if (!cached) throw error
    cached = { ...cached, lastKnown: true }
    expiresAt = Date.now() + 60 * 1000
  }
  return cached
}

function audioResult(id, session, audio) {
  if (audio.length < 1024 || audio.length > 1024 * 1024 || audio.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Invalid audio')
  return { id, session, bytes: audio.length, base64: audio.toString('base64') }
}

// A partial download may still have a valid ftyp header. Check the full
// container before choosing it over the known-good original recording.
function completeTrack(bytes) {
  let metadata = false, samples = false
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return false
    const length = bytes.readUInt32BE(offset)
    if (length < 8 || offset + length > bytes.length) return false
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    if (type === 'moov' && length > 8) metadata = true
    if (type === 'mdat' && length > 8) samples = true
    offset += length
  }
  return metadata && samples
}

exports.main = async (event = {}) => {
  const { action, id, session, voice } = event
  const deadline = Date.now() + 1900
  if (action === 'sync') return catalog(deadline)
  if (action === 'audioPart') return audioPart(event, deadline)
  if (action !== 'audio' || typeof id !== 'string' || !courseId.test(id) || !sessions.includes(session) ||
      (voice !== undefined && voice !== 'deep')) {
    throw new Error('Invalid course request')
  }
  // Only used after a native streaming error. These mono M4A files are
  // typically 500–700 KiB. The device discards its local copy on exit.
  const path = audioPath(id, session)
  const local = __dirname + '/' + id + '-' + session + '.m4a'
  if (voice === 'deep') {
    // Leave time for the default recording even if a new voice times out.
    const list = await catalog(deadline - 1200)
    const course = list.courses.find(item => item.id === id)
    if (!course) throw new Error('Course no longer available')
    if (course.deepAudio) {
      try {
        const male = await read('/deep' + path, 1024 * 1024, deadline - 650)
        if (!completeTrack(male)) throw new Error('Incomplete recording')
        return { ...audioResult(id, session, male), voice: 'deep' }
      } catch {
        // Fall through to the original recording, without a voice marker.
      }
    }
  }
  let audio
  if (release && cached.activeIds.includes(id) && release.activeIds.includes(id) && fs.existsSync(local)) {
    audio = await fs.promises.readFile(local)
  } else {
    const list = await catalog(deadline)
    if (!list.activeIds.includes(id)) throw new Error('Course no longer available')
    audio = await read(path, 1024 * 1024, deadline)
  }
  return audioResult(id, session, audio)
}
