import type { Lesson } from '../data/curriculum'

const CACHE_KEY = 'ridelearn-remote-courses'
const VERSION_KEY = 'ridelearn-knowledge-version'

type SyncResponse = {
  version: number
  courses: Lesson[]
  deletedIds: string[]
  activeIds?: string[]
}

export type CourseSyncResult = {
  courses: Lesson[]
  version: number
  source: 'remote' | 'cache' | 'builtin'
}

function cachedCourses(): Lesson[] {
  const value = uni.getStorageSync(CACHE_KEY)
  return Array.isArray(value) ? value : []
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

export function cachedRemoteCourses() {
  return normalizeDays(cachedCourses())
}

export async function syncRemoteCourses(): Promise<CourseSyncResult> {
  const baseUrl = String(import.meta.env.VITE_KNOWLEDGE_API_BASE || '').replace(/\/$/, '')
  const cached = cachedCourses()
  const currentVersion = Number(uni.getStorageSync(VERSION_KEY) || 0)
  if (!baseUrl) return { courses: normalizeDays(cached), version: currentVersion, source: cached.length ? 'cache' : 'builtin' }

  try {
    const request = (url: string) => new Promise<UniApp.RequestSuccessCallbackResult>((resolve, reject) => {
      uni.request({ url, method: 'GET', timeout: 12000, success: resolve, fail: reject })
    })
    // GitHub Pages serves the static snapshot directly. Try it first to avoid
    // a predictable 404 on every HarmonyOS/WeChat startup.
    let response = await request(`${baseUrl}/v1/sync.json`)
    if (response.statusCode !== 200) response = await request(`${baseUrl}/v1/sync?after=${currentVersion}`)
    if (response.statusCode !== 200) throw new Error(`sync ${response.statusCode}`)
    const data = response.data as SyncResponse
    const deleted = new Set(data.deletedIds || [])
    const active = data.activeIds?.length ? new Set(data.activeIds) : null
    const merged = new Map(cached.filter(item => !deleted.has(item.id) && (!active || active.has(item.id))).map(item => [item.id, item]))
    for (const course of data.courses || []) merged.set(course.id, course)
    const courses = [...merged.values()].sort((a, b) => Number(a.syncVersion || 0) - Number(b.syncVersion || 0))
    uni.setStorageSync(CACHE_KEY, courses)
    uni.setStorageSync(VERSION_KEY, data.version)
    return { courses: normalizeDays(courses), version: data.version, source: 'remote' }
  } catch {
    return { courses: normalizeDays(cached), version: currentVersion, source: cached.length ? 'cache' : 'builtin' }
  }
}
