export type BackgroundAudioCallbacks = {
  onEnded?: () => void
  onError?: (message: string) => void
  onTimeUpdate?: (currentTime: number, duration: number) => void
}

type BackgroundAudioManager = ReturnType<typeof uni.getBackgroundAudioManager>

let manager: BackgroundAudioManager | null = null
let callbacks: BackgroundAudioCallbacks = {}
let listenersBound = false
let playbackGeneration = 0
let activeGeneration = 0
let playbackStarted = false

function getManager() {
  if (!manager) manager = uni.getBackgroundAudioManager()
  if (!listenersBound) {
    manager.onEnded(() => {
      // HarmonyOS WeChat can emit a stale ended event while replacing the
      // previous source. Ignore it until this session really starts playing.
      if (!playbackStarted || activeGeneration !== playbackGeneration) return
      playbackStarted = false
      callbacks.onEnded?.()
    })
    manager.onError((error) => callbacks.onError?.(`音频播放失败（${error.errCode}）`))
    manager.onTimeUpdate(() => {
      if ((manager?.currentTime || 0) >= 0.5) playbackStarted = true
      callbacks.onTimeUpdate?.(manager?.currentTime || 0, manager?.duration || 0)
    })
    listenersBound = true
  }
  return manager
}

function audioSource(day: number, session: 'morning' | 'evening', remoteUrl?: string) {
  if (remoteUrl) return remoteUrl
  const week = Math.ceil(day / 7)
  const relativePath = `/week-${week}/static/audio/day-${day}-${session}.m4a`
  // #ifdef MP-WEIXIN
  // BackgroundAudioManager requires a network resource on HarmonyOS/WeChat.
  // The same files are staged to GitHub Pages by publish-knowledge.yml.
  const hostedBase = String(import.meta.env.VITE_KNOWLEDGE_API_BASE || '').replace(/\/$/, '')
  if (hostedBase) return `${hostedBase}${relativePath}`
  // #endif
  // #ifdef APP-PLUS
  return plus.io.convertLocalFileSystemURL(`_www${relativePath}`)
  // #endif
  // #ifndef APP-PLUS
  return relativePath
  // #endif
}

export async function playBackgroundLesson(
  day: number,
  session: 'morning' | 'evening',
  title: string,
  nextCallbacks: BackgroundAudioCallbacks = {},
  remoteUrl?: string
) {
  const generation = ++playbackGeneration
  activeGeneration = generation
  playbackStarted = false
  callbacks = nextCallbacks
  const week = Math.ceil(day / 7)
  // #ifdef MP-WEIXIN
  const hostedBase = String(import.meta.env.VITE_KNOWLEDGE_API_BASE || '').replace(/\/$/, '')
  if (!remoteUrl && !hostedBase) await new Promise<void>((resolve, reject) => {
    const loadSubPackage = (uni as unknown as {
      loadSubPackage: (options: {
        name: string
        success: () => void
        fail: (error: { errMsg?: string }) => void
      }) => void
    }).loadSubPackage
    loadSubPackage({
      name: `week-${week}`,
      success: () => resolve(),
      fail: (error) => reject(new Error(error.errMsg || '课程音频分包加载失败'))
    })
  })
  // #endif
  if (generation !== playbackGeneration) return
  activeGeneration = generation
  playbackStarted = false
  const audio = getManager()
  audio.title = `DAY ${day} · ${title}`
  audio.epname = session === 'morning' ? '骑学 · 去程输入' : '骑学 · 返程输出'
  audio.singer = 'RideLearn 骑学'
  audio.src = audioSource(day, session, remoteUrl)
  audio.play()
}

export function stopBackgroundLesson() {
  activeGeneration = ++playbackGeneration
  playbackStarted = false
  manager?.stop()
  callbacks = {}
}
