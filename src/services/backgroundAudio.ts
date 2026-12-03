export type BackgroundAudioCallbacks = {
  onEnded?: () => void
  onError?: (message: string) => void
  onTimeUpdate?: (currentTime: number, duration: number) => void
}

type BackgroundAudioManager = ReturnType<typeof uni.getBackgroundAudioManager>

let manager: BackgroundAudioManager | null = null
let callbacks: BackgroundAudioCallbacks = {}
let listenersBound = false

function getManager() {
  if (!manager) manager = uni.getBackgroundAudioManager()
  if (!listenersBound) {
    manager.onEnded(() => callbacks.onEnded?.())
    manager.onError((error) => callbacks.onError?.(`音频播放失败（${error.errCode}）`))
    manager.onTimeUpdate(() => callbacks.onTimeUpdate?.(manager?.currentTime || 0, manager?.duration || 0))
    listenersBound = true
  }
  return manager
}

function audioSource(day: number, session: 'morning' | 'evening', remoteUrl?: string) {
  if (remoteUrl) return remoteUrl
  const week = Math.ceil(day / 7)
  const relativePath = `/week-${week}/static/audio/day-${day}-${session}.m4a`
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
  callbacks = nextCallbacks
  const week = Math.ceil(day / 7)
  // #ifdef MP-WEIXIN
  if (!remoteUrl) await new Promise<void>((resolve, reject) => {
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
  const audio = getManager()
  audio.title = `DAY ${day} · ${title}`
  audio.epname = session === 'morning' ? '骑学 · 去程输入' : '骑学 · 返程输出'
  audio.singer = 'RideLearn 骑学'
  audio.src = audioSource(day, session, remoteUrl)
  audio.play()
}

export function stopBackgroundLesson() {
  manager?.stop()
  callbacks = {}
}
