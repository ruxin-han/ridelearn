// Run from the project root. Only dist/cloudfunctions/ridelearnCourses is deployed.
import assert from 'node:assert/strict'
import { lstatSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { wechatCatalog } from './wechat-catalog.mjs'

const origin = 'https://ruxin-han.github.io/ridelearn'
const source = 'cloudfunctions/ridelearnCourses'
const target = join('dist', source)
const code = ['index.js', 'package.json', 'config.json']
const maxBytes = 1024 * 1024
const filename = /^remote-[a-f0-9]{16}-(morning|evening)\.m4a$/
const release = wechatCatalog(origin)
const catalogOnly = process.argv.includes('--catalog-only')
const files = release.activeIds.flatMap(id => [id + '-morning.m4a', id + '-evening.m4a'])
assert(files.length && new Set(files).size === files.length && files.every(name => filename.test(name)))

// Check the complete container on cache hits too. Reject truncated MP4 boxes
// even when the first bytes of the response look like an M4A.
function validAudio(bytes) {
  if (bytes.length < 128 * 1024 || bytes.length > maxBytes || bytes.toString('latin1', 4, 12) !== 'ftypM4A ') return false
  let movie = false, samples = false
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return false
    const length = bytes.readUInt32BE(offset)
    if (length < 8 || offset + length > bytes.length) return false
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    if (type === 'moov') movie = true
    if (type === 'mdat' && length > 8) samples = true
    offset += length
  }
  return movie && samples
}

async function download(name) {
  const response = await fetch(origin + '/audio/' + name, {
    signal: AbortSignal.timeout(25000), redirect: 'error', headers: { 'Accept-Encoding': 'identity' }
  })
  const size = Number(response.headers.get('content-length'))
  if (response.status !== 200 || !(size > 0 && size <= maxBytes) || !response.headers.get('content-type')?.startsWith('audio/')) {
    await response.body?.cancel()
    throw new Error(`Invalid audio response for ${name}: HTTP ${response.status}, ${size} bytes`)
  }
  const data = Buffer.from(await response.arrayBuffer())
  assert(data.length === size && validAudio(data), 'Invalid or incomplete audio: ' + name)
  return data
}

// Never replace a source project, a symlink, or a folder with extra files.
async function existingRelease() {
  const info = lstatSync(target, { throwIfNoEntry: false })
  if (!info) return false
  assert(info.isDirectory(), 'Unexpected output path')
  const expected = new Set([...code, 'release.json'])
  for (const entry of await readdir(target, { withFileTypes: true })) {
    assert((expected.delete(entry.name) || filename.test(entry.name)) && entry.isFile(),
      'Unexpected entry in cloud function output: ' + entry.name)
  }
  assert(!expected.size, 'Unexpected or incomplete previous cloud function output')
  return true
}

const previous = await existingRelease()
await mkdir('dist/cloudfunctions', { recursive: true })
const temp = await mkdtemp('dist/.ridelearn-cloud-')
const staged = join(temp, 'new')
const backup = join(temp, 'old')
let next = 0, reused = 0, total = 0
async function worker() {
  while (next < files.length) {
    const name = files[next++]
    // The standalone WeChat CLI --paths uploader requires a flat directory.
    const path = name
    let data
    if (previous && !process.argv.includes('--refresh')) {
      const old = lstatSync(join(target, path), { throwIfNoEntry: false })
      if (old?.isFile() && old.size <= maxBytes) data = await readFile(join(target, path))
    }
    if (data && validAudio(data)) reused++
    else data = await download(name)
    await writeFile(join(staged, path), data)
    total += data.length
  }
}

let backupInUse = false
try {
  await mkdir(staged, { recursive: true })
  await writeFile(join(staged, 'release.json'), JSON.stringify(release))
  for (const name of code) await copyFile(join(source, name), join(staged, name))
  // New recordings are fetched in bounded parts at runtime. Keep the old
  // packaging option for small releases still served to earlier clients.
  const results = await Promise.allSettled(Array.from({ length: catalogOnly ? 0 : 4 }, worker))
  const failed = results.find(item => item.status === 'rejected')
  if (failed) throw failed.reason
  if (previous) {
    await rename(target, backup)
    backupInUse = true
  }
  await rename(staged, target)
  backupInUse = false
  console.log(`Staged v${release.version}: ${catalogOnly ? 'catalog only' : files.length + ' tracks (' + reused + ' reused)'}, ${total} audio bytes at ${target}`)
} finally {
  if (backupInUse) await rename(backup, target)
  await rm(temp, { recursive: true, force: true })
}
