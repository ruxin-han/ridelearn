import type { AudioCue } from '../data/builtinAudioPlan'

type Events = {
  onTime(seconds: number): void
  onEnd(): void
  onError(message: string): void
}

type LessonEvents = Events & {
  onState(state: 'loading' | 'playing' | 'paused'): void
  onFallback?(): void
  onPracticeEnd?(): void
}

type Listening = { plan: AudioCue[], rate: number }

export function webRecordingUrl(url: string) {
  // Only invalidate RideLearn's published tracks. Leave signed/custom URLs intact.
  return /^https:\/\/ruxin-han\.github\.io\/ridelearn\/(?:deep\/)?audio\/remote-[a-f0-9]{16}-(?:morning|evening)\.m4a$/.test(url)
    ? url + '?v=3' : url
}

// A ride has one continuous recording. Its playhead, not elapsed wall time or
// the last UI step, drives the lesson title, progress and completion.
export function startWebLesson(url: string | undefined, events: LessonEvents, listening?: Listening) {
  const audio = new Audio()
  // Only the three complete blind-listening rounds have a stable timeline.
  // Later examples are interleaved with the teacher's explanation.
  const passages = listening?.plan.filter(c => !c.excerpt && c.path.endsWith('/english.m4a')) ?? []
  const rate = listening && listening.rate >= 0.65 && listening.rate <= 1 ? listening.rate : 1
  let backup: ReturnType<typeof startWebListening> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let paused = false
  let pendingSeek: number | undefined
  let last = 0
  let generation = 0

  function stop() {
    backup?.stop()
    if (closed) return
    closed = true
    clearTimeout(watchdog)
    audio.onloadedmetadata = audio.ondurationchange = audio.onended = audio.onerror = audio.ontimeupdate = null
    audio.onplay = audio.onpause = audio.onwaiting = audio.onseeked = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }

  function fail() {
    if (closed || paused) return
    stop()
    // Keep the bundled English practice usable when the hosted recording
    // cannot start. Never silently restart a lesson already in progress.
    if (listening?.plan.length && !last && pendingSeek === undefined) {
      events.onFallback?.()
      events.onState('playing')
      backup = startWebListening(listening.plan, rate, {
        onTime: events.onTime,
        onError: events.onError,
        onEnd: () => events.onPracticeEnd?.()
      })
    } else {
      events.onError('课程音频未能完整播放，请停车后检查网络并重试。本次未记录完成。')
    }
  }

  function guard() {
    clearTimeout(watchdog)
    watchdog = setTimeout(() => {
      if (audio.currentTime > last && !audio.seeking && pendingSeek === undefined) progress()
      else fail()
    }, 25000)
  }

  function loading() {
    if (closed || paused) return
    events.onState('loading')
    guard()
  }

  function play() {
    if (closed) return
    paused = false
    loading()
    const current = ++generation
    try {
      if (audio.error) return fail()
      audio.play()?.catch(() => { if (current === generation) fail() })
    } catch { fail() }
  }

  function pause() {
    if (closed || paused || audio.ended) return
    paused = true
    generation++
    clearTimeout(watchdog)
    audio.pause()
    events.onState('paused')
  }

  function applySeek() {
    if (closed || pendingSeek === undefined || !Number.isFinite(audio.duration) || !audio.duration) return
    if (pendingSeek >= audio.duration) return fail()
    try {
      audio.currentTime = pendingSeek
      pendingSeek = undefined
    } catch { fail() }
  }

  function progress() {
    if (closed || paused || audio.seeking || pendingSeek !== undefined) return
    const time = audio.currentTime
    if (!Number.isFinite(time) || time <= 0 || time === last) return
    last = time
    if (listening) {
      const inPassage = passages.some(({ at }) => time >= at && time < at + 70.19)
      const speed = inPassage ? rate : 1
      if (audio.playbackRate !== speed) audio.playbackRate = speed
    }
    guard()
    events.onState('playing')
    events.onTime(time)
  }

  audio.onloadedmetadata = audio.ondurationchange = () => {
    // Initial metadata can report zero until the browser sees the media index.
    if (audio.duration > 0 && audio.duration < 1790) return fail()
    applySeek()
  }
  audio.onplay = () => {
    if (!closed && !audio.paused) {
      paused = false
      loading()
    }
  }
  audio.onpause = () => { if (audio.paused) pause() }
  audio.onwaiting = loading
  audio.ontimeupdate = audio.onseeked = progress
  audio.onerror = fail
  audio.onended = () => {
    if (closed || paused || audio.seeking || pendingSeek !== undefined) return
    if (!Number.isFinite(audio.duration) || audio.duration < 1790 || !last ||
        !(audio.currentTime >= audio.duration - 1)) return fail()
    stop()
    events.onEnd()
  }
  if (!url) fail()
  else {
    audio.src = webRecordingUrl(url)
    play()
  }
  return {
    stop, pause,
    resume() { if (paused) play() },
    seek(seconds: number) {
      if (!Number.isFinite(seconds) || seconds < 0 || seconds >= 1800) return
      if (backup) return backup.seek(seconds)
      if (closed || paused) return
      pendingSeek = seconds
      loading()
      applySeek()
    }
  }
}

// Use one media element, unlocked by the original tap, for all three rounds.
// An English system voice and the wording of the lesson are both irrelevant.
export function startWebListening(plan: AudioCue[], rate: number, events: Events) {
  const audio = new Audio()
  const duration = 1800
  let generation = 0
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined

  function reset() {
    generation++
    clearTimeout(timer)
    clearTimeout(watchdog)
    audio.ontimeupdate = audio.onloadedmetadata = audio.onended = audio.onerror = null
    audio.pause()
  }

  function stop() {
    if (stopped) return
    stopped = true
    reset()
    audio.removeAttribute('src')
    audio.load()
  }

  function play(index: number) {
    if (stopped) return
    reset()
    const current = generation
    const cue = plan[index]
    const start = cue.excerpt?.start ?? 0
    const english = cue.path.endsWith('/english.m4a')
    const speed = english && rate >= 0.65 && rate <= 1 ? rate : 1
    let last = -1
    let finished = false

    function fail() {
      if (current !== generation || finished) return
      stop()
      events.onError('英语听力录音未能播放，请停车后检查网络并重试。')
    }
    function guard() {
      clearTimeout(watchdog)
      watchdog = setTimeout(fail, 20000)
    }

    function endCue() {
      if (current !== generation || finished) return
      const end = cue.excerpt?.end ?? audio.duration
      if (!Number.isFinite(end) || end <= start || (english && !cue.excerpt && end < 70)
          || Math.max(last, audio.currentTime) < end - 0.5) return fail()
      finished = true
      clearTimeout(watchdog)
      audio.pause()
      // Advance only the practice gap on a clock. Playback itself is driven
      // by the recording, so buffering can never skip the end of a sentence.
      const next = plan[index + 1]?.at ?? duration
      const advance = (time: number) => {
        if (current !== generation) return
        events.onTime(Math.min(time, next))
        if (time >= next) {
          if (index + 1 < plan.length) return play(index + 1)
          stop()
          return events.onEnd()
        }
        const step = Math.min(1, next - time)
        timer = setTimeout(() => advance(time + step), Math.round(step * 1000))
      }
      advance(cue.at + (end - start) / speed)
    }

    events.onTime(cue.at)
    audio.onerror = fail
    audio.onended = endCue
    audio.onloadedmetadata = () => {
      if (current !== generation || finished) return
      try {
        if (start) audio.currentTime = start
        audio.playbackRate = speed
      } catch { fail() }
    }
    audio.ontimeupdate = () => {
      if (current !== generation || finished || audio.currentTime < start || audio.currentTime <= last) return
      last = audio.currentTime
      if (cue.excerpt && last >= cue.excerpt.end) return endCue()
      guard()
      events.onTime(cue.at + (last - start) / speed)
    }
    guard()
    try {
      audio.src = cue.path
      audio.defaultPlaybackRate = audio.playbackRate = speed
      audio.play()?.catch(fail)
    } catch { fail() }
  }
  play(0)
  return {
    stop,
    seek(seconds: number) {
      const index = plan.findIndex(cue => cue.at >= seconds)
      if (index >= 0) play(index)
    }
  }
}
