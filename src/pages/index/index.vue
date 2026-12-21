<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { onHide, onShow } from '@dcloudio/uni-app'
import { listeningTitle } from '../../data/builtinAudioPlan'
import { lessons, principles, trackColors, type Difficulty, type Lesson } from '../../data/curriculum'
import {
  playBackgroundLesson, resumeBackgroundLesson, seekBackgroundLesson,
  setPlaybackHidden, stopBackgroundLesson, type PlaybackState
} from '../../services/backgroundAudio'
import { localCatalog, syncRemoteCourses, type CourseSyncResult } from '../../services/courseSync'
import { lessonNarration, narratorKey, narratorLabel, narrators, previewNarrator, readNarrator, type Narrator, type SampleState } from '../../services/narration'
// #ifdef H5
import { builtinAudioPlan, builtinStreamPath } from '../../data/builtinAudioPlan'
import { startWebLesson } from '../../services/webListening'
import { chineseSpeech } from '../../services/narration'
// #endif
import aiBriefing from '../../data/ai-briefing.json'
// #ifdef MP-WEIXIN
import { onResize } from '@dcloudio/uni-app'
import { readWechatLayout } from '../../services/wechatLayout'
// #endif

type Tab = 'today' | 'plan' | 'review' | 'profile'
type Session = 'morning' | 'evening'

const activeTab = ref<Tab>('today')
const narrator = ref<Narrator>(readNarrator())
const showVoices = ref(false)
const draftVoice = ref<Narrator>(narrator.value)
const sampleState = ref<SampleState | 'idle'>('idle')
const voiceNotice = ref('')
const rideVoice = ref<Narrator>(narrator.value)
let stopSample: (() => void) | undefined

function closeVoices() {
  stopSample?.()
  stopSample = undefined
  sampleState.value = 'idle'
  showVoices.value = false
}

function openVoices() {
  draftVoice.value = narrator.value
  voiceNotice.value = ''
  showVoices.value = true
}

function audition(id: Narrator) {
  stopSample?.()
  voiceNotice.value = ''
  if (id === draftVoice.value && ['playing', 'loading'].includes(sampleState.value)) {
    sampleState.value = sampleState.value === 'playing' ? 'ended' : 'idle'
    return
  }
  draftVoice.value = id
  stopSample = previewNarrator(id, state => {
    sampleState.value = state
    if (state === 'error') voiceNotice.value = '暂时无法试听，请检查设备的音频设置后重试。当前音色未更改。'
  })
}

function saveVoice() {
  if (draftVoice.value === narrator.value || !['playing', 'ended'].includes(sampleState.value)) return
  try {
    uni.setStorageSync(narratorKey, draftVoice.value)
  } catch {
    voiceNotice.value = '未能保存，请检查本机存储空间后重试。'
    return
  }
  narrator.value = draftVoice.value
  closeVoices()
  uni.showToast({ title: '已使用' + narratorLabel(narrator.value), icon: 'none' })
}
const windowStyle = ref('')
// #ifdef MP-WEIXIN
function refreshLayout() {
  windowStyle.value = readWechatLayout()
}
refreshLayout()
onMounted(refreshLayout)
onShow(refreshLayout)
onResize(refreshLayout)
// #endif
const currentDay = ref(1)
const allLessons = ref<Lesson[]>([...lessons])
const completed = ref<Record<string, boolean>>({})
const completionDates = ref<Record<string, string>>({})
const knowledgeVersion = ref(0)
const syncSource = ref<CourseSyncResult['source']>('builtin')
const syncLabels = {
  remote: '已获取最新课程', 'cloud-cache': '正在使用微信云端缓存', cache: '正在使用本地缓存',
  snapshot: '正在使用随版本提供的课程', builtin: '正在使用内置课程'
}
const courseSourceLabel = computed(() => ({
  remote: '自动更新', 'cloud-cache': '云端缓存', cache: '本地缓存', snapshot: '随版本提供', builtin: '云端课程'
})[syncSource.value])
const difficultyFilter = ref<'all' | Difficulty>('all')
const showRide = ref(false)
const rideSession = ref<Session>('morning')
const rideIndex = ref(0)
const seconds = ref(0)
const selectedLesson = ref<Lesson | null>(null)
const showCoach = ref(false)
const coachStage = ref(0)
const coachSeconds = ref(0)
const transcript = ref('')
const isListening = ref(false)
const coachFeedback = ref<string[]>([])
const mastery = ref<'practicing' | 'developing' | 'mastered'>('practicing')
let coachTimer: ReturnType<typeof setInterval> | null = null
let coachPromptTimer: ReturnType<typeof setTimeout> | null = null
let recognition: { start: () => void; stop: () => void } | null = null
const rideLesson = ref<Lesson | null>(null)
const playback = ref<PlaybackState>('loading')
const playbackError = ref('')
const foregroundOnly = ref(false)
const compactPractice = ref(false)
const playbackLabels: Record<PlaybackState, string> = {
  loading: '正在加载音频', playing: '播放中', practice: '练习中', paused: '已暂停', error: '未能播放'
}

const today = computed(() => allLessons.value[currentDay.value - 1] || allLessons.value[0])
const completedCount = computed(() => Object.values(completed.value).filter(Boolean).length)
const progress = computed(() => Math.round((completedCount.value / Math.max(2, allLessons.value.length * 2)) * 100))
const sessionSteps = computed(() => (rideLesson.value || today.value)[rideSession.value])
const englishToday = computed(() => today.value.track === 'english' && !today.value.remote)
const listening = computed(() => rideLesson.value?.track === 'english' && !rideLesson.value.remote && rideSession.value === 'morning')
const rideTitle = computed(() => listening.value ? listeningTitle(seconds.value) : sessionSteps.value[rideIndex.value])
// #ifdef H5
let webListening: ReturnType<typeof startWebLesson> | undefined
const speedModes = { auto: '自动渐进', slow: '慢速', standard: '标准' }
const savedSpeed = uni.getStorageSync('ridelearn-listening-speed')
const speedMode = ref<keyof typeof speedModes>(savedSpeed === 'standard' || savedSpeed === 'slow' ? savedSpeed : 'auto')
const listeningRate = computed(() => {
  if (speedMode.value === 'slow') return 0.68
  if (speedMode.value === 'standard') return 0.90
  const n = lessons.filter(item => item.track === 'english' && completed.value[item.id + '-morning']).length
  return n < 3 ? 0.68 : n < 5 ? 0.76 : n < 7 ? 0.84 : 0.92
})
function selectSpeed(mode: keyof typeof speedModes) {
  speedMode.value = mode
  uni.setStorageSync('ridelearn-listening-speed', mode)
}
// #endif
const stageOffsets = computed(() => {
  let elapsed = 0
  return sessionSteps.value.map(step => {
    const start = elapsed
    elapsed += Number(step.match(/(\d+)\s*分钟/)?.[1] || 2) * 60
    return start
  })
})
const dueReviews = computed(() => allLessons.value.filter(item => {
  const completedAt = completionDates.value[`${item.id}-evening`] || completionDates.value[`${item.id}-morning`]
  if (completedAt) {
    const gap = Math.floor((Date.now() - new Date(completedAt).getTime()) / 86400000)
    return (item.reviewOffsets || [1, 3, 7, 14]).includes(gap)
  }
  const gap = currentDay.value - item.day
  return completed.value[`${item.id}-evening`] && gap > 0 && [1, 3, 7, 14].includes(gap)
}).slice(-4).reverse())
const difficultyLabels: Record<Difficulty, string> = { foundation: '基础', intermediate: '进阶', challenge: '挑战' }
const recommendedDifficulty = computed<Difficulty>(() => completedCount.value < 12 ? 'foundation' : completedCount.value < 36 ? 'intermediate' : 'challenge')
const visibleLessons = computed(() => difficultyFilter.value === 'all'
  ? allLessons.value
  : allLessons.value.filter(item => item.difficulty === difficultyFilter.value))
const weekNumbers = computed(() => [...new Set(visibleLessons.value.map(item => item.week))])
const remoteCourseCount = computed(() => allLessons.value.filter(item => item.remote).length)
const timeLabel = computed(() => `${String(Math.floor(seconds.value / 60)).padStart(2, '0')}:${String(seconds.value % 60).padStart(2, '0')}`)
const isFirstTrackLesson = computed(() => today.value.day <= 4)
const coachPrompts = computed(() => [
  `先不用专业术语，用你自己的话解释“${today.value.title}”。假设我完全不了解它。`,
  `很好。现在请举一个你亲身经历或工作中可能出现的例子，说明它如何发生。`,
  `如果有人理解错了，你会怎样纠正他？请说出它不是什么，或者什么时候不适用。`,
  `最后，请用“核心是……因为……所以我会……”完成一分钟总结。`
])
const coachPrompt = computed(() => coachPrompts.value[coachStage.value])
const timePhase = computed(() => coachSeconds.value < 35 ? '先把想法说出来' : coachSeconds.value < 80 ? '正在展开，不必赶时间' : '可以慢慢收束到结论')
const briefingDate = computed(() => new Date(aiBriefing.updatedAt).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }))

onMounted(async () => {
  const saved = uni.getStorageSync('ridelearn-progress')
  if (saved) completed.value = saved
  const savedDates = uni.getStorageSync('ridelearn-completion-dates')
  if (savedDates) completionDates.value = savedDates
  const local = localCatalog()
  allLessons.value = [...lessons, ...local.courses]
  syncSource.value = local.source
  knowledgeVersion.value = local.version
  const day = Number(uni.getStorageSync('ridelearn-day'))
  if (Number.isInteger(day) && day >= 1) currentDay.value = day
  const sync = await syncRemoteCourses()
  // A rolling catalog can renumber lessons. Keep the selected lesson, even
  // if it changed while the request was pending.
  const selected = allLessons.value[currentDay.value - 1]
  knowledgeVersion.value = sync.version
  syncSource.value = sync.source
  allLessons.value = [...lessons, ...sync.courses]
  if (selected?.remote) {
    const next = sync.courses.find(item => item.id === selected.id)
    if (next && next.day !== currentDay.value) {
      currentDay.value = next.day
      uni.setStorageSync('ridelearn-day', next.day)
    } else if (!next) {
      currentDay.value = 1
      uni.setStorageSync('ridelearn-day', 1)
      uni.showToast({ title: '上次所选课程已更新，请重新选课', icon: 'none' })
    }
  } else if (currentDay.value > allLessons.value.length) {
    currentDay.value = 1
    uni.showToast({ title: '未找到所选课程，已显示内置课程', icon: 'none' })
  }
})

function persist() {
  uni.setStorageSync('ridelearn-progress', completed.value)
  uni.setStorageSync('ridelearn-completion-dates', completionDates.value)
  uni.setStorageSync('ridelearn-day', currentDay.value)
}

function recordCompletion(key: string, value: boolean) {
  completed.value[key] = value
  if (value) completionDates.value[key] = new Date().toISOString()
  else delete completionDates.value[key]
}

onHide(() => {
  closeVoices()
  setPlaybackHidden(true)
})
onShow(() => setPlaybackHidden(false))
function stopWebAudio() {
  // #ifdef H5
  webListening?.stop()
  webListening = undefined
  window.speechSynthesis?.cancel()
  // #endif
}

function updateRideTime(position: number) {
  seconds.value = Math.floor(position)
  rideIndex.value = Math.max(0, stageOffsets.value.filter(start => start <= position).length - 1)
}

onUnmounted(() => {
  stopWebAudio()
  closeVoices()
  stopBackgroundLesson()
  if (coachPromptTimer) clearTimeout(coachPromptTimer)
  if (coachTimer) clearInterval(coachTimer)
})

function startRide(session: Session) {
  closeVoices()
  if (currentDay.value > allLessons.value.length) {
    uni.showToast({ title: '正在同步所选课程，请稍候', icon: 'none' })
    return
  }
  const lesson = rideLesson.value = today.value
  rideSession.value = session
  rideIndex.value = 0
  seconds.value = 0
  compactPractice.value = false
  showRide.value = true
  const track = lessonNarration(lesson, session, narrator.value)
  rideVoice.value = track.voice
  // #ifndef H5
  playBackgroundLesson(lesson.day, session, lesson.title, {
    onOriginalFallback() { rideVoice.value = 'original' },
    onState(state, mode, message) {
      playback.value = state
      foregroundOnly.value = mode !== 'background'
      compactPractice.value = mode === 'packaged'
      playbackError.value = message || ''
    },
    onTimeUpdate: updateRideTime,
    onEnded: finishRide,
    onPracticeEnd: finishPractice
  }, track.url, !!lesson.remote, track.voice)
  // #endif
  // #ifdef H5
  stopWebAudio()
  playbackError.value = ''
  foregroundOnly.value = false
  const base = String(import.meta.env.VITE_KNOWLEDGE_API_BASE || 'https://ruxin-han.github.io/ridelearn').replace(/\/$/, '')
  const url = lesson.remote ? track.url : base + builtinStreamPath(lesson.day, session, track.voice)
  const practice = listening.value ? {
    plan: builtinAudioPlan(lesson.day, session, track.voice).filter(cue => cue.path.startsWith('/static/')),
    rate: listeningRate.value
  } : undefined
  webListening = startWebLesson(url, {
    onTime: updateRideTime,
    onEnd: finishRide,
    onState(state) { playback.value = state },
    onFallback() { foregroundOnly.value = compactPractice.value = true },
    onPracticeEnd: finishPractice,
    onError(message) {
      playback.value = 'error'
      playbackError.value = message
    }
  }, practice)
  // #endif
}

function startCoach() {
  showCoach.value = true
  coachStage.value = 0
  coachSeconds.value = 0
  transcript.value = ''
  coachFeedback.value = []
  mastery.value = 'practicing'
  coachTimer = setInterval(() => {
    coachSeconds.value++
    if (coachSeconds.value === 45) speak('不用着急，请补充一个具体例子。')
    if (coachSeconds.value === 90) speak('已经表达得很充分了，可以用一句话总结。')
  }, 1000)
  speak(`对话训练开始。${coachPrompt.value}`)
}

function toggleListening() {
  if (isListening.value) {
    recognition?.stop()
    isListening.value = false
    return
  }
  // #ifdef H5
  const SpeechRecognition = (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any }).SpeechRecognition
    || (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition
  if (SpeechRecognition) {
    const instance = new SpeechRecognition()
    instance.lang = 'zh-CN'
    instance.continuous = true
    instance.interimResults = true
    instance.onresult = (event: any) => {
      let words = ''
      for (let i = event.resultIndex; i < event.results.length; i++) words += event.results[i][0].transcript
      transcript.value += words
    }
    instance.onend = () => { isListening.value = false }
    instance.onerror = () => {
      isListening.value = false
      uni.showToast({ title: '语音识别不可用，可改用文字输入', icon: 'none' })
    }
    recognition = instance
    instance.start()
    isListening.value = true
  } else {
    uni.showToast({ title: '当前环境不支持语音识别，请用文字输入', icon: 'none' })
  }
  // #endif
  // #ifndef H5
  uni.showToast({ title: '当前版本请用文字输入或接入平台语音插件', icon: 'none' })
  // #endif
}

function evaluateAnswer() {
  const answer = transcript.value.trim()
  if (!answer) {
    coachFeedback.value = ['先随便说一句也可以：我理解的核心是……']
    speak(coachFeedback.value[0])
    return
  }
  const feedback: string[] = []
  if (answer.length < 28) feedback.push('内容还比较短。请补上“为什么”或“它解决了什么问题”。')
  if (!/(比如|例如|举例|我遇到|工作中|生活中)/.test(answer)) feedback.push('缺少具体例子。试着从工作或生活中找一个真实场景。')
  if (!/(因为|所以|导致|意味着|核心|本质)/.test(answer)) feedback.push('逻辑关系还不明显。可以用“因为……所以……”重新连接。')
  if (coachStage.value >= 2 && !/(不是|不适用|但是|边界|除非|容易误解)/.test(answer)) feedback.push('再补一个边界：它不是什么，或在什么情况下不适用。')

  if (!feedback.length && answer.length >= 60) {
    mastery.value = coachStage.value >= 2 ? 'mastered' : 'developing'
    feedback.push('这次表达已经包含概念、逻辑和例子。接下来我会追问边界，确认你能否迁移使用。')
  } else {
    mastery.value = answer.length >= 45 ? 'developing' : 'practicing'
  }
  coachFeedback.value = feedback.slice(0, 2)
  speak(coachFeedback.value.join('。'))
}

function nextCoachStage() {
  evaluateAnswer()
  if (mastery.value === 'practicing') return
  if (coachStage.value < coachPrompts.value.length - 1) {
    coachStage.value++
    transcript.value = ''
    coachSeconds.value = 0
    coachPromptTimer = setTimeout(() => speak(coachPrompt.value), 500)
  } else {
    mastery.value = 'mastered'
    speak('你已经能够独立解释、举例并说出边界。本次训练完成。')
  }
}

function finishCoach() {
  recognition?.stop()
  if (coachTimer) clearInterval(coachTimer)
  if (coachPromptTimer) clearTimeout(coachPromptTimer)
  stopWebAudio()
  showCoach.value = false
  uni.showToast({ title: mastery.value === 'mastered' ? '已达到掌握标准' : '对话练习已结束', icon: 'none' })
}

function speak(text: string) {
  // #ifdef H5
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel()
    const utterance = chineseSpeech(text, narrator.value)
    window.speechSynthesis.speak(utterance)
  }
  // #endif
}

function nextStep() {
  const target = stageOffsets.value[rideIndex.value + 1]
  if (target === undefined) return
  // #ifndef H5
  seekBackgroundLesson(target)
  // #endif
  // #ifdef H5
  webListening?.seek(target)
  // #endif
}

function finishPractice() {
  if (!showRide.value || !rideLesson.value) return
  stopWebAudio()
  showRide.value = false
  rideLesson.value = null
  uni.showToast({ title: '精简练习结束，未计入课程完成', icon: 'none' })
}

function finishRide() {
  if (!showRide.value || !rideLesson.value) return
  if (compactPractice.value) return finishPractice()
  stopWebAudio()
  // #ifndef H5
  stopBackgroundLesson()
  // #endif
  const key = `${rideLesson.value.id}-${rideSession.value}`
  recordCompletion(key, true)
  persist()
  showRide.value = false
  rideLesson.value = null
  uni.showToast({ title: '本次学习已记录', icon: 'success' })
}

function exitRide() {
  stopWebAudio()
  // #ifndef H5
  stopBackgroundLesson()
  // #endif
  showRide.value = false
  rideLesson.value = null
  uni.showToast({ title: '已退出，本次未记录完成', icon: 'none' })
}

function toggleComplete(session: Session) {
  if (currentDay.value > allLessons.value.length) return
  const key = `${today.value.id}-${session}`
  recordCompletion(key, !completed.value[key])
  persist()
}

function chooseDay(day: number) {
  currentDay.value = day
  persist()
  activeTab.value = 'today'
}

function openLesson(lesson: Lesson) {
  selectedLesson.value = lesson
}

function openExternal(url: string) {
  // #ifdef H5
  window.open(url, '_blank', 'noopener,noreferrer')
  // #endif
  // #ifndef H5
  uni.setClipboardData({ data: url, success: () => uni.showToast({ title: '链接已复制', icon: 'none' }) })
  // #endif
}

const tabs = [
  { key: 'today' as const, label: '今日', icon: '◉' },
  { key: 'plan' as const, label: '课程', icon: '▦' },
  { key: 'review' as const, label: '复习', icon: '↻' },
  { key: 'profile' as const, label: '我的', icon: '◎' }
]
</script>

<template>
  <view class="app-shell" :style="windowStyle">
    <view class="topbar">
      <view>
        <text class="eyebrow">RIDE · RECALL · GROW</text>
        <text class="brand">骑学</text>
      </view>
      <view class="streak"><text class="flame">◆</text><text>{{ Math.ceil(completedCount / 2) }} 天</text></view>
    </view>

    <scroll-view scroll-y class="content">
      <view v-if="activeTab === 'today' && currentDay > allLessons.length" class="page">
        <text class="page-desc">正在同步所选课程…</text>
      </view>
      <view v-else-if="activeTab === 'today'" class="page">
        <view class="hero-card">
          <view class="hero-copy">
            <text class="micro">第 {{ today.week }} 周 · DAY {{ today.day }}</text>
            <text class="hero-title">把路上的风，变成成长的回声。</text>
            <text class="hero-sub">今天专注 {{ today.trackName }} · {{ today.title }}</text>
          </view>
          <view class="progress-ring" :style="{ '--p': `${progress * 3.6}deg` }">
            <view class="ring-inner"><text class="ring-num">{{ progress }}</text><text class="ring-unit">%</text></view>
          </view>
        </view>

        <view class="safety-note"><text class="safety-icon">!</text><text>请在出发前操作。骑行中只听音频，不看屏幕。</text></view>

        <view class="section-head ride-heading">
          <text>今日双程</text><text class="section-meta">共 60 分钟</text>
          <button class="voice-shortcut" @click="openVoices">音色设置 <text>›</text></button>
        </view>
        <view class="session-card morning">
          <view class="session-time"><text class="time-large">30</text><text>分钟</text></view>
          <view class="session-main">
            <text class="session-tag">去程 · 输入</text>
            <text class="session-title">{{ englishToday ? '三轮英文盲听' : '听懂一个核心概念' }}</text>
            <text v-if="englishToday" class="session-desc">第 6 秒开始英文原声 → 逐句精听 → 跟读</text>
            <text v-else class="session-desc">{{ isFirstTrackLesson ? '先验唤醒 → 精听 → 跟随作答 → 一句话总结' : '回忆 → 精听 → 跟随作答 → 一句话总结' }}</text>
          </view>
          <button class="round-play" aria-label="播放去程课程" @click="startRide('morning')"><view class="play-mark"></view></button>
        </view>
        <!-- #ifdef H5 -->
        <view v-if="englishToday" class="listening-speed">
          <view>英语盲听语速 <text>{{ speedModes[speedMode] }} {{ listeningRate.toFixed(2) }}×</text></view>
          <view>
            <button v-for="(label, mode) in speedModes" :key="mode" :class="{ chosen: speedMode === mode }" @click="selectSpeed(mode)">{{ label }}</button>
          </view>
          <text class="speed-note">仅调整三轮英文原文。放慢语速会延长实际播放时间。</text>
        </view>
        <!-- #endif -->
        <view class="session-card evening">
          <view class="session-time"><text class="time-large">30</text><text>分钟</text></view>
          <view class="session-main">
            <text class="session-tag">返程 · 输出</text>
            <text class="session-title">把知识说成自己的</text>
            <text class="session-desc">回忆 → 复述 → 校准 → 明日线索</text>
          </view>
          <button class="round-play dark" aria-label="开始返程练习" @click="startRide('evening')">◉</button>
        </view>
        <!-- #ifdef H5 -->
        <button class="coach-entry" @click="startCoach">停车后练习 · 对话教练 ›</button>
        <!-- #endif -->

        <view class="recall-card">
          <text class="quote-mark">“</text>
          <text class="recall-label">今日主动回忆</text>
          <text class="recall-question">{{ today.recallQuestion }}</text>
          <view class="recall-actions">
            <button @click="toggleComplete('morning')">{{ completed[`${today.id}-morning`] ? '✓ 早间已完成' : '标记早间完成' }}</button>
            <button @click="toggleComplete('evening')">{{ completed[`${today.id}-evening`] ? '✓ 晚间已完成' : '标记晚间完成' }}</button>
          </view>
        </view>
      </view>

      <view v-else-if="activeTab === 'plan'" class="page">
        <view class="page-intro"><text class="micro">COURSE LIBRARY</text><text class="page-title">我的课程库</text><text class="page-desc">内置 {{ lessons.length }} 门 · {{ courseSourceLabel }} {{ remoteCourseCount }} 门 · 知识库 v{{ knowledgeVersion }}。当前建议从“{{ difficultyLabels[recommendedDifficulty] }}”难度学习。</text></view>
        <view class="difficulty-filter">
          <button :class="{ active: difficultyFilter === 'all' }" @click="difficultyFilter = 'all'">全部</button>
          <button :class="{ active: difficultyFilter === 'foundation' }" @click="difficultyFilter = 'foundation'">基础</button>
          <button :class="{ active: difficultyFilter === 'intermediate' }" @click="difficultyFilter = 'intermediate'">进阶</button>
          <button :class="{ active: difficultyFilter === 'challenge' }" @click="difficultyFilter = 'challenge'">挑战</button>
        </view>
        <view class="legend">
          <view v-for="(color, key) in trackColors" :key="key"><view class="legend-dot" :style="{ background: color }"></view><text>{{ { english: '英语', expression: '表达', psychology: '心理', ai: '大模型' }[key] }}</text></view>
        </view>
        <view v-for="week in weekNumbers" :key="week" class="week-block">
          <view class="week-title"><text>WEEK {{ week }}</text><text>{{ ['建立系统', '加深理解', '迁移应用', '综合输出'][week - 1] || '持续更新课程' }}</text></view>
          <view class="lesson-row" v-for="lesson in visibleLessons.filter(x => x.week === week)" :key="lesson.id" @click="openLesson(lesson)">
            <view class="day-dot" :style="{ borderColor: trackColors[lesson.track] }"><text>{{ lesson.day }}</text></view>
            <view class="lesson-copy"><text class="lesson-track">{{ lesson.trackName }} · {{ difficultyLabels[lesson.difficulty || 'foundation'] }}<template v-if="lesson.remote"> · {{ courseSourceLabel }}</template></text><text class="lesson-title">{{ lesson.title }}</text></view>
            <text v-if="completed[`${lesson.id}-evening`]" class="done">✓</text><text v-else class="chevron">›</text>
          </view>
        </view>
      </view>

      <view v-else-if="activeTab === 'review'" class="page">
        <view class="page-intro"><text class="micro">SPACED REPETITION</text><text class="page-title">该忘的时候，恰好想起</text><text class="page-desc">系统按 1、3、7、14 天安排回忆。先回答，再打开答案。</text></view>
        <view v-if="dueReviews.length" class="review-list">
          <view v-for="item in dueReviews" :key="item.id" class="review-card" @click="openLesson(item)">
            <text class="review-gap">DAY {{ item.day }} · {{ item.trackName }}</text>
            <text class="review-title">{{ item.recallQuestion }}</text>
            <text class="review-cta">开始口述回忆 →</text>
          </view>
        </view>
        <view v-else class="empty-state"><text class="empty-symbol">◌</text><text class="empty-title">还没有到期的复习</text><text>完成第 1 天后，间隔复习卡会出现在这里。</text></view>
      </view>

      <view v-else class="page">
        <button class="voice-entry" @click="openVoices">
          <view class="voice-bars"><view></view><view></view><view></view><view></view><view></view></view>
          <view class="voice-entry-title"><text>音色设置</text><text>试听和更换课程旁白</text></view>
          <text class="voice-current">{{ narratorLabel(narrator) }}</text><text class="chevron">›</text>
        </button>
        <view class="profile-card"><text class="micro">YOUR LEARNING SYSTEM</text><text class="page-title">不是更用力，而是更会学。</text><view class="stats"><view><text class="stat-value">{{ completedCount }}</text><text class="stat-label">完成航段</text></view><view><text class="stat-value">{{ completedCount * 30 }}</text><text class="stat-label">学习分钟</text></view><view><text class="stat-value">{{ progress }}%</text><text class="stat-label">课程进度</text></view></view><text class="page-desc">知识库 v{{ knowledgeVersion }} · {{ syncLabels[syncSource] }}</text></view>
        <view class="section-head"><text>高手共同使用的方法</text></view>
        <view class="principle-grid">
          <view v-for="(item, index) in principles" :key="item.name" class="principle-card"><text class="principle-num">0{{ index + 1 }}</text><text class="principle-name">{{ item.name }}</text><text class="principle-desc">{{ item.desc }}</text></view>
        </view>
        <button class="reset-button" @click="completed = {}; completionDates = {}; currentDay = 1; persist()">重置本地进度</button>
      </view>
      <view class="bottom-spacer"></view>
    </scroll-view>

    <view class="tabbar">
      <view v-for="tab in tabs" :key="tab.key" :class="['tab', { active: activeTab === tab.key }]" @click="activeTab = tab.key"><text class="tab-icon">{{ tab.icon }}</text><text>{{ tab.label }}</text></view>
    </view>

    <view v-if="showRide" class="ride-overlay">
      <view class="ride-top"><text>{{ rideSession === 'morning' ? '去程 · 输入' : '返程 · 输出' }}</text><text class="ride-elapsed">{{ timeLabel }}</text></view>
      <view class="pulse-wrap"><view class="pulse p1"></view><view class="pulse p2"></view><view class="voice-core">◖</view></view>
      <!-- #ifdef H5 -->
      <text class="ride-kicker">{{ playbackLabels[playback] }} · {{ rideIndex + 1 }} / {{ sessionSteps.length }} · {{ narratorLabel(rideVoice) }}</text>
      <text class="ride-title">{{ rideTitle }}</text>
      <text v-if="playbackError" class="ride-error">{{ playbackError }}</text>
      <text v-else class="ride-hint">{{ compactPractice ? '完整音轨暂不可用，已切换到精简练习，不计入课程完成。请保持页面打开。' : '阶段结束后会自动继续。' }}请停车后再操作。</text>
      <button v-if="playbackError" class="ride-next" @click="startRide(rideSession)">重新播放</button>
      <button v-else-if="playback === 'paused'" class="ride-next" @click="webListening?.resume()">继续播放</button>
      <view v-else-if="playback === 'playing'" class="web-controls">
        <button v-if="!foregroundOnly" class="ride-next" @click="webListening?.pause()">暂停</button>
        <button v-if="rideIndex < sessionSteps.length - 1" class="ride-next" @click="nextStep">跳到下一步</button>
      </view>
      <!-- #endif -->
      <!-- #ifndef H5 -->
      <text class="ride-kicker">{{ playbackLabels[playback] }} · {{ rideIndex + 1 }} / {{ sessionSteps.length }} · {{ narratorLabel(rideVoice) }}</text>
      <text class="ride-title">{{ rideTitle }}</text>
      <text v-if="rideVoice !== narrator" class="ride-hint">本次音轨暂不支持所选音色，已使用原版旁白。</text>
      <text v-if="playbackError" class="ride-error">{{ playbackError }}</text>
      <text v-else-if="compactPractice" class="ride-hint">完整音轨暂不可用，已切换到精简练习，不计入课程完成。请保持前台播放，停车后再操作。</text>
      <text v-else class="ride-hint">{{ foregroundOnly ? '已切换到前台播放，请保持应用打开。' : '语音提示之间留有练习时间，会自动继续。' }}请停车后再操作。</text>
      <button v-if="playback === 'error'" class="ride-next" @click="startRide(rideSession)">重新播放</button>
      <button v-else-if="playback === 'paused'" class="ride-next" @click="resumeBackgroundLesson()">继续播放</button>
      <button v-else-if="playback !== 'loading' && rideIndex < sessionSteps.length - 1" class="ride-next" @click="nextStep">停车后可跳到下一步</button>
      <!-- #endif -->
      <button class="ride-exit" @click="exitRide">提前结束（不计完成）</button>
    </view>

    <view v-if="showCoach" class="coach-overlay">
      <view class="coach-head"><view><text class="coach-eyebrow">AI DIALOGUE COACH</text><text class="coach-phase">{{ timePhase }}</text></view><button @click="finishCoach">结束</button></view>
      <view class="stage-line"><view v-for="index in 4" :key="index" :class="['stage-dot', { active: index - 1 <= coachStage }]" /></view>
      <scroll-view scroll-y class="coach-scroll">
        <view class="coach-bubble">
          <text class="coach-role">教练追问 · {{ coachStage + 1 }}/4</text>
          <text class="coach-question">{{ coachPrompt }}</text>
        </view>
        <view v-if="coachFeedback.length" class="feedback-card">
          <text class="feedback-title">刚才可以这样改进</text>
          <text v-for="item in coachFeedback" :key="item" class="feedback-item">• {{ item }}</text>
          <text class="feedback-scaffold">不会说时，可用：我理解的核心是……因为……比如……所以……</text>
        </view>
        <textarea v-model="transcript" class="transcript-box" maxlength="1000" placeholder="语音识别内容会出现在这里；也可以停车后直接输入……" />
      </scroll-view>
      <view class="coach-controls">
        <button :class="['mic-button', { listening: isListening }]" @click="toggleListening"><text>{{ isListening ? '■' : '●' }}</text><text>{{ isListening ? '停止聆听' : '按下开始说' }}</text></button>
        <button class="feedback-button" @click="evaluateAnswer">先听反馈</button>
        <button class="coach-next" @click="nextCoachStage">{{ coachStage === 3 ? '完成掌握检验' : '反馈后继续追问' }}</button>
      </view>
    </view>

    <view v-if="showVoices" class="modal-mask" @click.self="closeVoices">
      <view class="lesson-modal voice-sheet">
        <view class="modal-handle"></view>
        <view class="modal-head">
          <text class="voice-heading">音色设置</text>
          <button class="modal-close" aria-label="关闭音色设置" @click="closeVoices">×</button>
        </view>
        <text class="voice-note">点击试听同一句话，选好后确认使用。</text>
        <button v-for="voice in narrators" :key="voice.id" :class="['voice-option', { chosen: draftVoice === voice.id }]"
          @click="audition(voice.id)">
          <view class="sample-play">
            <view v-if="draftVoice === voice.id && sampleState === 'playing'" class="sample-stop"></view>
            <view v-else class="play-mark"></view>
          </view>
          <text class="voice-name">{{ voice.label }}</text>
          <text v-if="narrator === voice.id" class="voice-badge">使用中</text>
          <text class="sample-action">{{ draftVoice !== voice.id ? '试听' : sampleState === 'loading' ? '加载中' : sampleState === 'playing' ? '停止' : sampleState === 'ended' ? '再听一次' : sampleState === 'error' ? '重试' : '试听' }}</text>
        </button>
        <text v-if="voiceNotice" class="voice-warning">{{ voiceNotice }}</text>
        <!-- #ifndef H5 -->
        <text class="voice-note">去程和返程都使用所选中文旁白，英语听力保留原声。新课暂缺所选音色时会使用原版旁白。</text>
        <!-- #endif -->
        <!-- #ifdef H5 -->
        <text class="voice-note">早晚课程使用预录旁白，英文保留原声。对话教练使用设备的中文语音。</text>
        <!-- #endif -->
        <button class="primary-button voice-apply" :disabled="draftVoice === narrator || (sampleState !== 'playing' && sampleState !== 'ended')" @click="saveVoice">
          {{ draftVoice === narrator ? '当前使用' + narratorLabel(narrator) : '使用这个音色' }}
        </button>
      </view>
    </view>

    <view v-if="selectedLesson" class="modal-mask" @click.self="selectedLesson = null">
      <view class="lesson-modal">
        <view class="modal-handle"></view>
        <view class="modal-head">
          <text class="micro">DAY {{ selectedLesson.day }} · {{ selectedLesson.trackName }}</text>
          <button class="modal-close" aria-label="关闭课程详情" @click="selectedLesson = null">×</button>
        </view>
        <text class="modal-title">{{ selectedLesson.title }}</text>
        <view v-if="selectedLesson.remote" class="briefing-panel">
          <text class="modal-label">来源与核验边界</text>
          <text class="briefing-note">{{ selectedLesson.verification?.note }}</text>
          <text class="briefing-summary">{{ selectedLesson.summary }}</text>
          <button v-for="source in selectedLesson.sources" :key="source.url" class="briefing-item" @click="openExternal(source.url)">
            <text class="briefing-kind">{{ source.role || 'SOURCE' }}</text><text class="briefing-title">{{ source.name }}</text>
          </button>
        </view>
        <view v-if="selectedLesson.track === 'ai'" class="briefing-panel">
          <view class="briefing-head"><text>本期前沿简报</text><text>更新于 {{ briefingDate }}</text></view>
          <text class="briefing-note">{{ aiBriefing.sourceNote }}</text>
          <text class="modal-label">最新论文候选</text>
          <button v-for="paper in aiBriefing.papers.slice(0, 3)" :key="paper.id" class="briefing-item" @click="openExternal(paper.url)">
            <text class="briefing-kind">PAPER · {{ paper.id }}</text>
            <text class="briefing-title">{{ paper.title }}</text>
            <text class="briefing-summary">{{ paper.summary }}</text>
          </button>
          <text class="modal-label">近期热门模型</text>
          <button v-for="model in aiBriefing.models.slice(0, 3)" :key="model.id" class="briefing-item model" @click="openExternal(model.url)">
            <text class="briefing-kind">MODEL · {{ model.license }}</text>
            <text class="briefing-title">{{ model.id }}</text>
            <text class="briefing-summary">{{ model.downloads.toLocaleString() }} 次下载 · {{ model.likes }} 个喜欢</text>
          </button>
          <text class="modal-label">本周学习建议</text>
          <text v-for="item in aiBriefing.recommendations" :key="item" class="briefing-advice">• {{ item }}</text>
        </view>
        <text class="modal-label">早间 30 分钟</text><text v-for="x in selectedLesson.morning" :key="x" class="modal-step">{{ x }}</text>
        <text class="modal-label">晚间 30 分钟</text><text v-for="x in selectedLesson.evening" :key="x" class="modal-step">{{ x }}</text>
        <view class="modal-actions">
          <button class="secondary-button" @click="selectedLesson = null">暂不设置</button>
          <button class="primary-button" @click="chooseDay(selectedLesson.day); selectedLesson = null">设为今日课程</button>
        </view>
      </view>
    </view>
  </view>
</template>

<!-- #ifdef H5 -->
<style>
.listening-speed { padding: 14px 16px; background: #faf8f1; border: 1px solid #17241d20; border-radius: 16px; margin: 10px 0; font-size: 14px; font-weight: 600 }
.listening-speed > uni-view { display: flex; justify-content: space-between; gap: 8px }
.listening-speed uni-text { color: #bf4e2e }
.listening-speed .speed-note { display: block; margin-top: 9px; font-size: 12px; font-weight: 400; color: #59615b }
.coach-entry { display: flex; justify-content: center; align-items: center; height: 44px; border-radius: 14px; font-size: 14px; background: #e4eae3; color: #345845 }
.web-controls { display: flex; gap: 12px; width: 100%; max-width: 480px; margin-top: auto }
.web-controls .ride-next { flex: 1 }
.listening-speed uni-button { display: flex; justify-content: center; align-items: center; flex: 1; height: 40px; padding: 0; margin-top: 10px; font-size: 13px; background: #eae4d8; color: #505b54 }
.listening-speed uni-button.chosen { background: #18251d; color: white }
</style>
<!-- #endif -->
