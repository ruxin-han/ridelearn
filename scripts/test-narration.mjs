import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/services/narration.ts', import.meta.url), 'utf8')
function harness(voice) {
  const samples = []
  const api = {}
  const uni = {
    getStorageSync(key) {
      assert.equal(key, 'ridelearn-narrator')
      if (voice instanceof Error) throw voice
      return voice
    },
    createInnerAudioContext() {
      const item = {
        onPlay(f) { this.start = f }, onEnded(f) { this.end = f }, onError(f) { this.error = f },
        play() { this.requested = true }, destroy() { this.disposed = true }
      }
      samples.push(item)
      return item
    }
  }
  const { outputText } = ts.transpileModule(source.replace(/\/\/ #ifdef H5[\s\S]*?\/\/ #endif/g, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  })
  let timer
  new Script(outputText).runInNewContext({
    uni, exports: api, setTimeout(f) { timer = f }, clearTimeout() { timer = undefined }
  })
  return { ...api, samples, timeout: () => timer() }
}

test('new installations, unknown preferences and storage errors retain original narration', () => {
  for (const value of [undefined, 'unknown', new Error(), 'original', 'deep']) {
    assert.equal(harness(value).readNarrator(), value === 'deep' ? 'deep' : 'original')
  }
})

test('only started previews can finish successfully, and closing drops late player events', () => {
  const h = harness()
  const states = []
  const preview = voice => h.previewNarrator(voice, value => states.push(value))
  const cancel = preview('deep')
  const [first] = h.samples
  assert.equal(first.src, '/static/deep/ready.m4a')
  assert(first.requested)
  cancel()
  assert(first.disposed)
  preview('original')
  const second = h.samples[1]
  assert.equal(second.src, '/static/audio/ready.m4a')
  first.start()
  first.end()
  second.end()
  second.start()
  assert.deepEqual(states, ['loading', 'loading', 'error'])
  preview('deep')
  h.samples[2].start()
  h.samples[2].end()
  h.samples[2].error()
  assert.deepEqual(states.slice(-3), ['loading', 'playing', 'ended'])
  assert(h.samples.every(item => item.disposed))
  assert.equal(h.readNarrator(), 'original')
})

test('timeout or audio error releases the preview and never confirms a voice', () => {
  const h = harness()
  const states = []
  h.previewNarrator('deep', value => states.push(value))
  h.timeout()
  h.previewNarrator('deep', value => states.push(value))
  h.samples[1].error()
  assert(h.samples.every(item => item.disposed))
  assert.deepEqual(states, ['loading', 'error', 'loading', 'error'])
})

test('a remote alternate must belong to the same publisher, lesson and session', () => {
  const { lessonNarration } = harness()
  const id = 'remote-0123456789abcdef'
  const original = 'https://example.org/courses/audio/' + id + '-morning.m4a'
  const deep = original.replace('/audio/', '/deep/audio/')
  const lesson = { id, remote: true, audio: { morning: original } }
  for (const url of [undefined, deep, deep.replace('org', 'com'), deep.replace('morning', 'evening'),
    deep.replace('0123', '4321'), 'http://example.org/test', original]) {
    const entry = { ...lesson, deepAudio: { morning: url } }
    const track = lessonNarration(entry, 'morning', 'deep')
    assert.equal(track.url, url === deep ? deep : original)
    assert.equal(track.voice, url === deep ? 'deep' : 'original')
    assert.equal(lessonNarration(entry, 'morning', 'original').url, original)
  }
  assert.equal(lessonNarration({ day: 1 }, 'morning', 'deep').voice, 'deep')
})
