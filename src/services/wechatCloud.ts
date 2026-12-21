import type { SyncResponse } from './courseSync'

// The environment ID identifies this app's CloudBase environment. Credentials
// are managed by WeChat. No token, profile or learning history is sent.
const environment = import.meta.env.VITE_WECHAT_CLOUD_ENV
type Session = 'morning' | 'evening'
type CloudAudio = { id: string; session: Session; bytes: number; base64: string; voice?: 'deep' }
type AudioPart = CloudAudio & { part: number; total: number; revision: string }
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
async function legacyAudio(source: string, session: Session) {
  const match = source.match(/\/(deep\/)?audio\/(remote-[a-f0-9]{16})-(morning|evening)\.m4a$/)
  if (!match || match[3] !== session) throw new Error('课程音频标识不匹配')
  const [, deep, id] = match
  const audio = await invoke<CloudAudio>({ action: 'audio', id, session, ...(deep ? { voice: 'deep' } : {}) }, 18000)
  if (audio?.id !== id || audio.session !== session || !Number.isInteger(audio.bytes) ||
      audio.bytes < 1024 || audio.bytes > 1024 * 1024 || typeof audio.base64 !== 'string' ||
      audio.base64.length !== Math.ceil(audio.bytes / 3) * 4) {
    throw new Error('微信课程音频不完整')
  }
  return deep ? audio : { ...audio, voice: undefined }
}

// This size must match the deployed function. Full parts are a multiple of
// three bytes so their base64 strings can be joined without intermediate padding.
const partSize = 576 * 1024
const trackLimit = 6 * 1024 * 1024
async function fullRecording(source: string, session: Session, active: () => boolean): Promise<CloudAudio> {
  const match = source.match(/\/(deep\/|(?:week-[1-4]|voice-[12])\/static\/)?audio\/(remote-[a-f0-9]{16}|day-(?:[1-9]|1\d|2[0-8]))-(morning|evening)\.m4a\?v=3$/)
  if (!match || match[3] !== session) throw new Error('课程音频标识不匹配')
  const [, folder = '', id] = match
  const deep = folder === 'deep/' || folder.startsWith('voice-')
  const day = Number(id.slice(4))
  const expected = id.startsWith('day-')
    ? (deep ? 'voice-' + Math.ceil(day / 14) : 'week-' + Math.ceil(day / 7)) + '/static/'
    : deep ? 'deep/' : ''
  if (folder !== expected) throw new Error('课程音频目录不匹配')
  const request = async (part: number, useDeep: boolean) => {
    if (!active()) throw new Error('已退出课程')
    const piece = await invoke<AudioPart>({ action: 'audioPart', id, session, part, ...(useDeep ? { voice: 'deep' } : {}) }, 8000)
    if (!active()) throw new Error('已退出课程')
    if (piece?.id !== id || piece.session !== session || piece.part !== part ||
        (piece.voice !== undefined && (!useDeep || piece.voice !== 'deep')) ||
        !Number.isInteger(piece.total) || piece.total < 1024 || piece.total > trackLimit ||
        typeof piece.revision !== 'string' || (!piece.revision && piece.total > partSize) ||
        piece.bytes !== Math.min(partSize, piece.total - part * partSize) || piece.bytes <= 0 ||
        typeof piece.base64 !== 'string' || piece.base64.length !== Math.ceil(piece.bytes / 3) * 4 ||
        !/^[a-zA-Z0-9+/]+={0,2}$/.test(piece.base64) ||
        piece.base64.length - piece.base64.replace(/=+$/, '').length !== (3 - piece.bytes % 3) % 3) {
      throw new Error('课程音频分段不完整')
    }
    return piece
  }
  async function assemble(male: boolean) {
    const first = await request(0, male)
    const parts = [first.base64]
    const count = Math.ceil(first.total / partSize)
    let next = 1
    async function worker() {
      while (next < count) {
        const index = next++
        const part = await request(index, first.voice === 'deep')
        if (part.revision !== first.revision || part.total !== first.total || part.voice !== first.voice) {
          throw new Error('音频版本已变化，请重试')
        }
        parts[index] = part.base64
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(3, count - 1) }, worker))
    } finally {
      next = count
    }
    return { id, session, bytes: first.total, base64: parts.join(''), voice: first.voice }
  }
  try {
    return await assemble(deep)
  } catch (error) {
    // Never splice another voice into an in-flight recording. If any part
    // of the male recording is unavailable, restart once from original part 0.
    if (!deep || !active()) throw error
    return assemble(false)
  }
}

export async function fetchCloudAudio(source: string, session: Session, active = () => true): Promise<FileHandle> {
  const audio = source.endsWith('?v=3') ? await fullRecording(source, session, active) : await legacyAudio(source, session)
  if (!active()) throw new Error('已退出课程')
  const fs = wx.getFileSystemManager()
  const path = wx.env.USER_DATA_PATH + '/ridelearn-' + Date.now() + '-' + sequence++ + '.m4a'
  const remove = () => fs.unlink({ filePath: path, fail() {} })
  try {
    await new Promise<void>((resolve, reject) => {
      fs.writeFile({ filePath: path, data: audio.base64, encoding: 'base64', success: resolve, fail: reject })
    })
    if (!active()) throw new Error('已退出课程')
    return audio.voice === 'deep' ? { path, remove, voice: 'deep' } : { path, remove }
  } catch (error) {
    remove()
    throw error
  }
}
