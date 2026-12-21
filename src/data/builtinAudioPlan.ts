export const BUILTIN_DURATION = 30 * 60
export type Narrator = 'original' | 'deep'

export function audioPackage(day: number, voice: Narrator) {
  if (!Number.isInteger(day) || day < 1 || day > 28) throw new RangeError('无效的内置课程日期')
  return voice === 'deep' ? 'voice-' + Math.ceil(day / 14) : 'week-' + Math.ceil(day / 7)
}

// The published lesson URL is stable even when its opening cue changes.
export function builtinTrackPath(day: number, session: 'morning' | 'evening', voice: Narrator) {
  return `/${audioPackage(day, voice)}/static/audio/day-${day}-${session}.m4a`
}

// Older clients still use the original URL. A new client must never play
// the cached lesson whose first passage starts at 02:08.
export function builtinStreamPath(day: number, session: 'morning' | 'evening', voice: Narrator) {
  const path = builtinTrackPath(day, session, voice)
  return path + '?v=3'
}

export type AudioCue = { at: number, path: string, excerpt?: { start: number, end: number } }
// Sentence boundaries in the shared recording, measured in the pauses between sentences.
const boundaries = [0, 4.87, 10.69, 15.14, 19.75, 23.49, 31.05, 35.27, 39.85, 47.97, 55.35, 62.30, 66.98, 70.19]
export const roundStarts = [0, 120, 240]
export const passageDelay = 6

export function listeningTitle(seconds: number) {
  if (seconds < 360) {
    const round = roundStarts.filter(at => at <= seconds).length
    const task = ['听主题', '抓人物和关键词', '听语气和结论'][round - 1]
    return `第 ${round} 轮盲听 · ${task}`
  }
  if (seconds < 420) return '回想听到的原话，准备逐句精听'
  if (seconds < 1200) return `逐句精听 · 第 ${1 + Math.floor((seconds - 420) / 60)} / 13 句`
  if (seconds < 1620) return '听一句，跟读一句'
  return '回忆三个确定的信息和一个疑问'
}

// All offsets are elapsed seconds. The gaps are independent practice time.
// The compact offline practice fallback shares the stage anchors with the hosted lessons.
export function builtinAudioPlan(day: number, session: 'morning' | 'evening', voice: Narrator = 'original'): AudioCue[] {
  const english = day % 4 === 1
  const base = `/${audioPackage(day, voice)}/static/audio/day-${day}`
  const clips: AudioCue[] = []
  const cue = (at: number, name: string) => {
    const folder = voice === 'deep' && name !== 'english' ? 'deep' : 'audio'
    clips.push({ at, path: `/static/${folder}/${name}.m4a` })
  }
  const example = (at: number) => clips.push({ at, path: `${base}-example.m4a` })
  if (english && session === 'morning') {
    // Lead with the round's cue and the actual recording. No two-minute warm-up.
    roundStarts.forEach((start, i) => {
      cue(start, `round-${i + 1}`)
      cue(start + passageDelay, 'english')
    })
    cue(360, 'listen-check')
    example(380)
    cue(405, 'listen-practice')
    const sentence = (at: number, i: number) => clips.push({
      at, path: '/static/audio/english.m4a', excerpt: { start: boundaries[i], end: boundaries[i + 1] }
    })
    for (let i = 0; i < boundaries.length - 1; i++) {
      for (const offset of [0, 18, 36]) sentence(420 + i * 60 + offset, i)
    }
    cue(1200, 'listen-practice')
    for (let i = 0; i < boundaries.length - 1; i++) sentence(1212 + i * 30, i)
    cue(1620, 'listen-recall')
    cue(1700, 'listen-check')
    cue(1788, 'finish')
    return clips
  }
  clips.push({ at: 0, path: builtinTrackPath(day, session, voice) })
  cue(28, 'ready')
  if (session === 'morning') {
    // 2 min preparation, 18 input, 7 practice, 3 summary.
    cue(50, 'predict')
    cue(120, 'concept')
    example(132)
    cue(270, 'example')
    cue(450, 'explain')
    cue(630, 'limit')
    example(810)
    cue(960, 'correct')
    cue(1080, 'simplify')
    cue(1200, 'practice')
    cue(1380, 'example')
    cue(1500, 'simplify')
    cue(1620, 'summary')
  } else {
    // 5 min recall, 12 output, 8 calibration, 5 review.
    cue(60, 'recall')
    cue(180, english ? 'listen-recall' : 'predict')
    cue(300, 'output')
    cue(480, 'example')
    cue(660, 'explain')
    cue(840, 'simplify')
    cue(1020, english ? 'listen-compare' : 'check')
    if (english) cue(1032, 'english')
    else example(1032)
    cue(1200, 'correct')
    cue(1350, english ? 'listen-practice' : 'limit')
    cue(1500, 'review')
    cue(1660, 'summary')
  }
  cue(1788, 'finish')
  return clips
}
