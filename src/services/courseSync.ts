import type { Lesson } from '../data/curriculum'
import { cloudEnabled, fetchCloudCatalog } from './wechatCloud'

const CACHE_KEY = 'ridelearn-remote-courses'
const VERSION_KEY = 'ridelearn-knowledge-version'

export type SyncResponse = {
  version: number
  courses: Lesson[]
  deletedIds?: string[]
  activeIds?: string[]
  lastKnown?: boolean
}

declare const __RIDELEARN_MP_CATALOG__: SyncResponse | null
const snapshot = typeof __RIDELEARN_MP_CATALOG__ === 'undefined' ? null : __RIDELEARN_MP_CATALOG__

export type CourseSyncResult = {
  courses: Lesson[]
  version: number
  source: 'remote' | 'cloud-cache' | 'cache' | 'snapshot' | 'builtin'
}

function validCourses(courses: unknown): courses is Lesson[] {
  return Array.isArray(courses) && courses.every(course =>
    course && typeof course.id === 'string' && course.id && typeof course.title === 'string' &&
    ['morning', 'evening'].every(key => Array.isArray(course[key]) && course[key].length &&
      course[key].every((step: unknown) => typeof step === 'string'))) &&
    new Set(courses.map(c => c.id)).size === courses.length
}

function normalizeDays(courses: Lesson[]) {
  const total = Math.max(1, courses.length)
  return courses.map((course, index) => ({
    ...course,
    day: index + 29,
    week: Math.ceil((index + 29) / 7),
    difficulty: course.difficulty || (index < total * 0.34 ? 'foundation' : index < total * 0.72 ? 'intermediate' : 'challenge')
  }))
}

// Show the best available catalog synchronously before any network request.
// Never put a packaged copy into the network cache or report it as a live sync.
export function localCatalog(): CourseSyncResult {
  const courses = uni.getStorageSync(CACHE_KEY)
  const version = Number(uni.getStorageSync(VERSION_KEY) || 0)
  if (Number.isSafeInteger(version) && version > 0 && validCourses(courses) &&
      (!snapshot || version >= snapshot.version)) {
    return { courses: normalizeDays(courses), version, source: 'cache' }
  }
  if (snapshot) return { courses: normalizeDays(snapshot.courses), version: snapshot.version, source: 'snapshot' }
  return { courses: [], version: 0, source: 'builtin' }
}

async function fetchHttpCatalog(baseUrl: string, version: number) {
  const request = (url: string) => new Promise<UniApp.RequestSuccessCallbackResult>((resolve, reject) => {
    uni.request({ url, method: 'GET', timeout: 12000, success: resolve, fail: reject })
  })
  let response = await request(baseUrl + '/v1/sync.json')
  if (response.statusCode !== 200) response = await request(baseUrl + '/v1/sync?after=' + version)
  if (response.statusCode !== 200) throw new Error('sync ' + response.statusCode)
  return response.data as SyncResponse
}

export async function syncRemoteCourses(): Promise<CourseSyncResult> {
  const baseUrl = String(import.meta.env.VITE_KNOWLEDGE_API_BASE || '').replace(/\/$/, '')
  const useCloud = cloudEnabled()
  if (!useCloud && !baseUrl) return localCatalog()

  try {
    // WeChat obtains the catalog through its own CloudBase environment.
    // H5, App and custom servers keep the static and incremental HTTP routes.
    const data = useCloud ? await fetchCloudCatalog() : await fetchHttpCatalog(baseUrl, localCatalog().version)
    const local = localCatalog()
    if (!data || !Number.isSafeInteger(data.version) || data.version < local.version ||
        !validCourses(data.courses) || (data.activeIds != null && !Array.isArray(data.activeIds)) ||
        (data.deletedIds != null && !Array.isArray(data.deletedIds))) return local
    const deleted = new Set(data.deletedIds || [])
    const active = data.activeIds ? new Set(data.activeIds) : null
    const merged = new Map<string, Lesson>()
    for (const course of [...local.courses, ...data.courses]) {
      if (!deleted.has(course.id) && (!active || active.has(course.id))) merged.set(course.id, course)
    }
    if (active && merged.size !== active.size) return local
    const courses = [...merged.values()].sort((a, b) => Number(a.syncVersion || 0) - Number(b.syncVersion || 0))
    try {
      uni.setStorageSync(CACHE_KEY, courses)
      uni.setStorageSync(VERSION_KEY, data.version)
    } catch {
      // A full storage quota must not prevent playback of a fresh response.
    }
    return { courses: normalizeDays(courses), version: data.version, source: data.lastKnown ? 'cloud-cache' : 'remote' }
  } catch {
    return localCatalog()
  }
}
