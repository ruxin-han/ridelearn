import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { createNarrator, deepPath, renderDeep, speechChunks } from './deep.mjs'

const snapshot = resolve(import.meta.dirname, '../data/knowledge-snapshot.json')
const course = JSON.parse(JSON.parse(readFileSync(snapshot, 'utf8')).courses.at(-1)[4])
const base = 'https://example.test/ridelearn'

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'ridelearn-deep-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('only generate alternate paths for remote sessions in this course', () => {
  assert.equal(deepPath(course, 'morning'), `deep/${course.audioPath.morning}`)
  assert.equal(deepPath(course, 'other'), undefined)
  assert.equal(deepPath({ ...course, id: '../escape' }, 'morning'), undefined)
  assert.equal(deepPath({ ...course, audioPath: { morning: 'audio/other.m4a' } }, 'morning'), undefined)
})

test('long Chinese and English abstracts fit bounded chunks without losing words', () => {
  const script = '请听以下摘要。 A model performs well, with 18 observations. '.repeat(20) + '中文'.repeat(200)
  const parts = speechChunks(script)
  assert.ok(parts.every(part => part.length > 0 && part.length <= 100))
  assert.equal(parts.join('').replaceAll(' ', ''), script.replaceAll(' ', ''))
  assert.deepEqual(speechChunks('...'), [])
})

test('failed generation leaves no partial files', t => {
  const root = workspace(t)
  assert.throws(() => renderDeep(course, 'morning', root, () => { throw new Error('fixture') }), /fixture/)
  assert.deepEqual(readdirSync(join(root, 'deep/audio')), [])
})

test('static sync keeps original audio and publishes only complete male pairs', t => {
  const root = workspace(t)
  function exported() {
    execFileSync(process.execPath, [resolve(import.meta.dirname, '../static-export.mjs')], {
      env: {
        ...process.env, KNOWLEDGE_PUBLIC_DIR: root, KNOWLEDGE_DB_PATH: join(root, 'test.sqlite'),
        KNOWLEDGE_SNAPSHOT_PATH: snapshot, KNOWLEDGE_PUBLIC_BASE_URL: base + '/', KNOWLEDGE_ACTIVE_COURSE_LIMIT: '1'
      }
    })
    const [item] = JSON.parse(readFileSync(join(root, 'v1/sync.json'), 'utf8')).courses
    assert.equal(item.audio.morning, `${base}/${course.audioPath.morning}`)
    assert.equal(item.audio.evening, `${base}/${course.audioPath.evening}`)
    return item.deepAudio
  }
  assert.equal(exported(), undefined)
  const morning = join(root, deepPath(course, 'morning'))
  const evening = join(root, deepPath(course, 'evening'))
  mkdirSync(dirname(morning), { recursive: true })
  writeFileSync(morning, 'fixture')
  writeFileSync(evening, '')
  assert.equal(exported(), undefined)
  writeFileSync(evening, 'fixture')
  assert.deepEqual(exported(), {
    morning: `${base}/deep/${course.audioPath.morning}`,
    evening: `${base}/deep/${course.audioPath.evening}`
  })
})

test('offline model renders a 30-minute track with four audible cues', {
  skip: !process.env.KOKORO_MODEL_DIR
}, t => {
  const root = workspace(t)
  const narrate = createNarrator(process.env.KOKORO_MODEL_DIR)
  const morning = ['早上好，请注意路况。', 'English listening exercise.', '请开始复述。', '最后一句提示。']
  assert.equal(renderDeep({ ...course, audioScript: { morning } }, 'morning', root, narrate), true)
  const track = join(root, deepPath(course, 'morning'))
  for (const second of [0, 180, 1080, 1560]) {
    const pcm = execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-ss', String(second),
      '-i', track, '-t', '3', '-f', 's16le', '-'])
    assert.ok(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2).some(x => Math.abs(x) > 300),
      `No speech at ${second} seconds`)
  }
})
