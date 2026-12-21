// Node 24, sherpa-onnx-node, Kokoro multi-lang v1.1 and ffmpeg/ffprobe.
// KOKORO_MODEL_DIR=/path/to/model node scripts/generate-deep-clips.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { BUILTIN_DURATION, builtinAudioPlan, builtinTrackPath } from '../src/data/builtinAudioPlan.ts'
import { lessons } from '../src/data/curriculum.ts'
import { createNarrator, narrationFilter } from '../server/audio/deep.mjs'
import { examples, intro, prompts } from './course-audio-text.mjs'

assert(process.env.KOKORO_MODEL_DIR, '请设置 KOKORO_MODEL_DIR')
assert.equal(lessons.length, examples.length)

// The local Kokoro lexicon needs Mandarin numerals and separate letters.
function spoken(text) {
  const digits = '零一二三四五六七八九'
  return text.replace(/\bAI\b/g, '人工智能')
    .replace(/\b(?:PREP|SCQA)\b/g, word => word.split('').join(' '))
    .replace(/\d+/g, value => {
      const n = Number(value)
      assert(n < 100, '未支持的数字 ' + value)
      if (n < 10) return digits[n]
      return (n >= 20 ? digits[Math.floor(n / 10)] : '') + '十' + (n % 10 ? digits[n % 10] : '')
    })
}

const texts = new Map(Object.entries(prompts).filter(([name]) => name !== 'english'))
const plan = new Map()
for (const lesson of lessons) {
  const day = lesson.day
  texts.set(`day-${day}-example`, examples[day - 1])
  for (const session of ['morning', 'evening']) {
    texts.set(`day-${day}-${session}`, intro(lesson, session))
    // Keep the standalone introduction available to older clients and previews.
    plan.set(`day-${day}-${session}`, { path: builtinTrackPath(day, session, 'deep'), seconds: 28 })
    const clips = builtinAudioPlan(day, session, 'deep')
    clips.forEach(({ at, path }, i) => {
      const name = basename(path, '.m4a')
      if (name === 'english') return
      assert(/^\/(?:static\/deep|voice-[12]\/static\/audio)\/[\w-]+\.m4a$/.test(path))
      const seconds = (clips[i + 1]?.at ?? BUILTIN_DURATION) - at
      plan.set(name, { path, seconds: Math.min(seconds, plan.get(name)?.seconds ?? Infinity) })
    })
  }
}
assert.deepEqual(new Set(texts.keys()), new Set(plan.keys()))

const sizes = { static: 570000, 'voice-1': 1900000, 'voice-2': 1900000 }
const selected = process.argv[2]
if (selected) assert(Object.hasOwn(sizes, selected))
const narrate = createNarrator(process.env.KOKORO_MODEL_DIR)
const work = mkdtempSync(join(tmpdir(), 'ridelearn-deep-'))
try {
  for (const [group, limit] of Object.entries(sizes)) {
    if (selected && selected !== group) continue
    const jobs = [...plan].filter(([, job]) => job.path.startsWith('/' + group + '/'))
    let total = 0
    for (const [name, { seconds }] of jobs) {
      const wav = join(work, name + '.wav')
      const audio = join(work, name + '.m4a')
      console.log(`Rendering ${name}`)
      narrate(spoken(texts.get(name)), wav, seconds)
      execFileSync(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error',
        '-i', wav, '-af', narrationFilter, '-c:a', 'aac', '-b:a', '15k', '-ar', '16000', '-ac', '1', '-movflags', '+faststart', audio])
      const duration = Number(execFileSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error',
        '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', audio], { encoding: 'utf8' }))
      assert(duration > 0 && duration <= seconds, `${name} 时长异常，${duration} 秒`)
      total += statSync(audio).size
    }
    assert(total > 0 && total <= limit, `${group} size: ${total} bytes`)
    for (const [name, { path }] of jobs) {
      const target = join('src', path)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(join(work, name + '.m4a'), target)
    }
    console.log(`Kokoro ${group}: ${jobs.length} clips, ${total} bytes`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
