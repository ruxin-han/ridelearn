// Node 24. Run without flags to validate the source clips, or pass a built
// mp-weixin directory to check the exact preview payload. --render is for CI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { builtinAudioPlan, BUILTIN_DURATION } from '../src/data/builtinAudioPlan.ts'

const render = process.argv.includes('--render')
const root = render ? 'src' : (process.argv[2] || 'src')
const durations = new Map()
function duration(file) {
  if (!durations.has(file)) {
    const seconds = process.platform === 'darwin'
      ? Number(execFileSync('afinfo', [file], { encoding: 'utf8' }).match(/estimated duration:\s+([\d.]+)/)?.[1])
      : Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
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
    const folder = voice === 'deep' ? 'voice-' + Math.ceil(day / 14) : 'week-' + Math.ceil(day / 7)
    const intro = `/${folder}/static/audio/day-${day}-${session}.m4a`
    assert.deepEqual(clips[0], { at: 0, path: intro })
    const stages = session === 'morning' ? [120, 1200, 1620] : [300, 1020, 1500]
    for (const start of stages) assert(clips.some(clip => clip.at === start), `Missing stage at ${start}: ${intro}`)
    if (session === 'morning' && day % 4 === 1) {
      const names = clips.map(c => c.path.split('/').pop()).filter(n => /^(round-|english\.)/.test(n))
      assert.deepEqual(names, [1, 2, 3].flatMap(n => [`round-${n}.m4a`, 'english.m4a']))
    }
    const parts = clips.map(({ at, path }, i) => {
      files.add(path)
      const file = join(root, path)
      const seconds = (clips[i + 1]?.at ?? BUILTIN_DURATION) - at
      const rate = path === '/static/audio/english.m4a' ? 0.65 : 1
      assert(duration(file) / rate <= seconds, `Overlapping audio at ${at}: ${file}`)
      return { file, seconds }
    })
    tracks.push({ intro, parts })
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
  for (const { intro, parts } of tracks) {
    const output = join(process.env.KNOWLEDGE_PUBLIC_DIR || 'public', intro)
    mkdirSync(dirname(output), { recursive: true })
    // Pad each spoken cue through the next cue's absolute start, then concatenate.
    // A single network file avoids relying on timers while WeChat is suspended.
    const filters = parts.map(({ seconds }, i) =>
      `[${i}:a]aresample=22050,apad,atrim=duration=${seconds},asetpts=PTS-STARTPTS[c${i}]`)
    filters.push(parts.map((_, i) => `[c${i}]`).join('') + `concat=n=${parts.length}:v=0:a=1[out]`)
    execFileSync(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
      ...parts.flatMap(({ file }) => ['-i', file]), '-filter_complex', filters.join(';'), '-map', '[out]',
      '-c:a', 'aac', '-b:a', '32k', '-ar', '22050', '-ac', '1', '-movflags', '+faststart', output], { stdio: 'inherit' })
    assert(Math.abs(duration(output) - BUILTIN_DURATION) < 0.2, `Unexpected duration: ${output}`)
    console.log(`Rendered ${output} (${duration(output)}s)`)
  }
}
