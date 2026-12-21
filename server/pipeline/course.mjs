import { createHash } from 'node:crypto'
import { cleanText } from './normalize.mjs'

const trackNames = { english: '英语能力', expression: '表达能力', psychology: '心理学', ai: '大模型' }

export function decomposeKnowledge(candidate) {
  const original = cleanText(candidate.abstract)
  const excerpt = original.slice(0, 900)
  const lastComplete = Math.max(...Array.from(excerpt.matchAll(/[。！？]|[.!?](?=\s)/g), m => m.index + 1))
  const summary = original.length <= 900 ? original
    : lastComplete > 0 ? excerpt.slice(0,lastComplete) : excerpt.slice(0,899).replace(/\s+\S*$/, '') + '…'
  const claims = summary.split(/(?<=[.!?。！？])\s+/).filter(Boolean).slice(0, 3)
  const concepts = [...new Set(candidate.title.toLowerCase().match(/[a-z][a-z-]{3,}/g) || [])].slice(0, 8)
  return { summary, claims, concepts }
}

export function generateCourse(candidate, knowledge) {
  const shortTitle = candidate.title.length > 52 ? `${candidate.title.slice(0, 51)}…` : candidate.title
  const sourceNames = candidate.sources.map(source => source.name).join('、')
  const verificationNote = '本课只复述来源摘要明确表达的内容。文献身份已经交叉核验，但研究结论没有在本系统中独立复现实验。'
  const difficulty = knowledge.concepts.length <= 4 ? 'foundation'
    : knowledge.claims.length >= 3 && knowledge.summary.length >= 650 ? 'challenge'
      : 'intermediate'
  const payload = {
    id: `remote-${candidate.fingerprint.slice(0, 16)}`, week: 0, day: 0,
    track: candidate.track, trackName: trackNames[candidate.track], title: shortTitle, difficulty,
    morning: ['3 分钟：只根据标题预测材料想解决什么问题', '15 分钟：听取来源摘要与核心概念，区分来源声称与已证实事实', '8 分钟：用问题—方法或观点—证据结构复述，不确定处明确说不知道', '4 分钟：说出一个可能的应用和一个不能越过的边界'],
    evening: ['5 分钟：不看提示回忆标题、问题和三个关键词', `12 分钟：用自己的话解释“${shortTitle}”`, '8 分钟：对照来源摘要，修正夸大、遗漏和因果倒置', '5 分钟：形成一句可验证的结论，并记录下次需要查证的问题'],
    recallQuestion: `不看提示，你能否说明“${shortTitle}”讨论了什么、证据来自哪里、目前不能推出什么？`,
    takeaway: knowledge.claims[0] || knowledge.summary.slice(0, 180), summary: knowledge.summary,
    verification: { status: 'metadata_verified', scope: candidate.verificationScope, confidence: candidate.confidence,
      note: verificationNote },
    sources: candidate.sources, reviewOffsets: [1, 3, 7, 14], remote: true,
    audioPath: {
      morning: `audio/remote-${candidate.fingerprint.slice(0, 16)}-morning.m4a`,
      evening: `audio/remote-${candidate.fingerprint.slice(0, 16)}-evening.m4a`
    },
    audioScript: {
      morning: [
        `骑学新课程，${trackNames[candidate.track]}，${shortTitle}。先只根据标题预测：它试图解决什么问题？接下来有安静思考时间，请继续注意道路。`,
        `${verificationNote} 信息来源是${sourceNames}。来源摘要如下：${knowledge.summary}`,
        `现在请用自己的话复述。先说问题，再说方法、观点或证据。不确定的地方请明确说不知道，不要补造内容。`,
        `最后，请说出一个可能的应用和一个不能越过的边界。今天最值得带走的一句话是：${knowledge.claims[0] || knowledge.summary.slice(0, 180)}`
      ],
      evening: [
        `返程主动回忆开始。课程是${shortTitle}。请先无提示回忆标题、研究问题和三个关键词。`,
        `现在请把知识说成自己的：它讨论了什么，证据来自哪里，目前不能推出什么？请举一个真实使用场景。`,
        `开始校准。来源摘要是：${knowledge.summary}。请检查自己刚才是否夸大了结论、遗漏了限制，或者把相关关系说成因果关系。`,
        `请用一句可验证的话收束，并说出下次仍需查证的问题。本课程结束后，将按一、三、七、十四天安排复习。`
      ]
    }
  }
  return { payload, contentHash: createHash('sha256').update(JSON.stringify(payload)).digest('hex') }
}
