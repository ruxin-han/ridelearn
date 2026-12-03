import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { config } from '../config.mjs'
import { activeCourseRows } from '../catalog.mjs'
import { openDatabase } from '../db.mjs'
import { importSnapshot } from '../snapshot.mjs'
import { buildAudioPlan } from './plan.mjs'

function duration(path) {
  return Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path], { encoding: 'utf8' }).trim())
}

function escapeConcatPath(path) {
  return path.replaceAll("'", "'\\''")
}

function render(course, session, output) {
  if (existsSync(output) && process.env.AUDIO_FORCE !== 'true') return false
  const work = mkdtempSync(resolve(tmpdir(), 'ridelearn-audio-'))
  try {
    const files = []
    for (const [index, segment] of buildAudioPlan(course, session).entries()) {
      const speech = resolve(work, `${index}-speech.wav`)
      const silence = resolve(work, `${index}-silence.wav`)
      execFileSync('espeak-ng', ['-v', 'cmn', '-s', '150', '-w', speech, segment.text], { stdio: 'inherit' })
      const remaining = Math.max(1, segment.targetSeconds - Math.ceil(duration(speech)))
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', String(remaining), '-c:a', 'pcm_s16le', silence])
      files.push(speech, silence)
    }
    const concat = resolve(work, 'concat.txt')
    writeFileSync(concat, files.map(file => `file '${escapeConcatPath(file)}'`).join('\n'))
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', concat,
      '-c:a', 'aac', '-b:a', '16k', '-ar', '22050', '-ac', '1', '-movflags', '+faststart', output])
    return true
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

const db = openDatabase(config.dbPath)
await importSnapshot(db, config.snapshotPath)
const courses = activeCourseRows(db).map(row => JSON.parse(row.payload_json))
db.close()

let generated = 0
for (const course of courses) {
  for (const session of ['morning', 'evening']) {
    const relative = course.audioPath?.[session]
    if (!relative) continue
    const output = resolve(config.publicDir, relative)
    await mkdir(dirname(output), { recursive: true })
    if (render(course, session, output)) generated++
  }
}
console.log(`Generated ${generated} audio files; ${courses.length} active courses checked.`)
