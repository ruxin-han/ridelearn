// Node 24. Check the rendered English morning tracks, independently of the cue plan.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const files = process.argv.slice(2)
if (!files.length) {
  console.error('Usage: node scripts/verify-english-tracks.mjs <morning.m4a> [more.m4a ...]')
  process.exit(2)
}

const rate = 8000
const passageSamples = Math.round(70.194 * rate)
const starts = [6, 126, 246]

function decode(file, seconds) {
  const pcm = execFileSync(process.env.FFMPEG || 'ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', '-i', resolve(file), '-map', '0:a:0',
    '-ar', String(rate), '-ac', '1', '-f', 's16le', 'pipe:1'
  ], { maxBuffer: (seconds + 1) * rate * 2 })
  const duration = pcm.length / (2 * rate)
  // AAC padding can leave a partial frame at the end of the decoded stream.
  if (Math.abs(duration - seconds) > 0.2) {
    throw new Error(`expected ${seconds}s, decoded ${duration.toFixed(3)}s`)
  }
  return new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2)
}

const reference = decode(fileURLToPath(new URL('../src/static/audio/english.m4a', import.meta.url)), 70.194)

function compare(track, start) {
  // Compare every second at the expected offset. Unlike a whole-track average,
  // the weakest window catches a missing ending, a silent patch or a voice-over.
  let worst = 1
  for (let from = 0; from < passageSamples; from += rate) {
    let energy = 0
    let product = 0
    for (let i = from; i < Math.min(from + rate, passageSamples); i++) {
      const x = reference[i]
      const y = track[start * rate + i]
      energy += x * x + y * y
      product += x * y
    }
    // Normalise by both energies so an inaudibly quiet copy also fails.
    worst = Math.min(worst, energy ? 2 * product / energy : 0)
  }
  return worst
}

for (const file of files) {
  try {
    const track = decode(file, 1800)
    const results = starts.map(start => compare(track, start))
    const ok = results.every(score => score >= 0.95)
    console.log(`${ok ? 'PASS' : 'FAIL'} ${file} · min similarity ${results.map((score, i) => `${starts[i]}s=${score.toFixed(4)}`).join(' ')}`)
    if (!ok) process.exitCode = 1
  } catch (error) {
    console.error(`FAIL ${file} · ${error.message}`)
    process.exitCode = 1
  }
}
