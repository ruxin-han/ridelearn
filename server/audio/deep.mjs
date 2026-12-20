import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, dirname } from 'node:path'
import { buildAudioPlan, plannedDuration } from './plan.mjs'

// Match the original Mandarin cues before switching to the English recording.
// Reserve headroom for peaks and AAC encoding.
export const narrationFilter = 'volume=6.5dB,alimiter=limit=0.82:level=0'

export function deepPath(course, session) {
  if (session !== 'morning' && session !== 'evening') return
  if (!/^remote-[a-zA-Z0-9_-]+$/.test(course.id)) return
  const path = `audio/${course.id}-${session}.m4a`
  if (course.audioPath?.[session] === path) return `deep/${path}`
}

// Keep long English abstracts and unpunctuated text below Kokoro's token limit.
export function speechChunks(text) {
  const chunks = []
  let rest = text.trim()
  while (rest.length > 100) {
    const prefix = rest.slice(0, 100)
    const end = Math.max(...['。', '？', '！', '. ', '? ', '! '].map(mark => prefix.lastIndexOf(mark)))
    const split = end >= 30 ? end : Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('，'))
    const size = split >= 30 ? split + 1 : 100
    chunks.push(rest.slice(0, size).trim())
    rest = rest.slice(size).trim()
  }
  chunks.push(rest)
  return chunks.filter(chunk => /[\p{L}\p{N}]/u.test(chunk))
}

// Optional build-only dependency. No text, credentials or voice recordings leave the runner.
export function createNarrator(modelDir) {
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node')
  const file = name => resolve(modelDir, name)
  const tts = new sherpa.OfflineTts({
    model: {
      kokoro: {
        model: file('model.onnx'), voices: file('voices.bin'), tokens: file('tokens.txt'),
        dataDir: file('espeak-ng-data'), lexicon: [file('lexicon-us-en.txt'), file('lexicon-zh.txt')].join(',')
      },
      numThreads: 2, provider: 'cpu'
    },
    maxNumSentences: 1
  })
  // Mandarin male zm_009 in kokoro-multi-lang-v1_1.
  const generationConfig = new sherpa.GenerationConfig({ sid: 58, speed: 0.96 })
  return (text, path, seconds) => {
    const parts = speechChunks(text).map(chunk => {
      const { samples } = tts.generate({ text: chunk, generationConfig })
      if (!samples.some(value => Math.abs(value) > 0.001)) throw new Error('Silent narration')
      return samples
    })
    const size = parts.reduce((sum, part) => sum + part.length, 0)
    if (!size || size > seconds * tts.sampleRate) throw new Error('Invalid narration duration')
    const samples = new Float32Array(size)
    let offset = 0
    for (const part of parts) {
      samples.set(part, offset)
      offset += part.length
    }
    sherpa.writeWave(path, { samples, sampleRate: tts.sampleRate })
  }
}

export function renderDeep(course, session, root, narrate) {
  const relative = deepPath(course, session)
  if (!relative) return false
  const output = resolve(root, relative)
  const cached = statSync(output, { throwIfNoEntry: false })
  if (cached?.isFile() && cached.size && process.env.AUDIO_FORCE !== 'true') return false
  mkdirSync(dirname(output), { recursive: true })
  const work = mkdtempSync(resolve(dirname(output), '.render-'))
  try {
    const plan = buildAudioPlan(course, session)
    const inputs = plan.flatMap(({ text, targetSeconds }, index) => {
      const path = resolve(work, `${index}.wav`)
      narrate(text, path, targetSeconds)
      return ['-i', path]
    })
    const filters = plan.map(({ targetSeconds }, i) =>
      `[${i}:a]${narrationFilter},aresample=22050,apad,atrim=duration=${targetSeconds},asetpts=PTS-STARTPTS[c${i}]`)
    filters.push(plan.map((_, i) => `[c${i}]`).join('') + `concat=n=${plan.length}:v=0:a=1[out]`)
    const track = resolve(work, 'track.m4a')
    execFileSync(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', ...inputs,
      '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'aac', '-b:a', '16k',
      '-ar', '22050', '-ac', '1', '-movflags', '+faststart', track])
    const seconds = Number(execFileSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error',
      '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', track], { encoding: 'utf8' }))
    if (!(Math.abs(seconds - plannedDuration(plan)) < 0.2)) throw new Error('Unexpected track length')
    renameSync(track, output)
    return true
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
