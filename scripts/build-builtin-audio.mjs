// Node 24. Run without flags to validate the source clips, or pass a built
// mp-weixin directory to check the exact preview payload. --render is for CI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtinAudioPlan, builtinTrackPath, BUILTIN_DURATION } from '../src/data/builtinAudioPlan.ts'

const render = process.argv.includes('--render')
const root = render ? 'src' : (process.argv[2] || 'src')
const durations = new Map()
function duration(file) {
  if (!durations.has(file)) {
    const seconds = process.platform === 'darwin'
      ? Number(execFileSync('afinfo', [file], { encoding: 'utf8' }).match(/estimated duration:\s+([\d.]+)/)?.[1])
      : Number(execFileSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
        'stream=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' }).trim())
    assert(seconds > 0, `Missing or invalid audio: ${file}`)
    durations.set(file, seconds)
  }
  return durations.get(file)
}

const tracks = []
const files = new Set()
function checkDay(day, voice) {
  for (const session of ['morning', 'evening']) {
    const clips = builtinAudioPlan(day, session, voice)
    const intro = builtinTrackPath(day, session, voice)
    files.add(intro)
    const listening = session === 'morning' && day % 4 === 1
    if (!listening) assert.deepEqual(clips[0], { at: 0, path: intro })
    const stages = session === 'morning' ? [120, 1200, 1620] : [300, 1020, 1500]
    for (const start of stages) assert(clips.some(clip => clip.at === start), `Missing stage at ${start}: ${intro}`)
    if (listening) {
      const names = clips.filter(c => !c.excerpt).map(c => c.path.split('/').pop()).filter(n => /^(round-|english\.)/.test(n))
      assert.deepEqual(names, [1, 2, 3].flatMap(n => [`round-${n}.m4a`, 'english.m4a']))
      assert.deepEqual(clips.filter(c => !c.excerpt && c.path.endsWith('/english.m4a')).map(c => c.at), [6, 126, 246])
    }
    clips.forEach(({ at, path, excerpt }, i) => {
      files.add(path)
      const file = join(root, path)
      const seconds = (clips[i + 1]?.at ?? BUILTIN_DURATION) - at
      const rate = path === '/static/audio/english.m4a' ? 0.65 : 1
      const length = duration(file)
      if (excerpt) assert(excerpt.start >= 0 && excerpt.start < excerpt.end && excerpt.end <= length + 0.05)
      assert((excerpt ? excerpt.end - excerpt.start : length) / rate <= seconds, `Overlapping audio at ${at}: ${file}`)
    })
    if (listening || !process.argv.includes('--english-only')) tracks.push(intro)
  }
}
for (let day = 1; day <= 28; day++) {
  checkDay(day, 'original')
  checkDay(day, 'deep')
}
for (const prefix of ['/static/', '/week-1/', '/week-2/', '/week-3/', '/week-4/', '/voice-1/', '/voice-2/']) {
  const bytes = [...files].filter(path => path.startsWith(prefix))
    .reduce((size, path) => size + statSync(join(root, path)).size, 0)
  assert(bytes > 0 && bytes <= (prefix === '/static/' ? 1400000 : 2000000), `${prefix} size: ${bytes}`)
  console.log(`${prefix} audio: ${bytes} bytes`)
}
console.log(`Validated ${files.size} clips and ${tracks.length} full-length plans in ${root}`)

if (render) {
  const { publishTracks } = await import('../server/audio/publish.mjs')
  const { lessons } = await import('../src/data/curriculum.ts')
  const outDir = process.env.KNOWLEDGE_PUBLIC_DIR || 'public'
  const stats = publishTracks(lessons, outDir, ['original','deep'],process.argv.includes('--english-only'))
  assert.equal(stats.length,tracks.length)
  const english = stats.filter(t => t.session === 'morning' && lessons.find(l=>l.id===t.id).track==='english')
  assert.equal(english.length, 14)
  execFileSync(process.execPath, [fileURLToPath(new URL('./verify-english-tracks.mjs', import.meta.url)),
    ...english.map(t=>join(outDir,t.path))], { stdio: 'inherit' })
}
