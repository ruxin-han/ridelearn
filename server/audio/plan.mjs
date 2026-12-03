const targets = {
  morning: [180, 900, 480, 240],
  evening: [300, 720, 480, 300]
}

export function buildAudioPlan(course, session) {
  const scripts = course.audioScript?.[session]
  if (!Array.isArray(scripts) || scripts.length !== 4) throw new Error(`${course.id} has no four-stage ${session} audio script`)
  return scripts.map((text, index) => ({ text, targetSeconds: targets[session][index] }))
}

export function plannedDuration(plan) {
  return plan.reduce((total, segment) => total + segment.targetSeconds, 0)
}
