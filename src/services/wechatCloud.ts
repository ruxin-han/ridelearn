import type { SyncResponse } from './courseSync'

// The environment ID identifies this app's CloudBase environment. Credentials
// are managed by WeChat. No token, profile or learning history is sent.
const environment = import.meta.env.VITE_WECHAT_CLOUD_ENV
type Session = 'morning' | 'evening'
type CloudAudio = { id: string; session: Session; bytes: number; base64: string; voice?: 'deep' }
type FileHandle = { path: string; remove: () => void; voice?: 'deep' }

declare const wx: {
  env: { USER_DATA_PATH: string }
  cloud: {
    init(options: { env: string; traceUser: boolean }): void
    callFunction(options: { name: string; data: object }): Promise<{ result: unknown }>
  }
  getFileSystemManager(): {
    writeFile(options: { filePath: string; data: string; encoding: 'base64'; success(): void; fail(e: unknown): void }): void
    unlink(options: { filePath: string; fail(): void }): void
  }
}

export function cloudEnabled() {
  // #ifdef MP-WEIXIN
  return !!environment
  // #endif
  // #ifndef MP-WEIXIN
  return false
  // #endif
}

let initialized = false
async function invoke<T>(data: object, timeout: number): Promise<T> {
  if (!environment || typeof wx === 'undefined' || !wx.cloud) throw new Error('微信云开发不可用')
  if (!initialized) {
    wx.cloud.init({ env: environment, traceUser: false })
    initialized = true
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const response = await Promise.race([
      wx.cloud.callFunction({ name: 'ridelearnCourses', data }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('微信课程服务超时')), timeout)
      })
    ])
    return response.result as T
  } finally {
    clearTimeout(timer)
  }
}

export const fetchCloudCatalog = () => invoke<SyncResponse>({ action: 'sync' }, 12000)

let sequence = 0
export async function fetchCloudAudio(source: string, session: Session): Promise<FileHandle> {
  const match = source.match(/\/(deep\/)?audio\/(remote-[a-f0-9]{16})-(morning|evening)\.m4a$/)
  if (!match || match[3] !== session) throw new Error('课程音频标识不匹配')
  const [, deep, id] = match
  const audio = await invoke<CloudAudio>({ action: 'audio', id, session, ...(deep ? { voice: 'deep' } : {}) }, 18000)
  if (audio?.id !== id || audio.session !== session || !Number.isInteger(audio.bytes) ||
      audio.bytes < 1024 || audio.bytes > 1024 * 1024 || typeof audio.base64 !== 'string' ||
      audio.base64.length !== Math.ceil(audio.bytes / 3) * 4) {
    throw new Error('微信课程音频不完整')
  }
  const fs = wx.getFileSystemManager()
  const path = wx.env.USER_DATA_PATH + '/ridelearn-' + Date.now() + '-' + sequence++ + '.m4a'
  const remove = () => fs.unlink({ filePath: path, fail() {} })
  try {
    await new Promise<void>((resolve, reject) => {
      fs.writeFile({ filePath: path, data: audio.base64, encoding: 'base64', success: resolve, fail: reject })
    })
    return deep && audio.voice === 'deep' ? { path, remove, voice: 'deep' } : { path, remove }
  } catch (error) {
    remove()
    throw error
  }
}
