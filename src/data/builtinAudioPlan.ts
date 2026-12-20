export const BUILTIN_DURATION = 30 * 60
export type Narrator = 'original' | 'deep'

export function audioPackage(day: number, voice: Narrator) {
  if (!Number.isInteger(day) || day < 1 || day > 28) throw new RangeError('无效的内置课程日期')
  return voice === 'deep' ? 'voice-' + Math.ceil(day / 14) : 'week-' + Math.ceil(day / 7)
}

// All offsets are elapsed seconds. The gaps are independent practice time.
// WeChat's packaged player and the hosted full-length track share this plan.
export function builtinAudioPlan(day: number, session: 'morning' | 'evening', voice: Narrator = 'original'): Array<{ at: number, path: string }> {
  const english = day % 4 === 1
  const base = `/${audioPackage(day, voice)}/static/audio/day-${day}`
  const clips = [{ at: 0, path: `${base}-${session}.m4a` }]
  const cue = (at: number, name: string) => {
    const folder = voice === 'deep' && name !== 'english' ? 'deep' : 'audio'
    clips.push({ at, path: `/static/${folder}/${name}.m4a` })
  }
  const example = (at: number) => clips.push({ at, path: `${base}-example.m4a` })
  cue(28, 'ready')
  if (session === 'morning') {
    // 2 min preparation, 18 input, 7 practice, 3 summary.
    if (english) {
      example(50)
      for (let round = 1; round <= 3; round++) {
        const start = 120 + (round - 1) * 360
        cue(start, `round-${round}`)
        cue(start + 8, 'english')
        cue(start + 160, 'listen-check')
        cue(start + 260, 'listen-practice')
      }
    } else {
      cue(50, 'predict')
      cue(120, 'concept')
      example(132)
      cue(270, 'example')
      cue(450, 'explain')
      cue(630, 'limit')
      example(810)
      cue(960, 'correct')
      cue(1080, 'simplify')
    }
    cue(1200, english ? 'listen-practice' : 'practice')
    cue(1380, english ? 'listen-check' : 'example')
    cue(1500, 'simplify')
    cue(1620, english ? 'listen-recall' : 'summary')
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
