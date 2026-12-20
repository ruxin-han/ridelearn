import type { Narrator } from '../data/builtinAudioPlan'
import type { Lesson } from '../data/curriculum'

export type { Narrator }
export const narrators = [
  { id: 'original', label: '原版旁白', sample: '/static/audio/ready.m4a' },
  { id: 'deep', label: '沉稳男声', sample: '/static/deep/ready.m4a' }
] as const

export const narratorKey = 'ridelearn-narrator'
export function readNarrator(): Narrator {
  try {
    return uni.getStorageSync(narratorKey) === 'deep' ? 'deep' : 'original'
  } catch {
    return 'original'
  }
}

export function narratorLabel(id: Narrator) {
  return narrators.find(item => item.id === id)!.label
}

export function lessonNarration(lesson: Lesson, session: 'morning' | 'evening', voice: Narrator) {
  const original = lesson.audio?.[session]
  if (!lesson.remote || voice === 'original') return { voice, url: original }
  const alternate = lesson.deepAudio?.[session]
  // A second track may only be supplied by the same publisher for this exact course and leg.
  if (typeof original === 'string' && /^https:\/\//.test(original) && /^remote-[a-f0-9]{16}$/.test(lesson.id) &&
      original.endsWith('/audio/' + lesson.id + '-' + session + '.m4a') &&
      alternate === original.replace(/\/audio\/([^/]+)$/, '/deep/audio/$1')) {
    return { voice, url: alternate }
  }
  return { voice: 'original' as const, url: original }
}

// H5 uses the browser's Chinese speech engine for both the sample and live
// feedback. English passages keep the original pronunciation and speed.
// #ifdef H5
export function chineseSpeech(text: string, voice: Narrator) {
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = 'zh-CN'
  utterance.rate = 0.92
  if (voice === 'deep') {
    const male = window.speechSynthesis.getVoices().find(v =>
      /^zh[-_](cn|hans)/i.test(v.lang) && /li[- ]?mu|yun(xi|yang|jian)|kangkang|yunjhe|男声|\bmale\b/i.test(v.name))
    if (male) utterance.voice = male
    utterance.pitch = male ? 0.94 : 0.76
  }
  return utterance
}
// #endif

export type SampleState = 'loading' | 'playing' | 'ended' | 'error'

// An audition owns its player. Never attach it to the lesson manager or
// let a late event from an older sample confirm a different selection.
export function previewNarrator(id: Narrator, change: (state: SampleState) => void) {
  let live = true
  let didPlay = false
  let release = () => {}
  const timer = setTimeout(() => finish('error'), 15000)
  function stop() {
    if (!live) return
    live = false
    clearTimeout(timer)
    release()
  }
  function finish(state: 'ended' | 'error') {
    if (!live) return
    stop()
    change(didPlay ? state : 'error')
  }
  const started = () => {
    if (!live) return
    didPlay = true
    change('playing')
  }
  change('loading')
  try {
    // #ifdef H5
    // Do not confirm a pre-recorded sample if the live browser narrator
    // cannot speak it. Some browsers load their voice list on first use.
    if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
      const synth = window.speechSynthesis
      synth.cancel()
      const speech = chineseSpeech('接下来留时间让你自己思考。遇到复杂路况，先专注道路，等安全了再继续。', id)
      speech.onstart = started
      speech.onend = () => finish('ended')
      speech.onerror = () => finish('error')
      release = () => synth.cancel()
      synth.speak(speech)
    } else finish('error')
    // #endif
    // #ifndef H5
    const audio = uni.createInnerAudioContext()
    release = () => audio.destroy()
    audio.onPlay(started)
    audio.onEnded(() => finish('ended'))
    audio.onError(() => finish('error'))
    audio.src = narrators.find(item => item.id === id)!.sample
    audio.play()
    // #endif
  } catch { finish('error') }
  return stop
}
