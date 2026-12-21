import { createRequire } from 'node:module'
import { resolve } from 'node:path'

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
