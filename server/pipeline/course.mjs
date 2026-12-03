import { createHash } from 'node:crypto'
import { cleanText } from './normalize.mjs'

const trackNames = { english: '英语能力', expression: '表达能力', psychology: '心理学', ai: '大模型' }

export function decomposeKnowledge(candidate) {
  const summary = cleanText(candidate.abstract).slice(0, 900)
  const claims = summary.split(/(?<=[.!?。！？])\s+/).filter(Boolean).slice(0, 3)
  const concepts = [...new Set(candidate.title.toLowerCase().match(/[a-z][a-z-]{3,}/g) || [])].slice(0, 8)
  return { summary, claims, concepts }
}

export function generateCourse(candidate, knowledge) {
  const shortTitle = candidate.title.length > 52 ? `${candidate.title.slice(0, 51)}…` : candidate.title
  const payload = {
    id: `remote-${candidate.fingerprint.slice(0, 16)}`, week: 0, day: 0,
    track: candidate.track, trackName: trackNames[candidate.track], title: shortTitle,
    morning: ['3 分钟：只根据标题预测材料想解决什么问题', '15 分钟：听取来源摘要与核心概念，区分来源声称与已证实事实', '8 分钟：用问题—方法或观点—证据结构复述，不确定处明确说不知道', '4 分钟：说出一个可能的应用和一个不能越过的边界'],
    evening: ['5 分钟：不看提示回忆标题、问题和三个关键词', `12 分钟：用自己的话解释“${shortTitle}”`, '8 分钟：对照来源摘要，修正夸大、遗漏和因果倒置', '5 分钟：形成一句可验证的结论，并记录下次需要查证的问题'],
    recallQuestion: `不看提示，你能否说明“${shortTitle}”讨论了什么、证据来自哪里、目前不能推出什么？`,
    takeaway: knowledge.claims[0] || knowledge.summary.slice(0, 180), summary: knowledge.summary,
    verification: { status: 'metadata_verified', scope: candidate.verificationScope, confidence: candidate.confidence,
      note: '只复述来源摘要明确表达的内容；文献身份已经交叉核验，但不代表研究结论已经被独立复现实验。' },
    sources: candidate.sources, reviewOffsets: [1, 3, 7, 14], remote: true
  }
  return { payload, contentHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex') }
}
