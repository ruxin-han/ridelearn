import { audioPackage, builtinAudioPlan, BUILTIN_DURATION, type Narrator } from '../data/builtinAudioPlan'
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
  private gap?: ReturnType<typeof setInterval>
  private position = 0
  private duration = 0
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
    this.didStart = true
    this.guard()
    if (this.state === 'paused') this.status('loading')
  }

  progress(audio: Manager | Inner) {
    if (!this.owns(audio) || audio.paused || this.state === 'paused' || !(audio.currentTime > 0)) return
    const position = audio.currentTime
    // Some clients briefly expose the previous track's final timestamp after
    // replacing src. A new stream always starts at zero.
    if (this.mode === 'background' && !this.played && position >= BUILTIN_DURATION - 10) return
    if (this.played && position === this.position) return
    this.played = true
    this.position = position
    this.duration = audio.duration || this.duration
    this.guard(18000)
    if (this.state !== 'playing') this.status('playing')
    this.report()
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
    if (!this.owns(audio) || !this.played) return
    const end = Math.max(this.position, audio.currentTime || 0)
    const length = this.duration || audio.duration
    // A stale end event or a truncated response cannot complete a lesson.
    if (!length || end < length - 2 || (this.mode !== 'packaged' && length < BUILTIN_DURATION - 10)) {
      return this.fallback('音频不完整')
    }
    clearTimeout(this.watchdog)
    this.played = false
    if (this.mode !== 'packaged') return this.complete()
    this.releaseInner()
    this.position = length
    this.status('practice')
    this.gap = setInterval(() => {
      if (active !== this || this.hidden || this.state !== 'practice') return
      this.position++
      this.report()
      const elapsed = this.plan[this.clip].at + this.position
      if (elapsed >= (this.plan[this.clip + 1]?.at ?? BUILTIN_DURATION)) {
        clearInterval(this.gap)
        if (this.clip + 1 === this.plan.length) this.complete()
        else this.playClip(this.clip + 1)
      }
    }, 1000)
  }

  private complete() {
    if (active !== this) return
    stopBackgroundLesson()
    this.callbacks.onEnded?.()
  }

  private fallback(reason = '') {
    if (active !== this || this.state === 'error') return
    if (this.mode !== 'background') {
      const hint = this.remote ? '请检查网络，或先选择内置课程。' : '请联网加载本周音频后重试。'
      return this.error('播放失败（' + reason + '）。' + hint)
    }
    const resumeAt = this.position
    this.mode = this.remote ? 'download' : 'packaged'
    this.status('loading')
    this.guard(20000)
    this.stopStream()
    if (this.remote) {
      if (cloudEnabled()) {
        fetchCloudAudio(this.source, this.session).then(file => {
          if (active !== this || this.state === 'error') {
            file.remove()
            return
          }
          this.cloudFile = file
          if (this.voice === 'deep' && file.voice !== 'deep') this.callbacks.onOriginalFallback?.()
          this.playInner(file.path, resumeAt)
        }).catch(() => this.fallback('云端音频加载失败'))
        return
      }
      try {
        this.download = uni.downloadFile({
          url: this.source, timeout: 18000,
          success: result => {
            if (active !== this || this.state === 'error') return
            if (result.statusCode !== 200 || !result.tempFilePath) return this.fallback('HTTP ' + result.statusCode)
            this.playInner(result.tempFilePath, resumeAt)
          },
          fail: () => { if (this.state !== 'error') this.fallback('下载失败') }
        })
      } catch { this.fallback('下载不可用') }
      return
    }
    this.plan = builtinAudioPlan(this.day, this.session, this.voice)
    loadAudioPackage(this.day, this.voice).then(() => {
      if (active !== this || this.state === 'error') return
      this.playClip(this.plan.filter(c => c.at <= resumeAt).length - 1)
    }).catch(() => this.fallback('分包加载失败'))
  }

  private playClip(index: number) {
    this.clip = index
    this.playInner(this.plan[index].path, 0)
  }

  private playInner(path: string, offset: number) {
    this.releaseInner()
    this.position = this.duration = 0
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
    if (!this.played && this.state !== 'practice') return
    if (this.mode === 'packaged') {
      const index = this.plan.findIndex(c => c.at >= seconds)
      if (index !== -1) this.playClip(index)
    } else {
      const audio = this.inner || manager
      if (audio && this.duration > seconds) audio.seek(seconds)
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
    clearInterval(this.gap)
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
  const url = remote ? remoteUrl : base && base + builtinAudioPlan(day, session, voice)[0].path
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
