export type TrackKey = 'english' | 'expression' | 'psychology' | 'ai'
export type Difficulty = 'foundation' | 'intermediate' | 'challenge'

export interface Lesson {
  id: string
  week: number
  day: number
  track: TrackKey
  trackName: string
  title: string
  morning: string[]
  evening: string[]
  recallQuestion: string
  takeaway: string
  summary?: string
  reviewOffsets?: number[]
  remote?: boolean
  syncVersion?: number
  publishedAt?: string
  verification?: {
    status: string
    scope: string
    confidence: number
    note: string
  }
  sources?: Array<{ name: string; url: string; role?: string }>
  audio?: { morning?: string; evening?: string }
  deepAudio?: { morning?: string; evening?: string }
  audioPath?: { morning?: string; evening?: string }
  difficulty?: Difficulty
}

// 原创训练语料：七次英语训练始终复用同一段，避免频繁更换材料。
export const englishListeningScript = `Most people believe that meaningful progress requires a dramatic change. But small actions, repeated consistently, often create a stronger result. Imagine someone who wants to speak English with more confidence. Practicing for ten focused minutes every day may look insignificant. In one week, the improvement can be hard to notice. After several months, however, the learner has collected hours of listening, speaking, and correction. The important idea is not simply to repeat the same action. Each repetition should include a small adjustment based on feedback. A learner might notice one unclear sound, one unnatural pause, or one sentence that is difficult to explain. By correcting only one problem at a time, practice becomes manageable and progress becomes measurable. Motivation may help us begin, but a clear routine helps us continue when motivation disappears. In the long run, consistency is not a limitation on ambition. It is the system that turns ambition into ability.`

const tracks = [
  {
    key: 'english' as const,
    name: '英语能力',
    topics: [
      ['素材定标：先听声音，不看答案', '选择一段你真正感兴趣的 90—120 秒英语新闻、访谈或演讲；先完整盲听三遍，只抓主题、人物和情绪', '不用查词，用中文或简单英语说出你确定听到的三件事'],
      ['精听听写：把声音切成词块', '继续使用同一段素材，按 3—7 秒暂停；先说出听到的声音，再在停车后写下词块，听不清的位置保留空格', '口述五个确定听到的词块，并指出两个仍然模糊的位置'],
      ['对照校准：查清每一个缺口', '听完再对照原文，标记漏听、错听和认识却没听出的词；查清关键词、语法和连读原因', '解释三个错听点：原音是什么、为什么没听出、下次如何识别'],
      ['意义深挖：把原文真正弄懂', '逐句理解同一素材的逻辑关系、语气和文化背景；把生词放回完整句子，不孤立背单词', '用自己的话复述素材结构：观点、原因、例子和结论'],
      ['原声模仿：跟上节奏和语调', '逐句模仿原音的重音、停顿、连读和情绪；先同步跟读，再延迟半句复述，不追求刻意模仿口音', '录下三次同一句表达，对比并只修正一个最明显的问题'],
      ['脱稿背诵：逼近原速输出', '把素材按意群背诵，先慢速、再正常速度，直到能接近原音节奏；卡住时回到前后完整词块', '脱离原文复现核心段落，再用自己的词替换其中两个表达'],
      ['迁移表达：从背下来到会使用', '最后再听一次原素材，提取五个可复用词块；换成自己的经历和观点，不再照搬原文', '完成两分钟英文表达：复述原观点、加入自己的例子并给出个人结论']
    ]
  },
  {
    key: 'expression' as const,
    name: '表达能力',
    topics: [
      ['结论先行', '识别结论、理由、证据', '用一句话先说结论'],
      ['PREP 结构', '观点—理由—例子—重申', '针对工作话题说 90 秒'],
      ['SCQA 叙事', '情境—冲突—问题—答案', '把一件小事讲出转折'],
      ['类比解释', '用熟悉事物解释抽象概念', '向外行解释一个大模型术语'],
      ['即兴表达', '随机词联想 3 个论点', '30 秒准备，表达 2 分钟'],
      ['提问与倾听', '开放问题、澄清问题、追问', '设计 3 个高质量追问'],
      ['复盘表达', '事实—判断—行动分离', '完成一次通勤周复盘']
    ]
  },
  {
    key: 'psychology' as const,
    name: '心理学',
    topics: [
      ['认知偏差', '确认偏误与可得性偏差', '找出今天一个可能的偏误'],
      ['情绪颗粒度', '区分焦虑、担忧、紧张', '准确命名当前情绪'],
      ['习惯回路', '线索—行动—奖励', '拆解一个已有习惯'],
      ['动机系统', '自主、胜任、联结', '为学习增加一个内在奖励'],
      ['沟通心理', '观察、感受、需要、请求', '改写一句带评判的话'],
      ['压力调节', '重新评价与注意力转移', '设计一个 60 秒恢复动作'],
      ['行为实验', '用小实验代替空想', '提出一个可验证的自我假设']
    ]
  },
  {
    key: 'ai' as const,
    name: '大模型',
    topics: [
      ['本周 AI 雷达：发生了什么', '浏览本期论文、模型和工具榜单；先判断哪些变化值得关注、哪些只是热度', '用三句话说清本周最值得跟进的一项变化'],
      ['论文拆解：贡献是否成立', '选择一篇新论文，拆解研究问题、核心方法、实验基线、结果和限制，不只听摘要', '用问题—方法—证据—局限结构讲解论文'],
      ['模型发布：能力与代价', '选择一个近期模型，核对模型卡、许可证、上下文、推理成本、基准和已知限制', '判断它适合替代什么、不适合替代什么'],
      ['工具推荐：是否值得试', '从新工具、数据集和 Demo 中选择一个，分析使用门槛、真实收益、隐私风险与替代方案', '给出推荐、观望或不推荐的明确结论'],
      ['评测复核：别只看榜单', '检查新论文或模型使用的评测集、对照组、统计口径和可能的数据污染', '设计一个贴近自己场景的小型验证实验'],
      ['趋势辩论：形成自己的判断', '围绕本期热点分别寻找支持证据和反对证据，区分事实、推断和营销表述', '完成两分钟正反观点与暂定结论'],
      ['采用备忘录：把前沿变成行动', '回顾四周信息，选择一个值得试验的技术，写清目标、收益、成本、风险和停止条件', '形成一份一周内可执行的技术试验计划']
    ]
  }
]

export const principles = [
  { name: '主动回忆', desc: '先尝试说出答案，再查看提示。回忆比重复阅读更牢。' },
  { name: '间隔复习', desc: '按 1、3、7、14 天重遇核心知识，抵抗遗忘。' },
  { name: '交错练习', desc: '四类能力轮换，训练迁移，不陷入“听懂了”的错觉。' },
  { name: '费曼输出', desc: '用自己的话讲给外行听，暴露知识缺口。' },
  { name: '刻意练习', desc: '每次只修正一个具体弱点，并获得即时反馈。' },
  { name: '双重编码', desc: '声音输入配合停车后的关键词卡片，建立两条记忆线索。' }
]

export const lessons: Lesson[] = Array.from({ length: 28 }, (_, index) => {
  const track = tracks[index % tracks.length]
  const occurrence = Math.floor(index / 4)
  const topic = track.topics[occurrence]
  const day = index + 1
  const difficulty: Difficulty = occurrence <= 1 ? 'foundation' : occurrence <= 4 ? 'intermediate' : 'challenge'
  const openingStep = occurrence === 0
    ? `2 分钟：说说你对“${topic[0]}”已有的印象；不知道也可以直接说“不知道”`
    : `2 分钟：不看提示，回忆上次学习的“${track.topics[occurrence - 1][0]}”`
  const englishMorning = [
    [openingStep, '18 分钟：播放英文原声并盲听三轮——第一轮抓主题，第二轮抓人物与关键词，第三轮抓情绪与结论', '7 分钟：跟随提示口述听到的词块，不查原文', '3 分钟：说出三个确定信息和一个疑问'],
    ['2 分钟：播放英文素材并完整盲听一遍，然后口述现在能确认的三个信息；如果做过上一课，也可以直接回忆', '18 分钟：按短句精听，遇到模糊处先模仿声音，不要立即看答案', '7 分钟：停车后补做听写，听不清处留空', '3 分钟：标记五个确定词块和两个缺口'],
    ['2 分钟：预测上次两个缺口可能是什么', '18 分钟：重听后对照原文，找出漏听、错听和连读位置', '7 分钟：朗读正确原句并解释错误原因', '3 分钟：总结一个听辨规律'],
    ['2 分钟：回忆素材的中心观点', '18 分钟：逐句理解词义、语法、语气与逻辑，不孤立背单词', '7 分钟：按观点—原因—例子重组内容', '3 分钟：用一句中文和一句英文说出核心'],
    ['2 分钟：回忆原音最明显的重音和停顿', '18 分钟：同步跟读与延迟半句复述，专注节奏、连读和情绪', '7 分钟：同一句录三遍，每遍只改一个问题', '3 分钟：选出自己最满意的一遍'],
    ['2 分钟：不看原文复现开头两句', '18 分钟：按意群背诵，从慢速逐步接近原速', '7 分钟：卡住时听完整词块后重新脱稿', '3 分钟：用自己的词替换两个原句表达'],
    ['2 分钟：回忆五个最有价值的词块', '18 分钟：最后完整跟读一次，再关闭原音独立复述', '7 分钟：把素材观点替换成自己的经历和立场', '3 分钟：完成个人版一句话结论']
  ]
  const englishEvening = [
    ['5 分钟：无提示回忆主题、人物、情绪', '12 分钟：向教练复述三个确定信息', '8 分钟：重听校准，不确定处允许说“不知道”', '5 分钟：确定明天要攻克的两个声音缺口'],
    ['5 分钟：口述今天听到的五个词块', '12 分钟：停车后完成残缺听写', '8 分钟：按声音而不是拼写重新跟读', '5 分钟：圈出最容易粘连的两个位置'],
    ['5 分钟：先猜缺口，再查看原文', '12 分钟：解释三个错听点和原因', '8 分钟：原句—慢读—原速三次校准', '5 分钟：形成个人错听清单'],
    ['5 分钟：不看原文说出文章结构', '12 分钟：用简单英语解释关键词和因果', '8 分钟：教练追问一个“为什么”与一个“例如呢”', '5 分钟：补全回答中的逻辑连接词'],
    ['5 分钟：无声回忆原音节奏', '12 分钟：完成三轮录音对比', '8 分钟：只修正一个发音或停顿问题', '5 分钟：保存最佳版本作为下次基线'],
    ['5 分钟：脱稿复现核心段落', '12 分钟：教练在卡顿处提示前一个意群，不直接给整句', '8 分钟：替换两个词块并保持句型正确', '5 分钟：接近原速完成一次连续表达'],
    ['5 分钟：回忆素材与五个可迁移词块', '12 分钟：完成两分钟个人英文播客', '8 分钟：教练反馈准确性、流利度和是否真正迁移', '5 分钟：确定下一份素材的一个改进目标']
  ]
  return {
    id: `day-${day}`,
    week: Math.ceil(day / 7),
    day,
    track: track.key,
    trackName: track.name,
    title: topic[0],
    morning: track.key === 'english' ? englishMorning[occurrence] : [openingStep, `18 分钟：音频精讲「${topic[1]}」`, '7 分钟：跟读 / 心中作答', '3 分钟：口述今日一句话结论'],
    evening: track.key === 'english' ? englishEvening[occurrence] : ['5 分钟：无提示自由回忆', `12 分钟：完成任务「${topic[2]}」`, '8 分钟：对照要点，自我纠错', '5 分钟：说出明天要复习的 1 个点'],
    recallQuestion: `不看提示，你能否解释“${topic[0]}”，并举一个自己的例子？`,
    takeaway: topic[2],
    difficulty
  }
})

export const trackColors: Record<TrackKey, string> = {
  english: '#cc5a36',
  expression: '#416c57',
  psychology: '#8068a4',
  ai: '#2f6f8f'
}
