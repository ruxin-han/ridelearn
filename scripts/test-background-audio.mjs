// Run with node --test scripts/test-background-audio.mjs. No device or network needed.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'
import { Script } from 'node:vm'
import ts from 'typescript'

// Keep the native target's conditional compilation branch, then substitute Vite's URL.
function compile(file, platform = 'mp-weixin') {
  const excluded = platform === 'mp-weixin'
    ? /\/\/ #ifndef MP-WEIXIN[\s\S]*?\/\/ #endif/g
    : /\/\/ #ifdef MP-WEIXIN[\s\S]*?\/\/ #endif/g
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
    .replace(excluded, '')
    .replaceAll('import.meta.env.VITE_KNOWLEDGE_API_BASE', 'testBase')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  })
  return new Script(outputText, { filename: file })
}
const platforms = ['mp-weixin', 'app']
const players = new Map(platforms.map(p => [p, compile('services/backgroundAudio.ts', p)]))
const plan = {}
compile('data/builtinAudioPlan.ts').runInNewContext({ exports: plan })
const curriculum = {}
compile('data/curriculum.ts').runInNewContext({ exports: curriculum })
const remote = 'https://audio.example.test/remote.m4a'
const downloaded = 'wxfile://tmp/lesson.m4a'
const english = '/static/audio/english.m4a'
const recordingLength = 70.194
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
    Date: { now: () => now },
    setTimeout: schedule, clearTimeout: cancel,
    setInterval: (fn, delay) => schedule(fn, delay, true), clearInterval: cancel,
    tick(ms) {
      const target = now + ms
      let stationary = 0
      while (pending.size) {
        const next = [...pending].sort((a, b) => a.at - b.at)[0]
        if (next.at > target) break
        stationary = next.at === now ? stationary + 1 : 0
        assert(stationary < 100, 'player requeued a timer without advancing the clock')
        now = next.at
        if (next.repeat) next.at += next.delay
        else pending.delete(next)
        next.fn()
      }
      now = target
    }
  }
}

function harness(t, testBase = 'https://audio.example.test/', platform = 'mp-weixin') {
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
      // Exercise the offline path in the packaged playback matrix. The
      // download tests below explicitly opt into a reachable second source.
      if (!run.allowBuiltinDownload && options.url.includes('/static/audio/day-')) {
        options.fail()
        return { abort() {} }
      }
      downloads.push(options)
      return { abort() { options.aborted = true; options.fail() } }
    }
  }
  players.get(platform).runInNewContext({ exports: api, uni, wx: platform === 'mp-weixin' ? uni : undefined, testBase, require, ...timers })
  t.after(() => api.stopBackgroundLesson())
  const run = {
    api, uni, cloud, require, manager, packages, downloads, clips, states, times, tick, completed: 0, exercises: 0,
    get status() { return states.at(-1)?.[0] },
    start(day = 1, session = 'morning', url, voice) {
      api.playBackgroundLesson(day, session, '练习', {
        onOriginalFallback: () => { run.usedOriginal = true },
        onState: (...values) => states.push(values),
        onTimeUpdate: (...values) => times.push(values),
        onEnded: () => { run.completed++ },
        onPracticeEnd: () => { run.exercises++ }
      }, url, undefined, voice)
    },
    async load() {
      if (platform === 'mp-weixin') packages.at(-1).success()
      else assert.equal(packages.length, 0, 'App must use installed audio without WeChat subpackages')
      await flush()
      return clips.at(-1)
    }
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
        assert.deepEqual(other.excerpt, clip.excerpt)
        assert.equal(other.path === clip.path, clip.path === english)
        assert.equal(other.path.split('/').pop(), clip.path.split('/').pop())
        assert(statSync(new URL('../src' + other.path, import.meta.url)).size > 0)
      }
    }
  }
})

test('all seven English mornings begin with three full readings then cover 13 sentences four times', () => {
  for (const day of [1, 5, 9, 13, 17, 21, 25]) {
    for (const voice of ['original', 'deep']) {
      const clips = plan.builtinAudioPlan(day, 'morning', voice)
      const folder = voice === 'original' ? 'audio' : 'deep'
      const openings = [0, 120, 240].flatMap((at, i) => [
        [at, `/static/${folder}/round-${i + 1}.m4a`], [at + 6, english]
      ])
      assert.deepEqual(Array.from(clips.slice(0, 6), c => [c.at, c.path]), openings)
      assert.deepEqual(Array.from(clips.filter(c => c.path === english && !c.excerpt), c => c.at), [6, 126, 246])
      const sentences = clips.filter(c => c.excerpt)
      assert.equal(sentences.length, 52)
      let end = 0
      for (let i = 0; i < 13; i++) {
        const times = [420 + i * 60, 438 + i * 60, 456 + i * 60, 1212 + i * 30]
        const range = sentences[i * 3].excerpt
        assert.equal(range.start, end)
        assert(range.end > range.start)
        end = range.end
        for (const at of times) {
          const cue = sentences.find(c => c.at === at)
          assert.equal(cue?.path, english)
          assert.deepEqual(cue.excerpt, range)
        }
      }
      assert(Math.abs(end - recordingLength) < 0.01)
    }
  }
})

test('on-screen listening prompts change with the audio, including all three rounds and thirteen sentences', () => {
  for (const [round, at] of [0, 120, 240].entries()) {
    for (const position of [at, at + 6, at + 119]) {
      assert(plan.listeningTitle(position).includes(`第 ${round + 1} 轮`))
    }
  }
  for (let i = 0; i < 13; i++) {
    assert(plan.listeningTitle(420 + i * 60).includes(`第 ${i + 1} / 13 句`))
  }
  assert.match(plan.listeningTitle(1200), /跟读/)
  assert.match(plan.listeningTitle(1620), /回忆/)
})

test('male narration uses matching network and packaged tracks across the day 14/15 boundary', async t => {
  const h = harness(t)
  for (const day of [1, 14, 15, 28]) {
    const name = day <= 14 ? 'voice-1' : 'voice-2'
    const path = '/' + name + '/static/audio/day-' + day + '-evening.m4a'
    h.start(day, 'evening', undefined, 'deep')
    assert.equal(h.manager.src, 'https://audio.example.test' + plan.builtinStreamPath(day, 'evening', 'deep'))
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
  assert.equal(h.manager.src, 'https://audio.example.test' + plan.builtinStreamPath(8, 'evening', 'original'))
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
  h.api.setPlaybackHidden(true)
  h.tick(1500000)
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
    assert.equal(h.clips.at(-1).src, plan.builtinAudioPlan(day, 'morning')[0].path)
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
  h.manager.advance(123)
  h.tick(10000)
  h.manager.advance(123)
  h.tick(8001)
  const clip = await h.load()
  assert.match(clip.src, /round-2\.m4a$/)
  clip.advance(1, 4)
  assert.deepEqual(h.times.at(-1), [121, 1800])
  assert.equal(h.completed, 0)
})

test('network error switches to the right week; seek replaces old clips and ignores late events', async t => {
  const h = harness(t)
  h.start(25)
  h.manager.Error({ errCode: 10002 })
  assert.equal(h.packages[0].name, 'week-4')
  const intro = await h.load()
  assert.equal(intro.src, '/static/audio/round-1.m4a')
  intro.advance(1, 5)
  h.api.seekBackgroundLesson(120)
  assert(intro.destroyed)
  assert.match(h.clips.at(-1).src, /round-2\.m4a$/)
  intro.Error()
  intro.Ended()
  h.manager.Ended()
  h.clips.at(-1).advance(1, 5)
  assert.deepEqual(h.times.at(-1), [121, 1800])
  assert.equal(h.status, 'playing')
  assert.equal(h.completed, 0)
})

test('each narrator uses a full background track and automatically starts packaged English at 00:06', async t => {
  const h = harness(t)
  for (const [voice, folder] of [['original', 'audio'], ['deep', 'deep']]) {
    h.start(1, 'morning', undefined, voice)
    assert.equal(h.manager.src, 'https://audio.example.test' + plan.builtinStreamPath(1, 'morning', voice))
    h.manager.Error()
    const prompt = await h.load()
    assert.equal(prompt.src, `/static/${folder}/round-1.m4a`)
    prompt.advance(4.75, 4.75)
    prompt.Ended()
    h.tick(1249)
    assert.equal(h.clips.at(-1), prompt)
    h.tick(1)
    const passage = h.clips.at(-1)
    assert.equal(passage.src, english)
    assert.equal(passage.startTime, 0)
    assert.equal(passage.playCalls, 1)
    passage.advance(1, recordingLength)
    assert.deepEqual(h.times.at(-1), [7, 1800])
    h.api.stopBackgroundLesson()
    assert(passage.destroyed)
    assert.equal(h.completed, 0)
  }
})

// Use the shipped M4A container durations for simulated native time updates.
// All current assets have a version-0 MP4 movie header. No external decoder is needed.
const durations = new Map()
function duration(path) {
  if (!durations.has(path)) {
    const file = readFileSync(new URL('../src' + path, import.meta.url))
    const header = file.indexOf('mvhd')
    assert(header > 0 && file[header + 4] === 0, path)
    const length = file.readUInt32BE(header + 20) / file.readUInt32BE(header + 16)
    assert(Number.isFinite(length) && length > 0, path)
    durations.set(path, length)
  }
  return durations.get(path)
}

function* courses() {
  assert.equal(curriculum.lessons.length, 28)
  for (const lesson of curriculum.lessons) {
    for (const session of ['morning', 'evening']) {
      const offsets = []
      let elapsed = 0
      for (const step of lesson[session]) {
        offsets.push(elapsed)
        elapsed += Number(step.match(/(\d+)\s*分钟/)[1]) * 60
      }
      assert.equal(elapsed, 1800)
      assert.equal(offsets.length, 4)
      for (const voice of ['original', 'deep']) {
        const folder = voice === 'deep' ? 'voice-' + Math.ceil(lesson.day / 14) : 'week-' + lesson.week
        const listening = lesson.track === 'english' && session === 'morning'
        const path = '/' + folder + '/static/audio/' + lesson.id + '-' + session + '.m4a'
        const url = 'https://audio.example.test' + plan.builtinStreamPath(lesson.day, session, voice)
        const schedule = plan.builtinAudioPlan(lesson.day, session, voice)
        for (const start of offsets) assert(schedule.some(cue => cue.at === start), path + ' at ' + start)
        yield { day: lesson.day, session, voice, schedule, offsets, folder, url, listening }
      }
    }
  }
}

function pauseAndResume(h, audio) {
  const last = h.times.at(-1)
  if (audio === h.manager) audio.pause()
  else h.api.setPlaybackHidden(true)
  assert(audio.paused)
  h.tick(60000)
  assert.equal(h.status, 'paused')
  assert.equal(h.times.at(-1), last)
  h.api.setPlaybackHidden(false)
  const calls = audio.playCalls
  h.api.resumeBackgroundLesson()
  assert.equal(audio.playCalls, calls + 1)
}

function playPackaged(h, { schedule, listening, url }) {
  for (const [i, clip] of schedule.entries()) {
    const audio = h.clips[i]
    assert.equal(audio?.src, clip.path, url + ' at ' + clip.at)
    assert.equal(audio.playCalls, 1)
    const start = clip.excerpt?.start ?? 0
    const length = duration(clip.path)
    const end = clip.excerpt?.end ?? length
    assert.equal(audio.startTime, start)
    const lengthMs = Math.round((end - start) * 1000)
    let elapsed = 0
    while (elapsed + 1000 < lengthMs) {
      h.tick(1000)
      elapsed += 1000
      audio.advance(start + elapsed / 1000, length)
      assert.equal(h.status, 'playing')
      if (elapsed === 1000) {
        assert.deepEqual(h.times.at(-1), [clip.at + 1, 1800])
        if (i === 0) pauseAndResume(h, audio)
      }
    }
    h.tick(lengthMs - elapsed)
    audio.advance(end, length)
    if (clip.excerpt) assert(audio.destroyed, 'the sentence must stop before the rest of the recording')
    audio.Ended()
    assert.equal(h.status, 'practice')
    assert.equal(h.completed, 0)
    const next = schedule[i + 1]?.at ?? 1800
    const gapMs = Math.round((next - clip.at - (end - start)) * 1000)
    assert(gapMs > 0, url + ' overlaps the next cue at ' + next)
    h.tick(gapMs - 1)
    assert.equal(h.clips.length, i + 1)
    assert.equal(h.completed, 0)
    h.tick(1)
    assert.deepEqual(h.times.at(-1), [next, 1800])
  }
  if (listening) {
    const prompts = h.clips.slice(0, 6).map(c => c.src.split('/').at(-1))
    assert.deepEqual(prompts, ['round-1.m4a', 'english.m4a', 'round-2.m4a', 'english.m4a', 'round-3.m4a', 'english.m4a'])
    assert.equal(h.clips.filter(c => c.src === english).length, 3 + 52)
  }
  assert(h.clips.every(audio => audio.destroyed))
  h.clips.at(-1).Ended()
  h.clips.at(-1).Error()
}

function playStream(h) {
  h.manager.Play()
  for (let second = 1; second <= 1800; second++) {
    h.tick(1000)
    h.manager.advance(second)
    assert.equal(h.status, 'playing')
    if (second === 1) pauseAndResume(h, h.manager)
    if (second === 2) h.api.setPlaybackHidden(true)
    if (second === 1750) h.api.setPlaybackHidden(false)
  }
  assert.equal(h.completed, 0)
  h.manager.Ended()
  h.manager.Ended()
  h.manager.Error()
  assert.equal(h.clips.length, 0)
  assert.equal(h.packages.length, 0)
}

for (const platform of platforms) {
  for (const mode of ['packaged', 'background']) {
    const packaged = mode === 'packaged'
    test(platform + ' ' + mode + ': 112 sessions, all four stages, pause and resume, credit only full recordings', async t => {
      const h = harness(t, undefined, platform)
      let count = 0
      for (const course of courses()) {
        const { day, session, voice, folder, url, offsets } = course
        h.start(day, session, undefined, voice)
        assert.equal(h.manager.src, url)
        if (packaged) {
          h.tick(10001) // Stalled startup falls back to the local copy.
          if (platform === 'mp-weixin') assert.equal(h.packages.at(-1).name, folder)
          await h.load()
          playPackaged(h, course)
        } else {
          playStream(h)
        }
        h.tick(60000)
        assert.equal(h.completed, packaged ? 0 : 1, url)
        assert.equal(h.exercises, packaged ? 1 : 0, url)
        assert(!h.states.some(([state]) => state === 'error'), url)
        assert(h.times.every(([at, total], i) => total === 1800 && (!i || at > h.times[i - 1][0])), url)
        for (const start of [...offsets.slice(1), 1800]) assert(h.times.some(([at]) => at === start), url)
        h.completed = h.exercises = 0
        for (const log of [h.times, h.states, h.clips, h.packages]) log.length = 0
        count++
      }
      assert.equal(count, 112)
    })

    test(platform + ' ' + mode + ': all 112 sessions seek to the next three stages and exit without credit', async t => {
      const h = harness(t, packaged ? '' : undefined, platform)
      for (const { day, session, voice, offsets, schedule, url } of courses()) {
        h.start(day, session, undefined, voice)
        let audio = packaged ? await h.load() : h.manager
        audio.advance(1, packaged ? duration(audio.src) : 1800)
        for (const start of offsets.slice(1)) {
          h.api.seekBackgroundLesson(start)
          if (packaged) {
            assert(audio.destroyed, url)
            audio.Ended()
            audio = h.clips.at(-1)
            assert.equal(audio.src, schedule.find(cue => cue.at === start).path, url)
            audio.advance(1, duration(audio.src))
          } else {
            assert.equal(audio.lastSeek, start, url)
            audio.advance(start + 1)
          }
          assert.deepEqual(h.times.at(-1), [start + 1, 1800], url)
        }
        h.api.stopBackgroundLesson()
        audio.advance(1800)
        audio.Ended()
        h.tick(1800000)
        assert.equal(h.completed, 0, url)
        assert(!h.states.some(([state]) => state === 'error'), url)
      }
    })
  }
}

test('hidden packaged playback pauses; background practice does not advance silently', async t => {
  const h = harness(t, '')
  h.start()
  const audio = await h.load()
  audio.advance(2, 5)
  h.api.setPlaybackHidden(true)
  assert(audio.paused)
  h.tick(60000)
  assert.equal(h.status, 'paused')
  h.api.setPlaybackHidden(false)
  h.api.resumeBackgroundLesson()
  audio.advance(5, 5)
  audio.Ended()
  h.api.setPlaybackHidden(true)
  h.tick(60000)
  assert.equal(h.clips.length, 1)
  assert.deepEqual(h.times.at(-1), [5, 1800])
  h.api.setPlaybackHidden(false)
  h.tick(1000)
  assert.equal(h.clips.length, 2)
  assert.equal(h.clips.at(-1).src, english)
})

test('hiding at the exact changeover waits for foreground without spinning or skipping English', async t => {
  const h = harness(t, '')
  h.start()
  const prompt = await h.load()
  prompt.advance(6, 6)
  prompt.Ended()
  h.api.setPlaybackHidden(true)
  h.tick(60000)
  assert.equal(h.clips.length, 1)
  h.api.setPlaybackHidden(false)
  h.tick(1000)
  assert.equal(h.clips.length, 2)
  assert.equal(h.clips.at(-1).src, english)
  assert.equal(h.completed, 0)
})

test('a nonzero sentence offset survives pause and resume, then exit cancels the queued repetition', async t => {
  const h = harness(t)
  h.start(5, 'morning', undefined, 'deep')
  h.manager.advance(481)
  h.manager.Error()
  const sentence = await h.load()
  assert.equal(sentence.src, english)
  assert.equal(sentence.startTime, 4.87)
  sentence.advance(5.87, recordingLength)
  assert.deepEqual(h.times.at(-1), [481, 1800])
  h.api.setPlaybackHidden(true)
  assert(sentence.paused)
  h.tick(60000)
  assert.equal(h.status, 'paused')
  h.api.setPlaybackHidden(false)
  h.api.resumeBackgroundLesson()
  assert.equal(sentence.playCalls, 2)
  sentence.advance(10.68, recordingLength)
  assert.equal(h.status, 'playing')
  sentence.advance(10.72, recordingLength)
  assert(sentence.destroyed)
  assert.equal(h.status, 'practice')
  sentence.Ended()
  sentence.Error()
  h.tick(12179)
  assert.equal(h.clips.length, 1)
  h.api.stopBackgroundLesson()
  h.tick(1800000)
  assert.equal(h.clips.length, 1)
  assert.equal(h.completed, 0)
})

test('an early ended event within a sentence cannot consume the full recording or advance the lesson', async t => {
  const h = harness(t, '')
  h.start()
  const prompt = await h.load()
  prompt.advance(2, 5)
  h.api.seekBackgroundLesson(1242)
  const sentence = h.clips.at(-1)
  assert.equal(sentence.startTime, 4.87)
  sentence.advance(5.87, recordingLength)
  sentence.Ended()
  h.tick(1800000)
  assert.equal(h.status, 'error')
  assert.equal(h.clips.length, 2)
  assert.equal(h.completed, 0)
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
  clip.advance(5, 5)
  clip.Ended()
  assert.equal(h.status, 'practice')
  h.api.stopBackgroundLesson()
  h.tick(1800000)
  assert.equal(h.clips.length, 1)
  assert.deepEqual(h.times.at(-1), [5, 1800])
  assert.equal(h.completed, 0)
})

test('English still plays from the main package when the weekly example fails to download', async t => {
  const h = harness(t)
  h.start(1, 'morning')
  h.manager.Error()
  h.packages[0].fail()
  await flush()
  const intro = h.clips.at(-1)
  assert.equal(intro.src, '/static/audio/round-1.m4a')
  intro.advance(5, 5)
  intro.Ended()
  h.tick(1000)
  assert.equal(h.clips.at(-1).src, english)
  assert.equal(h.completed, 0)
})

test('a partial bundled English recording cannot be counted as a completed round', async t => {
  const h = harness(t)
  h.start(1, 'morning')
  h.manager.advance(7)
  h.manager.Error()
  const passage = await h.load()
  assert.equal(passage.src, english)
  passage.advance(4, 4)
  passage.Ended()
  h.tick(1800000)
  assert.equal(h.status, 'error')
  assert.equal(h.clips.length, 1)
  assert.equal(h.completed, 0)
})

for (const platform of platforms) {
  test(platform + ': late play, error, progress and end callbacks must not override pause', t => {
    const h = harness(t, undefined, platform)
    h.allowBuiltinDownload = true
    h.start(2)
    h.manager.advance(15)
    h.manager.pause()
    h.manager.Play() // Native paused flag has not changed.
    h.manager.currentTime = 1800
    h.manager.TimeUpdate()
    h.manager.Error({ errCode: 10002 })
    h.manager.Ended()
    h.tick(60000)
    assert.equal(h.status, 'paused')
    assert.deepEqual(h.times, [[15, 1800]])
    assert.equal(h.downloads.length, 0)
    assert.equal(h.packages.length, 0)
    assert.equal(h.completed, 0)
    h.api.resumeBackgroundLesson()
    h.manager.advance(16)
    assert.equal(h.status, 'playing')
  })

  test(platform + ': late duration metadata retries an unacknowledged seek only once', t => {
    const h = harness(t, undefined, platform)
    h.start(2)
    h.manager.advance(1, 0)
    const attempts = []
    h.manager.seek = seconds => { attempts.push(seconds) }
    h.api.seekBackgroundLesson(120)
    h.manager.advance(2, 0)
    assert.deepEqual(attempts, [120])
    h.manager.advance(3, 1800)
    h.manager.advance(4, 1800)
    assert.deepEqual(attempts, [120, 120])
    assert.deepEqual(h.times, [[1, 1800]])
    h.manager.advance(120)
    assert.deepEqual(h.times.at(-1), [120, 1800])
    h.api.seekBackgroundLesson(1800)
    h.api.seekBackgroundLesson(-1)
    h.api.seekBackgroundLesson(NaN)
    assert.equal(attempts.length, 2)
  })

  test(platform + ': a stream error between seek and acknowledgement resumes at the new stage', async t => {
    for (const scenario of ['old time', 'no callback', 'new time', 'throw']) {
      const h = harness(t, undefined, platform)
      h.start(2)
      h.manager.advance(1, 0)
      h.manager.duration = 1800
      if (scenario === 'throw') h.manager.seek = () => { throw Error('decoder busy') }
      h.api.seekBackgroundLesson(120)
      if (scenario === 'old time') h.manager.advance(2)
      if (scenario === 'no callback') h.manager.currentTime = 120
      if (scenario === 'new time') h.manager.advance(120)
      if (scenario !== 'throw') assert.equal(h.manager.lastSeek, 120)
      h.manager.Error()
      const clip = await h.load()
      clip.advance(1, 6)
      assert.deepEqual(h.times.at(-1), [121, 1800], scenario)
      assert.equal(h.completed, 0)
    }
  })

  test(platform + ': prefer the full recording to the offline clips even after a dropped seek', t => {
    const h = harness(t, undefined, platform)
    h.allowBuiltinDownload = true
    h.start(2)
    h.manager.advance(8)
    h.api.seekBackgroundLesson(120)
    h.manager.Error()
    assert.equal(h.downloads[0].url, h.manager.src)
    h.downloads[0].success({ statusCode: 200, tempFilePath: downloaded })
    const audio = h.clips[0]
    assert.equal(audio.src, downloaded)
    assert.equal(audio.startTime, 120)
    audio.advance(121)
    assert.deepEqual(h.times.at(-1), [121, 1800])
    assert.equal(h.packages.length, 0)
    audio.advance(1800)
    audio.Ended()
    assert.equal(h.completed, 1)
  })

  test(platform + ': a download error before the first time update still preserves the seek target', async t => {
    const h = harness(t, undefined, platform)
    h.allowBuiltinDownload = true
    h.start(2)
    h.manager.advance(9)
    h.api.seekBackgroundLesson(120)
    h.manager.Error()
    h.downloads[0].success({ statusCode: 200, tempFilePath: downloaded })
    h.clips[0].Error()
    const offline = await h.load()
    offline.advance(1, 6)
    assert.deepEqual(h.times.at(-1), [121, 1800])
    assert.equal(h.completed, 0)
  })

  test(platform + ': a late first progress or final event after lock counts exactly once', t => {
    for (const first of [1790, 1799, 1800, null]) {
      const h = harness(t, undefined, platform)
      h.start(2)
      h.manager.play()
      h.api.setPlaybackHidden(true)
      h.tick((first ?? 1800) * 1000)
      if (first !== null) {
        h.manager.advance(first)
        h.tick((1800 - first) * 1000)
        h.manager.advance(1800)
      }
      assert.equal(h.completed, 0)
      h.manager.duration = h.manager.currentTime = 1800
      h.manager.paused = true
      h.manager.Ended()
      h.manager.Ended()
      h.api.setPlaybackHidden(false)
      h.tick(60000)
      assert.equal(h.completed, 1)
      assert.equal(h.clips.length, 0)
    }
  })

  test(platform + ': elapsed lock time alone, a paused track or an immediate stale end cannot earn credit', t => {
    for (const scenario of ['short', 'no end position', 'paused']) {
      const h = harness(t, undefined, platform)
      h.start(2)
      h.manager.play()
      h.api.setPlaybackHidden(true)
      if (scenario === 'paused') h.manager.pause()
      h.tick(scenario === 'short' ? 1000 : 1800000)
      h.manager.currentTime = scenario === 'no end position' ? 0 : 1800
      h.manager.duration = 1800
      h.manager.TimeUpdate()
      h.manager.Ended()
      assert.equal(h.completed, 0)
    }
  })
}

test('download timeout falls back to the requested offline cue and ignores late success', async t => {
  const h = harness(t)
  h.allowBuiltinDownload = true
  h.start(2)
  h.manager.advance(8)
  h.api.seekBackgroundLesson(120)
  h.manager.Error()
  h.tick(20001)
  assert(h.downloads[0].aborted)
  h.downloads[0].success({ statusCode: 200, tempFilePath: downloaded })
  const audio = await h.load()
  audio.advance(1, 6)
  assert.equal(h.clips.length, 1)
  assert.deepEqual(h.times.at(-1), [121, 1800])
  assert.equal(h.completed, 0)
})

test('CloudBase can rescue a full built-in recording, cancel unfinished retrieval and clean up on exit', async t => {
  const h = harness(t)
  let removed = 0
  h.cloud.cloudEnabled = () => true
  h.cloud.fetchCloudAudio = async (source, session, active) => {
    assert.equal(source, h.manager.src)
    assert.equal(session, 'morning')
    assert(active())
    return { path: downloaded, remove() { removed++ } }
  }
  h.start(2)
  h.manager.advance(8)
  h.api.seekBackgroundLesson(120)
  h.manager.Error()
  await flush()
  assert.equal(h.clips.at(-1).src, downloaded)
  assert.equal(h.clips.at(-1).startTime, 120)
  assert.equal(h.packages.length, 0)
  assert.equal(h.downloads.length, 0)
  h.api.stopBackgroundLesson()
  assert.equal(removed, 1)

  let pending
  h.cloud.fetchCloudAudio = (_url, _session, active) => {
    pending = active
    return Promise.resolve({ path: downloaded, remove() { removed++ } })
  }
  h.start(3)
  h.manager.Error()
  assert(pending())
  h.api.stopBackgroundLesson()
  assert(!pending())
  await flush()
  assert.equal(removed, 2)
  assert.equal(h.clips.length, 1)
})

test('only official unversioned remote tracks receive the new playback version', t => {
  const h = harness(t)
  const url = 'https://ruxin-han.github.io/ridelearn/audio/remote-0123456789abcdef-morning.m4a'
  for (const base of [url, url.replace('/audio/', '/deep/audio/')]) {
    h.start(29, 'morning', base)
    assert.equal(h.manager.src, base + '?v=3')
    for (const unmodified of [base + '?v=3', base.replace('ruxin-han.github.io', 'example.org'), base + '?id=signed']) {
      h.start(29, 'morning', unmodified)
      assert.equal(h.manager.src, unmodified)
    }
  }
})

for (const platform of platforms) {
  test(platform + ': an out-of-order end after real playback or a pending seek cannot award completion', t => {
    for (const pending of [false, true]) {
      const h = harness(t, undefined, platform)
      h.start(2)
      h.manager.advance(1)
      if (pending) h.api.seekBackgroundLesson(120)
      h.manager.currentTime = 1800
      h.manager.Ended()
      h.manager.TimeUpdate()
      h.manager.Ended()
      assert.equal(h.completed, 0)
      assert.deepEqual(h.times, [[1, 1800]])
      assert.equal(h.status, 'playing')
      const anchor = pending ? 120 : 1
      h.manager.advance(anchor + 1)
      assert.equal(h.times.at(-1)[0], anchor + 1)
      h.api.setPlaybackHidden(true)
      h.tick((1800 - anchor - 1) * 1000)
      h.manager.currentTime = 1800
      h.manager.Ended()
      assert.equal(h.completed, 1)
    }
  })
}
