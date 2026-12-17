// macOS only. Keep the original short introductions. Generate new clips as
// separate files so that the same assets can be used offline and in CI.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { englishListeningScript, lessons } from '../src/data/curriculum.ts'

const prompts = {
  english: englishListeningScript,
  'round-1': '第一轮盲听。先听全篇，只抓文章在谈什么。',
  'round-2': '第二轮盲听。这次注意文中的人物，动作和关键词。',
  'round-3': '第三轮盲听。留意转折、语气和最后的结论。',
  ready: '接下来留时间让你自己思考。遇到复杂路况，先专注道路，等安全了再继续。',
  predict: '先猜一猜，今天的主题和你最近遇到的哪件事有关？想不到也没关系。',
  'listen-check': '回想刚才听到的原话。哪些是确定听到的？哪些只是你的推测？',
  'listen-practice': '挑一个记得最清楚的短句，在心里跟读。先模仿节奏，再留意发音。',
  'listen-recall': '请回忆三个听到的信息和一个没听清的地方。等停好车再对照原文。',
  'listen-compare': '下面重听原文。对照你的复述，只找一个需要修改的地方。',
  concept: '进入理解练习。听完例子后，请用一句话概括它说明的道理。',
  example: '再想一个自己的例子。先交代情境，接着说你做了什么，最后说明结果。',
  limit: '换一个条件，这个结论还成立吗？找一个反例，说明它的适用边界。',
  explain: '试着讲给第一次接触这个话题的朋友听。先换掉专业术语，再解释为什么。',
  practice: '进入独立练习。试着先说结论，然后补一个理由和一个具体例子。',
  simplify: '检查刚才的表达。删去一个重复的地方，把一个模糊的词换成具体的动作。',
  summary: '现在做个小结。用一句话说清今天学会了什么，再想一个可以用到它的场景。',
  recall: '先独立回忆。想不起时，就从一个关键词开始。不确定的地方可以留空。',
  output: '开始复述练习。如果今天只能让听众记住一点，你会怎么讲？',
  check: '接下来进行校准。重听例子，检查自己有没有漏掉条件，或者把猜测当成事实。',
  correct: '现在只改一个问题。说清刚才哪里不够准确，然后用自己的话再试一次。',
  review: '准备下次复习。给自己留一个具体的问题，想好明天可以怎样检验答案。',
  finish: '本次练习即将结束。请继续留意道路，等停稳后再查看学习记录。'
}

const examples = [
  '先给自己的听力定个起点。即使只听清了几个单词，也先记住声音，不急着补全故事。',
  '比如团队在讨论上线日期。你可以先说，我建议周五上线。因为周四才能完成测试。这样，听众一开始就知道你希望他做什么。',
  '刚看完一次航班延误的报道，就觉得所有航班都容易晚点。这是容易想到的例子影响了判断。可以先查真实的准点率。',
  '假设两个模型同一天发布。先找原始发布说明，再找相同任务下的对比结果。只有宣传语的变化，可以先记为待验证。',
  '听到连续的声音，先模仿一小段，再尝试把它切成词块。记不清的地方留空，停车以后再写。',
  '比如，我建议缩短周会，因为长会会挤占工作时间。上周改成十五分钟，议题依然全部处理完。因此建议再试一周。这就是观点、理由、例子、重申。',
  '同样是心里不舒服，担心考试结果和上台前肌肉紧绷并不一样。前者可以列出准备事项，后者可以先放慢节奏。',
  '一篇论文说新方法更好。先问它解决什么问题，再问比较对象是否用了相同数据和算力。最后找一个没测过的场景。',
  '重听时想想，是完全不认识这个词，还是认识却没听出来？两种问题需要不同的练习。',
  '先说情境，团队人数翻倍。接着说冲突，周会越来越长。然后提问，怎样节省时间？最后给方案，状态异步同步，会上只讨论分歧。',
  '下班一坐上沙发就打开手机，短暂放松是奖励。尝试保留坐下和放松，把中间的动作换成听一首歌。',
  '做长文摘要时，支持更长的输入不代表细节一定找得准。准备一篇已知答案的材料，同时比较遗漏、延迟和费用。',
  '听懂了每个词，也要弄清每句话和上一句的关系。留意哪里提出观点，哪里举例，哪里发生转折。',
  '可以把检索增强比作开卷答题。先找到资料，再据此组织回答。类比也有边界，找到相关资料并不保证引用正确。',
  '练习表达时，自己选择话题增加自主感。先完成一句话带来胜任感。和朋友分享一个例子，有助于建立联结。',
  '评估会议纪要工具时，先用一段没有敏感信息的样例，比对行动项、负责人和截止日期。再算一算纠错需要多久。',
  '先模仿说话人的重音，再留意停顿。一次只改一个地方，不必为了追求口音而牺牲清晰度。',
  '如果临时抽到时间这个词，可以从安排时间、保护时间和回顾时间展开。为每一点准备一个日常例子，再收回到一个观点。',
  '把你总是迟到，换成这周两次会议你晚到了十分钟。我有些着急，希望能准时开始。下次若会迟到，可以提前告诉我吗？',
  '榜单成绩高，实际任务却可能不适用。拿十条真实但脱敏的工作样例，先定义合格标准，再匿名比较两种方法的结果。',
  '脱稿时不必逐字硬背。先想开头的观点，再想中间的例子，最后回到结论。卡住就从上一个意群重新开始。',
  '同事说最近项目太难。先确认，你觉得最难的是需求反复，对吗？再问，最近一次变化发生了什么？最后追问，什么支持最有帮助？',
  '面对演讲时的紧张，可以把身体的反应理解成正在为任务做准备。把注意力从别人怎么看我，转回听众需要听懂的第一句话。',
  '有人说智能助手会改变所有岗位。先举出一个已被验证的任务，再想一个仍需人工判断的环节。给出有条件、可更新的判断。',
  '今天把原文变成自己的表达。保留一句话的结构，换成你的生活经历，最后再补一句自己的看法。',
  '例如本周练习了三次，这是事实。我认为开头更清楚了，这是判断。下周请同事复述一次我的结论，这是行动。',
  '把我总是拖延改成一个可检验的猜想。如果把任务拆成五分钟的第一步，我会更容易开始。连续记录一周，再看结果。',
  '尝试新工具时，先定一周试用期。只处理公开资料，比较节省的时间和纠错成本。若出现无法核对的关键引用，就暂停采用。'
]

if (lessons.length !== examples.length) throw new Error('课程与示例数量不一致')
const work = mkdtempSync(join(tmpdir(), 'ridelearn-clips-'))
function render(target, text, english = false) {
  if (existsSync(target) && !process.argv.includes('--refresh')) return
  const source = join(work, 'voice.aiff')
  const output = join(work, 'voice.m4a')
  execFileSync('say', ['-v', english ? 'Samantha' : 'Tingting', '-r', english ? '125' : '172', '-o', source, text])
  execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '24000', source, output])
  copyFileSync(output, target)
  unlinkSync(source)
  unlinkSync(output)
}
mkdirSync('src/static/audio', { recursive: true })
for (const [name, text] of Object.entries(prompts)) render(`src/static/audio/${name}.m4a`, text, name === 'english')
for (const { day, week, trackName, title, takeaway } of lessons) {
  const dir = `src/week-${week}/static/audio`
  mkdirSync(dir, { recursive: true })
  for (const session of ['morning', 'evening']) {
    const path = `${dir}/day-${day}-${session}.m4a`
    if (!existsSync(path)) render(path, `骑学第${day}天，${trackName}，${title}。${session === 'morning' ? '去程输入' : '返程输出'}开始。${takeaway}。`)
  }
  render(`${dir}/day-${day}-example.m4a`, examples[day - 1])
}
rmdirSync(work)
console.log('课程导读、示例和练习提示已就绪。')
