// Run with node --test scripts/test-background-audio.mjs. No device or network needed.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

// Transpile the same player and clip plan that the mini program consumes.
// Keep the WeChat branch and replace only Vite's build-time URL.
function compile(file) {
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
    .replace(/\/\/ #ifndef MP-WEIXIN[\s\S]*?\/\/ #endif/g, '')
    .replaceAll('import.meta.env.VITE_KNOWLEDGE_API_BASE', 'testBase')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  })
  return new Script(outputText, { filename: file })
}
const player = compile('services/backgroundAudio.ts')
const plan = {}
compile('data/builtinAudioPlan.ts').runInNewContext({ exports: plan })
const remote = 'https://audio.example.test/remote.m4a'
const downloaded = 'wxfile://tmp/lesson.m4a'
const flush = () => new Promise(resolve => setImmediate(resolve))

// A single native background manager is reused. Inner contexts are per clip.
// Deliberately keep emitting events after destroy, including synchronous stop.
class Audio {
  constructor() {
    this.paused = true
    this.currentTime = 0
    this.playCalls = 0
    for (const name of ['Play', 'Pause', 'Stop', 'TimeUpdate', 'Error', 'Ended']) {
      this['on' + name] = fn => { this[name] = fn }
    }
  }
  play() { this.playCalls++; this.paused = false; this.Play() }
  pause() { this.paused = true; this.Pause() }
  stop() { this.paused = true; this.Stop?.() }
  destroy() { this.destroyed = true }
  seek(seconds) { this.lastSeek = seconds }
  advance(seconds, duration = 1800) {
    this.paused = false
    this.currentTime = seconds
    this.duration = duration
    this.TimeUpdate()
  }
}

// Keep time local to the player. In Node 24.4 MockTimers, clearInterval()
// from inside its own callback leaves the interval scheduled on the next tick.
function clock() {
  let now = 0
  const pending = new Set()
  function schedule(fn, delay, repeat = false) {
    const task = { fn, at: now + delay, repeat, delay }
    pending.add(task)
    return task
  }
  const cancel = task => pending.delete(task)
  return {
    setTimeout: schedule, clearTimeout: cancel,
    setInterval: (fn, delay) => schedule(fn, delay, true), clearInterval: cancel,
    tick(ms) {
      const target = now + ms
      while (pending.size) {
        const next = [...pending].sort((a, b) => a.at - b.at)[0]
        if (next.at > target) break
        now = next.at
        if (next.repeat) next.at += next.delay
        else pending.delete(next)
        next.fn()
      }
      now = target
    }
  }
}

function harness(t, testBase = 'https://audio.example.test/') {
  const { tick, ...timers } = clock()
  const manager = new Audio()
  const clips = [], packages = [], downloads = [], states = [], times = []
  const api = {}
  const cloud = { cloudEnabled: () => false }
  const require = name => {
    if (name === './wechatCloud') return cloud
    assert.equal(name, '../data/builtinAudioPlan')
    return plan
  }
  const uni = {
    getBackgroundAudioManager: () => manager,
    createInnerAudioContext() { const audio = new Audio(); clips.push(audio); return audio },
    loadSubPackage(options) { packages.push(options) },
    downloadFile(options) {
      downloads.push(options)
      return { abort() { options.aborted = true; options.fail() } }
    }
  }
  player.runInNewContext({ exports: api, uni, wx: uni, testBase, require, ...timers })
  t.after(() => api.stopBackgroundLesson())
  const run = {
    api, uni, cloud, require, manager, packages, downloads, clips, states, times, tick, completed: 0,
    get status() { return states.at(-1)?.[0] },
    start(day = 1, session = 'morning', url, voice) {
      api.playBackgroundLesson(day, session, '练习', {
        onOriginalFallback: () => { run.usedOriginal = true },
        onState: (...values) => states.push(values),
        onTimeUpdate: (...values) => times.push(values),
        onEnded: () => { run.completed++ }
      }, url, undefined, voice)
    },
    async load() { packages.at(-1).success(); await flush(); return clips.at(-1) }
  }
  return run
}

test('both narrators use the same 56 schedules and switch all but the English recordings', () => {
  for (let day = 1; day <= 28; day++) {
    for (const session of ['morning', 'evening']) {
      const clips = plan.builtinAudioPlan(day, session)
      const alternate = plan.builtinAudioPlan(day, session, 'deep')
      assert.equal(alternate.length, clips.length)
      assert.equal(clips[0].at, 0)
      for (const [i, clip] of clips.entries()) {
        assert(clip.at < 1800 && (i === 0 || clip.at > clips[i - 1].at))
        assert(statSync(new URL('../src' + clip.path, import.meta.url)).size > 0)
        const other = alternate[i]
        assert.equal(other.at, clip.at)
        assert.equal(other.path === clip.path, clip.path === '/static/audio/english.m4a')
        assert.equal(other.path.split('/').pop(), clip.path.split('/').pop())
        assert(statSync(new URL('../src' + other.path, import.meta.url)).size > 0)
      }
    }
  }
})

test('male narration uses matching network and packaged tracks across the day 14/15 boundary', async t => {
  const h = harness(t)
  for (const day of [1, 14, 15, 28]) {
    const name = day <= 14 ? 'voice-1' : 'voice-2'
    const path = '/' + name + '/static/audio/day-' + day + '-evening.m4a'
    h.start(day, 'evening', undefined, 'deep')
    assert.equal(h.manager.src, 'https://audio.example.test' + path)
    h.manager.Error()
    assert.equal(h.packages.at(-1).name, name)
    const intro = await h.load()
    assert.equal(intro.src, path)
    intro.advance(10, 10)
    intro.Ended()
    h.tick(18000)
    assert.equal(h.clips.at(-1).src, '/static/deep/ready.m4a')
  }
  assert.equal(h.completed, 0)
})

test('a legacy cloud recording reports original narration without changing the selected voice', async t => {
  const h = harness(t)
  h.cloud.cloudEnabled = () => true
  for (const voice of ['deep', undefined]) {
    h.cloud.fetchCloudAudio = async () => ({ path: downloaded, remove() {}, voice })
    h.start(29, 'morning', remote, 'deep')
    h.manager.Error()
    await flush()
    assert.equal(h.clips.at(-1).src, downloaded)
    assert.equal(!!h.usedOriginal, !voice)
  }
})

test('background playback waits for actual progress, survives hiding, pauses, seeks and completes once', t => {
  const h = harness(t)
  h.start(8, 'evening')
  assert.match(h.manager.src, /^https:\/\/audio\.example\.test\/week-2\/static\/audio\/day-8-evening\.m4a$/)
  assert.equal(h.manager.playCalls, 0)
  h.manager.Play()
  h.manager.Ended()
  assert.equal(h.status, 'loading')
  assert.equal(h.completed, 0)
  h.manager.advance(1)
  h.api.setPlaybackHidden(true)
  // JS callbacks may be throttled for minutes while native audio continues.
  h.tick(120000)
  h.manager.advance(2)
  h.tick(60000)
  assert.equal(h.status, 'playing')
  assert.deepEqual(h.times, [[1, 1800], [2, 1800]])
  h.manager.pause()
  h.tick(60000)
  assert.equal(h.status, 'paused')
  h.api.setPlaybackHidden(false)
  h.api.resumeBackgroundLesson()
  h.manager.advance(3)
  h.api.seekBackgroundLesson(300)
  assert.equal(h.manager.lastSeek, 300)
  h.manager.advance(1799.9)
  h.manager.Ended()
  h.manager.advance(1800)
  h.manager.Ended()
  h.manager.Error()
  assert.equal(h.completed, 1)
  assert.equal(h.packages.length, 0)
})

test('a previous track’s late final timestamp and end cannot complete the next lesson', t => {
  const h = harness(t)
  h.start(1)
  h.manager.advance(1799)
  h.start(2)
  h.manager.advance(1800)
  h.manager.Ended()
  assert.equal(h.completed, 0)
  assert.equal(h.status, 'loading')
  h.manager.advance(1)
  assert.equal(h.status, 'playing')
  assert.equal(h.completed, 0)
})

test('pause between onPlay and the first time update does not start another audio source', t => {
  const h = harness(t)
  h.start()
  h.manager.Play()
  h.manager.pause()
  h.manager.advance(1) // stale time update delivered out of order
  h.tick(60000)
  assert.equal(h.packages.length, 0)
  assert.equal(h.status, 'paused')
  assert.equal(h.completed, 0)
  h.api.resumeBackgroundLesson()
  h.manager.advance(1)
  assert.equal(h.status, 'playing')
})

test('system stop between onPlay and the first time update cannot restart as a packaged lesson', t => {
  const h = harness(t)
  h.start()
  h.manager.Play()
  h.manager.stop()
  h.tick(60000)
  assert.equal(h.packages.length, 0)
  assert.equal(h.status, 'error')
  assert.equal(h.completed, 0)
})

test('require.async loads the right ordinary subpackage for each week before playback', async t => {
  const h = harness(t, '')
  const modules = []
  h.require.async = async path => {
    modules.push(path)
    assert(statSync(new URL('../src/services/' + path, import.meta.url)).size > 0)
    return true
  }
  for (const week of [1, 2, 3, 4]) {
    const day = week * 7
    h.start(day)
    assert.equal(h.clips.length, week - 1)
    await flush()
    assert.equal(modules.at(-1), `../week-${week}/static/ready.js`)
    assert.equal(h.clips.at(-1).src, `/week-${week}/static/audio/day-${day}-morning.m4a`)
  }
  assert.equal(h.packages.length, 0)
  assert.equal(h.completed, 0)
})

test('rejected async import can still load the same week using loadSubPackage', async t => {
  const h = harness(t, '')
  h.require.async = async () => { throw new Error('async import unavailable') }
  h.start(13, 'evening')
  await flush()
  assert.equal(h.packages[0].name, 'week-2')
  const audio = await h.load()
  assert.match(audio.src, /day-13-evening\.m4a$/)
  assert.equal(h.completed, 0)
})

test('missing background manager uses the older subpackage loader and waits for foreground', async t => {
  const h = harness(t)
  delete h.uni.getBackgroundAudioManager
  h.start(18, 'evening')
  assert.equal(h.packages[0].name, 'week-3')
  h.api.setPlaybackHidden(true)
  const audio = await h.load()
  assert.match(audio.src, /day-18-evening\.m4a$/)
  h.tick(60000)
  assert.equal(audio.playCalls, 0)
  assert.equal(h.status, 'paused')
  h.api.setPlaybackHidden(false)
  h.api.resumeBackgroundLesson()
  audio.advance(1, 20)
  assert.equal(h.status, 'playing')
  assert.equal(h.completed, 0)
})

test('a mid-lesson stall resumes the right packaged round despite repeated duplicate time updates', async t => {
  const h = harness(t)
  h.start()
  h.manager.advance(483)
  h.tick(10000)
  h.manager.advance(483)
  h.tick(8001)
  const clip = await h.load()
  assert.match(clip.src, /round-2\.m4a$/)
  clip.advance(1, 4)
  assert.deepEqual(h.times.at(-1), [481, 1800])
  assert.equal(h.completed, 0)
})

test('network error switches to the right week; seek replaces old clips and ignores late events', async t => {
  const h = harness(t)
  h.start(25)
  h.manager.Error({ errCode: 10002 })
  assert.equal(h.packages[0].name, 'week-4')
  const intro = await h.load()
  assert.match(intro.src, /week-4\/static\/audio\/day-25-morning\.m4a$/)
  intro.advance(1, 20)
  h.api.seekBackgroundLesson(120)
  assert(intro.destroyed)
  assert.match(h.clips.at(-1).src, /round-1\.m4a$/)
  intro.Error()
  intro.Ended()
  h.manager.Ended()
  h.clips.at(-1).advance(1, 5)
  assert.deepEqual(h.times.at(-1), [121, 1800])
  assert.equal(h.status, 'playing')
  assert.equal(h.completed, 0)
})

test('stalled startup falls back and the complete packaged session plays all three blind-listening rounds', async t => {
  const h = harness(t)
  h.start()
  h.tick(10001)
  await h.load()
  const schedule = plan.builtinAudioPlan(1, 'morning')
  for (const [i, clip] of schedule.entries()) {
    const audio = h.clips[i]
    assert.equal(audio.src, clip.path)
    assert.equal(audio.playCalls, 1)
    audio.advance(3, 3)
    audio.Ended()
    assert.equal(h.status, 'practice')
    assert.equal(h.completed, 0)
    h.tick(((schedule[i + 1]?.at ?? 1800) - clip.at - 3) * 1000)
  }
  const prompts = h.clips.map(c => c.src.split('/').at(-1)).filter(name => /^(round-|english)/.test(name))
  assert.deepEqual(prompts, ['round-1.m4a', 'english.m4a', 'round-2.m4a', 'english.m4a', 'round-3.m4a', 'english.m4a'])
  assert.equal(h.completed, 1)
  h.tick(60000)
  assert.equal(h.completed, 1)
})

test('hidden packaged playback pauses; background practice does not advance silently', async t => {
  const h = harness(t, '')
  h.start()
  const audio = await h.load()
  audio.advance(2, 20)
  h.api.setPlaybackHidden(true)
  assert(audio.paused)
  h.tick(60000)
  assert.equal(h.status, 'paused')
  h.api.setPlaybackHidden(false)
  h.api.resumeBackgroundLesson()
  audio.advance(20, 20)
  audio.Ended()
  h.api.setPlaybackHidden(true)
  h.tick(60000)
  assert.equal(h.clips.length, 1)
  assert.deepEqual(h.times.at(-1), [20, 1800])
  h.api.setPlaybackHidden(false)
  h.tick(8000)
  assert.equal(h.clips.length, 2)
})

test('truncated or premature ended events cannot mark a lesson complete', async t => {
  const h = harness(t)
  h.start()
  h.manager.advance(20, 20)
  h.manager.Ended()
  const clip = await h.load()
  clip.advance(2, 20)
  clip.Ended()
  h.tick(1800000)
  assert.equal(h.status, 'error')
  assert.equal(h.completed, 0)
})

test('remote playback retries a stalled stream using the downloaded file at the last position', t => {
  const h = harness(t)
  h.start(29, 'evening', remote)
  h.manager.advance(42)
  h.tick(18001)
  assert.equal(h.downloads[0].url, remote)
  h.downloads[0].success({ statusCode: 200, tempFilePath: downloaded })
  const audio = h.clips[0]
  assert.equal(audio.src, downloaded)
  assert.equal(audio.startTime, 42)
  audio.advance(43)
  assert.deepEqual(h.times.at(-1), [43, 1800])
  audio.advance(1800)
  audio.Ended()
  assert.equal(h.completed, 1)
})

for (const reason of ['network', 'HTTP 404', 'timeout', 'decode']) {
  test(`remote ${reason} failure neither records completion nor opens an unrelated built-in lesson`, t => {
    const h = harness(t)
    h.start(29, 'morning', remote)
    h.manager.Error({ errCode: 10003 })
    const request = h.downloads[0]
    if (reason === 'network') request.fail()
    if (reason === 'HTTP 404') request.success({ statusCode: 404, tempFilePath: downloaded })
    if (reason === 'timeout') h.tick(20001)
    if (reason === 'decode') {
      request.success({ statusCode: 200, tempFilePath: downloaded })
      h.clips[0].Error({ errCode: 10004 })
    }
    assert.equal(h.status, 'error')
    request.success({ statusCode: 200, tempFilePath: downloaded })
    h.tick(1800000)
    assert.equal(h.states.filter(([state]) => state === 'error').length, 1)
    assert.equal(h.completed, 0)
    assert.equal(h.packages.length, 0)
  })
}

test('missing remote audio, failed package loading and a system stop all remain incomplete', async t => {
  const h = harness(t)
  h.start(29)
  assert.equal(h.status, 'error')
  h.start(7)
  h.manager.Error()
  h.packages[0].fail()
  await flush()
  assert.equal(h.status, 'error')
  h.start(2)
  h.manager.advance(2)
  h.manager.stop()
  assert.equal(h.status, 'error')
  assert.equal(h.completed, 0)
})

test('late subpackage rejection after timeout cannot replace the first error', async t => {
  const h = harness(t, '')
  h.start()
  h.tick(20001)
  assert.equal(h.status, 'error')
  const count = h.states.length
  h.packages[0].fail()
  await flush()
  assert.equal(h.states.length, count)
  assert.equal(h.clips.length, 0)
  assert.equal(h.completed, 0)
})

test('switching and exiting cancel pending work; late callbacks cannot restart playback', async t => {
  const h = harness(t)
  h.start()
  h.manager.Error()
  h.start(29, 'morning', remote)
  await h.load()
  assert.equal(h.clips.length, 0)
  h.manager.Error()
  h.api.stopBackgroundLesson()
  assert(h.downloads[0].aborted)
  const count = h.states.length
  h.downloads[0].success({ statusCode: 200, tempFilePath: downloaded })
  h.manager.advance(1800)
  h.manager.Ended()
  h.tick(1800000)
  assert.equal(h.clips.length, 0)
  assert.equal(h.states.length, count)
  assert.equal(h.completed, 0)
})

test('WeChat fallback obtains this lesson from CloudBase, resumes and removes the file', async t => {
  const h = harness(t)
  let removed = 0
  h.cloud.cloudEnabled = () => true
  h.cloud.fetchCloudAudio = async (url, session) => {
    assert.equal(url, remote)
    assert.equal(session, 'evening')
    return { path: downloaded, remove() { removed++ } }
  }
  h.start(29, 'evening', remote)
  h.manager.advance(87)
  h.manager.Error()
  await flush()
  assert.equal(h.downloads.length, 0)
  assert.equal(h.clips[0].src, downloaded)
  assert.equal(h.clips[0].startTime, 87)
  h.clips[0].advance(88)
  h.api.stopBackgroundLesson()
  assert.equal(removed, 1)
  assert.equal(h.completed, 0)
})

test('late cloud audio cannot start after exit and is discarded', async t => {
  const h = harness(t)
  let removed = 0
  h.cloud.cloudEnabled = () => true
  h.cloud.fetchCloudAudio = async () => ({ path: downloaded, remove() { removed++ } })
  h.start(29, 'morning', remote)
  h.manager.Error()
  h.api.stopBackgroundLesson()
  await flush()
  assert.equal(h.clips.length, 0)
  assert.equal(removed, 1)
  assert.equal(h.completed, 0)
})

test('a cloud error leaves the lesson incomplete without a blocked HTTP retry', async t => {
  const h = harness(t)
  h.cloud.cloudEnabled = () => true
  h.cloud.fetchCloudAudio = async () => { throw Error('offline') }
  h.start(29, 'morning', remote)
  h.manager.Error()
  await flush()
  assert.equal(h.downloads.length, 0)
  assert.equal(h.status, 'error')
  assert.equal(h.completed, 0)
})

test('exit during a practice interval prevents the next cue from starting', async t => {
  const h = harness(t, '')
  h.start()
  const clip = await h.load()
  clip.advance(20, 20)
  clip.Ended()
  assert.equal(h.status, 'practice')
  h.api.stopBackgroundLesson()
  h.tick(1800000)
  assert.equal(h.clips.length, 1)
  assert.deepEqual(h.times.at(-1), [20, 1800])
  assert.equal(h.completed, 0)
})
