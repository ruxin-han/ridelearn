import { audioPackage, builtinAudioPlan, builtinStreamPath, BUILTIN_DURATION, type Narrator } from '../data/builtinAudioPlan'
import { cloudEnabled, fetchCloudAudio } from './wechatCloud'

type Session = 'morning' | 'evening'
type Manager = ReturnType<typeof uni.getBackgroundAudioManager>
type Inner = ReturnType<typeof uni.createInnerAudioContext>
type Mode = 'background' | 'packaged' | 'download'
export type PlaybackState = 'loading' | 'playing' | 'practice' | 'paused' | 'error'
export interface BackgroundAudioCallbacks {
  onOriginalFallback?: () => void
  onState?: (state: PlaybackState, mode: Mode, message?: string) => void
  onTimeUpdate?: (seconds: number, duration: number) => void
  onEnded?: () => void
  onPracticeEnd?: () => void
}

// WeChat returns one manager per app. Bind once, and detach the previous
// session before stopping it: some clients emit stop/ended synchronously.
let manager: Manager | undefined
let active: LessonPlayer | undefined

function getManager() {
  if (!manager) {
    const audio = uni.getBackgroundAudioManager()
    audio.onTimeUpdate(() => active?.progress(audio))
    audio.onError(e => active?.failed(audio, e?.errCode))
    audio.onEnded(() => active?.ended(audio))
    audio.onPause(() => active?.paused(audio))
    audio.onStop(() => active?.stopped(audio))
    audio.onPlay(() => active?.started(audio))
    manager = audio
  }
  return manager
}

// #ifdef MP-WEIXIN
// Use literal cross-package imports so WeChat can include the dependency.
// preDownloadSubpackage is for worker packages, not ordinary page packages.
declare const require: { async?: (path: string) => Promise<unknown> }
// #endif
async function loadAudioPackage(day: number, voice: Narrator): Promise<void> {
  // #ifdef MP-WEIXIN
  const name = audioPackage(day, voice)
  const platform = uni as unknown as { loadSubPackage?: (options: object) => void }
  if (typeof require !== 'undefined' && typeof require.async === 'function') {
    try {
      switch (name) {
        case 'week-1': await require.async('../week-1/static/ready.js'); break
        case 'week-2': await require.async('../week-2/static/ready.js'); break
        case 'week-3': await require.async('../week-3/static/ready.js'); break
        case 'week-4': await require.async('../week-4/static/ready.js'); break
        case 'voice-1': await require.async('../voice-1/static/ready.js'); break
        case 'voice-2': await require.async('../voice-2/static/ready.js'); break
      }
      return
    } catch (error) {
      if (!platform.loadSubPackage) throw error
    }
  }
  return new Promise((resolve, reject) => {
    if (!platform.loadSubPackage) return resolve()
    platform.loadSubPackage({ name, success: () => resolve(), fail: reject })
  })
  // #endif
  // #ifndef MP-WEIXIN
  return Promise.resolve()
  // #endif
}

class LessonPlayer {
  private mode: Mode = 'background'
  private state: PlaybackState = 'loading'
  private source = ''
  private inner?: Inner
  private download?: { abort(): void }
  private cloudFile?: { remove(): void }
  private watchdog?: ReturnType<typeof setTimeout>
  private gap?: ReturnType<typeof setTimeout>
  private position = 0
  private duration = 0
  private pendingSeek?: { target: number; retryWhenReady: boolean }
  private positionAt = Date.now()
  private didStart = false
  private played = false
  private hidden = false
  private clip = 0
  private plan: ReturnType<typeof builtinAudioPlan> = []

  constructor(private day: number, private session: Session, private title: string,
    private callbacks: BackgroundAudioCallbacks, private remote: boolean, private voice: Narrator) {}

  private status(state: PlaybackState, message?: string) {
    this.state = state
    this.callbacks.onState?.(state, this.mode, message)
  }

  private guard(ms = 10000) {
    clearTimeout(this.watchdog)
    // WeChat can throttle JS events while native background audio continues.
    if (this.hidden && this.mode === 'background') return
    this.watchdog = setTimeout(() => {
      if (active === this) this.fallback('超时')
    }, ms)
  }

  start(url: string) {
    if (!url) {
      if (this.remote) return this.error('这门课程缺少音频地址，请刷新课程库后重试。')
      return this.fallback()
    }
    this.source = url
    this.status('loading')
    this.guard()
    try {
      const audio = getManager()
      audio.title = 'DAY ' + this.day + ' · ' + this.title
      audio.epname = this.session === 'morning' ? '骑学 · 去程输入' : '骑学 · 返程输出'
      audio.singer = 'RideLearn 骑学'
      audio.startTime = 0
      // Assigning src starts playback. An immediate play() can race loading.
      audio.src = url
    } catch {
      this.fallback('播放器不可用')
    }
  }

  private owns(audio: Manager | Inner) {
    if (active !== this || this.state === 'error') return false
    if (this.mode !== 'background') return this.inner === audio
    return audio === manager && (!audio.src || audio.src === this.source)
  }

  started(audio: Manager | Inner) {
    if (!this.owns(audio)) return
    if (this.state === 'paused' && (this.mode !== 'background' || audio.paused)) return
    this.didStart = true
    this.guard()
    if (this.state === 'paused') {
      this.positionAt = Date.now()
      this.status('loading')
    }
  }

  progress(audio: Manager | Inner) {
    if (!this.owns(audio) || audio.paused || this.state === 'paused' || !(audio.currentTime > 0)) return
    const excerpt = this.mode === 'packaged' && this.plan[this.clip].excerpt
    if (excerpt && audio.currentTime >= excerpt.end) {
      this.finishClip(excerpt.end - excerpt.start)
      return
    }
    const position = audio.currentTime - (excerpt ? excerpt.start : 0)
    if (position <= 0) return
    // Even after the first valid progress update, the singleton manager
    // can surface a previous track's final timestamp. A locked phone can
    // legitimately report a long gap, bounded by the time since progress.
    if (this.staleFinalPosition(position)) return
    const seek = this.pendingSeek
    if (seek) {
      const beforeTarget = seek.target >= this.position ? position < seek.target : position > seek.target + 1
      if (beforeTarget) {
        // A seek issued before the duration arrived can be ignored by native audio.
        if (seek.retryWhenReady && audio.duration > 0) this.requestSeek(audio, seek.target)
        return
      }
      this.pendingSeek = undefined
    }
    if (this.played && position === this.position) return
    this.played = true
    this.position = position
    this.positionAt = Date.now()
    this.duration = excerpt ? excerpt.end - excerpt.start : audio.duration || this.duration
    this.guard(18000)
    if (this.state !== 'playing') this.status('playing')
    this.report()
  }

  private staleFinalPosition(seconds: number) {
    const elapsed = Math.max(0, Date.now() - this.positionAt) / 1000
    const anchor = this.pendingSeek?.target ?? this.position
    return this.mode === 'background' && seconds >= BUILTIN_DURATION - 10 && seconds > anchor + elapsed + 2
  }

  private report() {
    if (this.mode === 'packaged') {
      this.callbacks.onTimeUpdate?.(this.plan[this.clip].at + this.position, BUILTIN_DURATION)
    } else {
      this.callbacks.onTimeUpdate?.(this.position, this.duration || BUILTIN_DURATION)
    }
  }

  paused(audio: Manager | Inner) {
    if (!this.owns(audio) || !(this.didStart || this.played)) return
    clearTimeout(this.watchdog)
    this.status('paused')
  }

  stopped(audio: Manager) {
    if (this.owns(audio) && (this.didStart || this.played)) this.error('系统已停止播放，本次未记录完成。')
  }

  failed(audio: Manager | Inner, code?: number) {
    if (this.owns(audio)) this.fallback(String(code || '音频错误'))
  }

  ended(audio: Manager | Inner) {
    if (!this.owns(audio) || this.state === 'paused') return
    if (this.staleFinalPosition(audio.currentTime)) return
    if (!this.played && !(this.mode === 'background' && this.didStart && audio.currentTime >= BUILTIN_DURATION - 10)) return
    const excerpt = this.mode === 'packaged' && this.plan[this.clip].excerpt
    const end = Math.max(this.position, (audio.currentTime || 0) - (excerpt ? excerpt.start : 0))
    const length = this.duration || audio.duration
    // A stale end event or a truncated response cannot complete a lesson.
    if (!length || end < length - 2 || (this.mode !== 'packaged' && length < BUILTIN_DURATION - 10)) {
      return this.fallback('音频不完整')
    }
    if (this.mode !== 'packaged') return this.complete()
    if (!excerpt && this.plan[this.clip].path === '/static/audio/english.m4a' && length < 70) {
      return this.error('英文原声不完整，请停车后重新播放。本次未记录完成。')
    }
    this.finishClip(length)
  }

  private finishClip(length: number) {
    clearTimeout(this.watchdog)
    this.played = false
    this.releaseInner()
    this.position = length
    this.status('practice')
    const nextAt = this.plan[this.clip + 1]?.at ?? BUILTIN_DURATION
    // Keep fractional clip lengths from adding up to a minute of timing drift.
    const step = () => {
      const delta = Math.min(1, Math.max(0, nextAt - this.plan[this.clip].at - this.position))
      this.gap = setTimeout(() => {
        if (active !== this || this.state !== 'practice') return
        if (this.hidden) return step()
        this.position += delta
        this.report()
        if (this.plan[this.clip].at + this.position < nextAt) return step()
        if (this.clip + 1 === this.plan.length) this.complete()
        else this.playClip(this.clip + 1)
      }, this.hidden ? 1000 : Math.max(1, Math.round(delta * 1000)))
    }
    step()
  }

  private complete() {
    if (active !== this) return
    stopBackgroundLesson()
    if (this.mode === 'packaged') return this.callbacks.onPracticeEnd?.()
    this.callbacks.onEnded?.()
  }

  private fallback(reason = '') {
    if (active !== this || this.state === 'error' || this.state === 'paused') return
    if (this.mode === 'packaged' || (this.mode === 'download' && this.remote)) {
      const hint = this.remote ? '请检查网络，或先选择内置课程。' : '请联网加载本周音频后重试。'
      return this.error('播放失败（' + reason + '）。' + hint)
    }
    const resumeAt = this.pendingSeek?.target ?? this.position
    this.pendingSeek = undefined
    // Prefer the complete recording to the shorter offline exercise clips.
    // If the stream fails during a seek, retain the requested stage even
    // before the native player reports its first position there.
    const shouldDownload = this.mode === 'background' && !!this.source
    this.mode = shouldDownload ? 'download' : 'packaged'
    this.status('loading')
    this.guard(shouldDownload && cloudEnabled() ? 36000 : 20000)
    this.stopStream()
    if (shouldDownload) {
      this.position = resumeAt
      if (cloudEnabled()) {
        fetchCloudAudio(this.source, this.session, () => this.waitingForDownload()).then(file => {
          if (!this.waitingForDownload()) {
            file.remove()
            return
          }
          this.cloudFile = file
          if (this.voice === 'deep' && file.voice !== 'deep') this.callbacks.onOriginalFallback?.()
          this.playInner(file.path, resumeAt)
        }).catch(() => { if (this.waitingForDownload()) this.fallback('云端音频加载失败') })
        return
      }
      try {
        this.download = uni.downloadFile({
          url: this.source, timeout: 18000,
          success: result => {
            if (!this.waitingForDownload()) return
            if (result.statusCode !== 200 || !result.tempFilePath) return this.fallback('HTTP ' + result.statusCode)
            this.playInner(result.tempFilePath, resumeAt)
          },
          fail: () => { if (this.waitingForDownload()) this.fallback('下载失败') }
        })
      } catch { this.fallback('下载不可用') }
      return
    }
    this.download?.abort()
    this.download = undefined
    this.releaseInner()
    this.cloudFile?.remove()
    this.cloudFile = undefined
    this.plan = builtinAudioPlan(this.day, this.session, this.voice)
    loadAudioPackage(this.day, this.voice).then(() => {
      if (active !== this || this.state === 'error') return
      this.playClip(this.plan.filter(c => c.at <= resumeAt).length - 1)
    }).catch(() => {
      if (active !== this || this.state === 'error') return
      // The English recording and prompts are in the main package. Only
      // the day-specific example requires the weekly download.
      if (this.session !== 'morning' || this.day % 4 !== 1) return this.fallback('分包加载失败')
      this.plan = this.plan.filter(cue => cue.path.startsWith('/static/'))
      this.playClip(this.plan.filter(c => c.at <= resumeAt).length - 1)
    })
  }

  private waitingForDownload() {
    return active === this && this.mode === 'download' && this.state === 'loading' && !this.inner
  }

  private playClip(index: number) {
    this.clip = index
    const cue = this.plan[index]
    this.playInner(cue.path, cue.excerpt?.start ?? 0)
  }

  private playInner(path: string, offset: number) {
    this.releaseInner()
    this.position = this.mode === 'download' ? offset : 0
    this.duration = 0
    this.played = this.didStart = false
    this.status('loading')
    this.guard()
    try {
      const audio = this.inner = uni.createInnerAudioContext()
      audio.onPlay(() => this.started(audio))
      audio.onPause(() => this.paused(audio))
      audio.onTimeUpdate(() => this.progress(audio))
      audio.onEnded(() => this.ended(audio))
      audio.onError(e => this.failed(audio, e?.errCode))
      audio.startTime = offset
      audio.src = path
      if (!this.hidden) audio.play()
      else { clearTimeout(this.watchdog); this.status('paused') }
    } catch { this.fallback('设备无法打开音频') }
  }

  seek(seconds: number) {
    if ((this.state !== 'playing' && this.state !== 'practice') ||
        !Number.isFinite(seconds) || seconds < 0 || seconds >= BUILTIN_DURATION) return
    if (this.mode === 'packaged') {
      const index = this.plan.findIndex(c => c.at >= seconds)
      if (index !== -1) this.playClip(index)
    } else {
      const audio = this.inner || manager
      if (audio) this.requestSeek(audio, seconds)
    }
  }

  private requestSeek(audio: Manager | Inner, target: number) {
    const duration = audio.duration || this.duration
    this.pendingSeek = { target, retryWhenReady: !(duration > 0) }
    this.positionAt = Date.now()
    if (duration > 0 && duration <= target) return this.fallback('音频不完整')
    this.guard(18000)
    try { audio.seek(target) } catch {
      if (duration > 0 && this.owns(audio)) this.fallback('跳转失败')
    }
  }

  setHidden(hidden: boolean) {
    this.hidden = hidden
    if (this.mode === 'background') {
      if (hidden) clearTimeout(this.watchdog)
      else if (this.state === 'playing' || this.state === 'loading') this.guard(18000)
      return
    }
    if (!hidden || !this.inner || this.state === 'error') return
    this.inner.pause()
    clearTimeout(this.watchdog)
    this.status('paused')
  }

  resume() {
    if (this.state !== 'paused') return
    this.positionAt = Date.now()
    this.status('loading')
    this.guard()
    const audio = this.inner || manager
    try { audio?.play() } catch { this.fallback('无法继续播放') }
  }

  private error(message: string) {
    this.status('error', message)
    this.dispose()
  }

  private releaseInner() {
    clearTimeout(this.gap)
    const audio = this.inner
    this.inner = undefined
    audio?.destroy()
  }

  private stopStream() {
    // A failed native player may already have released its resources.
    try {
      if (manager && manager.src === this.source) manager.stop()
    } catch { /* Keep the fallback or exit usable. */ }
  }

  dispose() {
    clearTimeout(this.watchdog)
    this.releaseInner()
    this.download?.abort()
    this.cloudFile?.remove()
    this.cloudFile = undefined
    if (this.mode === 'background') this.stopStream()
  }
}

export function playBackgroundLesson(day: number, session: Session, title: string,
  callbacks: BackgroundAudioCallbacks, remoteUrl?: string, remote = day > 28, voice: Narrator = 'original') {
  stopBackgroundLesson()
  const base = String(import.meta.env.VITE_KNOWLEDGE_API_BASE || '').replace(/\/$/, '')
  const track = remoteUrl?.match(/^https:\/\/ruxin-han\.github\.io\/ridelearn\/(?:deep\/)?audio\/remote-[a-f0-9]{16}-(?:morning|evening)\.m4a$/)
    ? remoteUrl + '?v=3' : remoteUrl
  const url = remote ? track : base && base + builtinStreamPath(day, session, voice)
  active = new LessonPlayer(day, session, title, callbacks, remote, voice)
  active.start(url && /^https:\/\//i.test(url) ? url : '')
}

export function seekBackgroundLesson(seconds: number) { active?.seek(seconds) }
export function resumeBackgroundLesson() { active?.resume() }
export function setPlaybackHidden(hidden: boolean) { active?.setHidden(hidden) }
export function stopBackgroundLesson() {
  const previous = active
  active = undefined
  previous?.dispose()
}
