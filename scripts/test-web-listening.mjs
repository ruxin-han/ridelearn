import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builtinAudioPlan } from '../src/data/builtinAudioPlan.ts'
import { startWebLesson, startWebListening, webRecordingUrl } from '../src/services/webListening.ts'

const plan = builtinAudioPlan(1, 'morning').filter(c => c.path.startsWith('/static/'))
const english = '/static/audio/english.m4a'

const fullTrack = 'https://example.org/ridelearn/week-1/static/audio/day-2-morning.m4a'
function harness(t, stream = null) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const played = [], finished = [], errors = [], times = [], states = []
  const previous = globalThis.Audio
  let current, completed = 0, exercises = 0
  globalThis.Audio = class {
    paused = true
    playbackRate = 1
    defaultPlaybackRate = 1
    set src(path) {
      this.path = path
      this.currentTime = 0
      this.duration = NaN
      setTimeout(() => {
        if (this.path !== path) return
        this.duration = path === stream?.url ? stream.duration ?? 1800 : path === english ? 70.194 : 5
        this.onloadedmetadata?.()
      }, 0)
    }
    get src() { return this.path }
    async play() {
      current = this
      this.paused = false
      played.push([this.src, this.playbackRate])
      this.onplay?.()
    }
    pause() { this.paused = true }
    removeAttribute(name) { if (name === 'src') this.path = '' }
    load() {}
  }
  t.after(() => {
    if (previous === undefined) delete globalThis.Audio
    else globalThis.Audio = previous
  })
  const events = {
    onTime: seconds => times.push(seconds),
    onEnd: () => completed++,
    onPracticeEnd: () => exercises++,
    onError: message => errors.push(message),
    onState: state => states.push(state)
  }
  const player = stream
    ? startWebLesson(stream.url, events, stream.listening ? { plan, rate: 0.68 } : undefined)
    : startWebListening(plan, 0.68, events)
  t.after(() => player.stop())

  // Keep media time separate from the wall clock, including slow English playback.
  function advance(seconds) {
    for (let i = 0; i < seconds * 4; i++) {
      t.mock.timers.tick(250)
      const audio = current
      if (!audio || audio.paused) continue
      audio.currentTime = Math.min(audio.duration, audio.currentTime + audio.playbackRate / 4)
      audio.ontimeupdate?.()
      if (audio.currentTime === audio.duration) {
        finished.push(audio.src)
        audio.paused = true
        audio.onended?.()
      }
    }
  }
  return {
    player, advance, played, finished, times, errors, states,
    get audio() { return current },
    get completed() { return completed },
    get exercises() { return exercises }
  }
}

test('invalidate only published RideLearn recordings without changing third-party or signed URLs', () => {
  const remote = 'https://ruxin-han.github.io/ridelearn/audio/remote-0123456789abcdef-morning.m4a'
  for (const url of [remote, remote.replace('/audio/', '/deep/audio/'), remote.replace('morning', 'evening')]) {
    assert.equal(webRecordingUrl(url), url + '?v=3')
  }
  for (const url of [remote + '?v=3', remote + '?signature=test', remote.replace('ruxin-han', 'other'), fullTrack]) {
    assert.equal(webRecordingUrl(url), url)
  }
})

test('full web recordings seek the media, and exiting after 11 seconds never completes', t => {
  const h = harness(t, { url: fullTrack })
  h.advance(6)
  h.player.seek(120)
  h.advance(5)
  assert.equal(h.times.at(-1), 125)
  assert.equal(h.audio.currentTime, 125)
  const lateEnd = h.audio.onended
  h.player.stop()
  lateEnd()
  h.advance(1800)
  assert.equal(h.completed, 0)
  assert.equal(h.audio.paused, true)
  assert.equal(h.audio.src, '')
  assert.deepEqual(h.errors, [])
})

test('a remote evening recording queues a seek before metadata and finishes only on media end', t => {
  const url = 'https://example.org/ridelearn/deep/audio/remote-0123456789abcdef-evening.m4a'
  const h = harness(t, { url })
  h.player.seek(300)
  h.audio.duration = 0
  h.audio.onloadedmetadata()
  assert.deepEqual(h.errors, [])
  h.audio.duration = 1800
  h.audio.ondurationchange()
  assert.equal(h.audio.currentTime, 300)
  h.advance(1)
  assert.equal(h.times.at(-1), 301)
  h.player.seek(1500)
  h.advance(299)
  assert.equal(h.times.at(-1), 1799)
  assert.equal(h.completed, 0)
  const lateEnd = h.audio.onended
  h.advance(1)
  lateEnd()
  assert.equal(h.completed, 1)
  assert.deepEqual(h.played, [[url, 1]])
  assert.deepEqual(h.errors, [])
})

test('pausing web audio suppresses delayed errors, late ends and clock advancement', t => {
  const h = harness(t, { url: fullTrack })
  h.advance(10)
  h.player.pause()
  h.audio.onerror()
  h.audio.onended()
  h.advance(1800)
  assert.equal(h.states.at(-1), 'paused')
  assert.equal(h.audio.currentTime, 10)
  assert.equal(h.completed, 0)
  assert.deepEqual(h.errors, [])
  h.player.resume()
  h.advance(2)
  assert.equal(h.states.at(-1), 'playing')
  assert.equal(h.times.at(-1), 12)
})

for (const action of ['missing', 'short', 'stalled', 'ended']) {
  test(`${action} web recording without complete playback never counts`, t => {
    const h = harness(t, { url: action === 'missing' ? undefined : fullTrack, duration: action === 'short' ? 20 : 1800 })
    if (action === 'stalled') t.mock.timers.tick(30000)
    if (action === 'ended') {
      h.advance(15)
      h.audio.onended()
    }
    h.advance(1800)
    assert.equal(h.completed, 0)
    assert.equal(h.errors.length, 1)
  })
}

test('English full track slows all three passages while keeping prompts at normal speed', t => {
  const h = harness(t, { url: fullTrack, listening: true })
  for (const start of [0, 120, 240]) {
    h.player.seek(start)
    h.advance(3)
    assert.equal(h.audio.playbackRate, 1)
    h.advance(6)
    assert.equal(h.audio.playbackRate, 0.68)
    h.advance(104)
    assert.equal(h.audio.playbackRate, 1)
  }
  h.player.seek(420)
  h.advance(1)
  assert.equal(h.audio.playbackRate, 1)
  assert.equal(h.completed, 0)
  assert.deepEqual(h.errors, [])
})

test('an unavailable English stream falls back to all three local passages before playback', t => {
  const h = harness(t, { url: fullTrack, listening: true })
  h.audio.onerror()
  h.advance(357)
  assert.equal(h.finished.filter(path => path === english).length, 3)
  h.player.stop()
  h.advance(1800)
  assert.equal(h.completed, 0)
  assert.deepEqual(h.errors, [])
})

test('three complete passages play automatically at slow speed, with normal-speed round cues', t => {
  const h = harness(t)
  h.advance(357)
  assert.deepEqual(h.played, [1, 2, 3].flatMap(n => [[`/static/audio/round-${n}.m4a`, 1], [english, 0.68]]))
  assert.equal(h.finished.filter(path => path === english).length, 3)
  assert.deepEqual(h.errors, [])
  assert.equal(h.completed, 0)
})

test('seeking to sentence two plays only its excerpt and reports lesson time', t => {
  const h = harness(t)
  h.advance(1)
  h.player.seek(480)
  h.advance(1)
  assert.equal(h.audio.src, english)
  assert(h.audio.currentTime >= 4.87 && h.audio.currentTime < 6)
  assert(h.times.at(-1) >= 480 && h.times.at(-1) < 482)
  h.advance(9)
  assert(h.audio.paused)
  assert.equal(h.completed, 0)
})

for (const action of ['stop', 'error']) {
  test(`${action} during English prevents late events from advancing or completing the lesson`, t => {
    const h = harness(t)
    h.advance(9)
    const audio = h.audio
    assert.equal(audio.src, english)
    const lateEnd = audio.onended
    if (action === 'stop') h.player.stop()
    else audio.onerror()
    lateEnd.call(audio)
    h.advance(1800)
    assert.equal(h.errors.length, action === 'error' ? 1 : 0)
    assert.equal(h.played.length, 2)
    assert.equal(h.completed, 0)
  })
}

test('a rejected English play request reports an error without continuing on the clock', async t => {
  const h = harness(t)
  h.advance(1)
  h.audio.play = async () => { throw new Error('playback blocked') }
  h.advance(7)
  await Promise.resolve()
  assert.equal(h.errors.length, 1)
  h.advance(1800)
  assert.equal(h.completed, 0)
})

test('web practice includes all 52 sentence clips and finishes once', t => {
  const h = harness(t)
  h.advance(1790)
  assert.equal(h.completed, 0)
  h.advance(60)
  assert.deepEqual(h.errors, [])
  assert.equal(h.played.filter(([path]) => path === english).length, 55)
  assert.equal(h.times.at(-1), 1800)
  assert.equal(h.completed, 1)
})

test('finishing the whole fallback English exercise never completes the lesson', t => {
  const h = harness(t, { url: fullTrack, listening: true })
  h.audio.onerror()
  h.advance(1850)
  assert.deepEqual(h.errors, [])
  assert.equal(h.played.filter(([path]) => path === english).length, 55)
  assert.equal(h.times.at(-1), 1800)
  assert.equal(h.exercises, 1)
  assert.equal(h.completed, 0)
})
