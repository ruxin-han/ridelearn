// With dist/build/mp-weixin open in WeChat DevTools:
// cli auto --project <absolute-project-path> --auto-port 9420
// NODE_PATH=<temporary-prefix>/node_modules node scripts/check-wechat-preview.mjs 9420 [screenshot-dir]
// Install miniprogram-automator in the temporary prefix, not in the app bundle.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const automator = createRequire(import.meta.url)('miniprogram-automator')
const port = Number(process.argv[2] || 9420)
const shots = process.argv[3]
assert(Number.isInteger(port) && port > 0 && port < 65536, '请输入微信自动化端口')
const mini = await automator.connect({ wsEndpoint: `ws://127.0.0.1:${port}` })
const keys = ['ridelearn-progress', 'ridelearn-completion-dates', 'ridelearn-day']
const errors = []
mini.on('exception', event => errors.push(event.message || event.errorMessage || '微信运行时异常'))
let page
let backup
let interrupted = false
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { interrupted = true })

async function until(label, check, timeout = 6000) {
  const end = Date.now() + timeout
  do {
    if (interrupted) throw new Error('已中止检查')
    const result = await check()
    if (result) return result
    await delay(250)
  } while (Date.now() < end)
  throw new Error(`超时：${label}`)
}

const find = selector => until(selector, () => page.$(selector))
const tap = async selector => (await find(selector)).tap()
const read = async selector => (await find(selector)).text()
const capture = async name => {
  if (shots) await mini.screenshot({ path: join(shots, `${name}.png`) })
}
const snapshot = () => mini.evaluate(names => {
  const present = wx.getStorageInfoSync().keys
  return names.map(key => present.includes(key) ? [key, wx.getStorageSync(key)] : [key])
}, keys)

async function tab(index, target) {
  const tabs = await page.$$('.tabbar .tab')
  assert.equal(tabs.length, 4, '底栏应有四个入口')
  await tabs[index].tap()
  await find(target)
}

async function filter(index, label) {
  const buttons = await page.$$('.difficulty-filter button')
  assert.equal(await buttons[index].text(), label)
  await buttons[index].tap()
  await until(`选中${label}`, async () => (await page.$('.difficulty-filter .active'))?.text().then(t => t === label))
  const tracks = await page.$$('.lesson-track')
  const labels = await Promise.all(tracks.map(track => track.text()))
  assert(labels.length && (!index || labels.every(t => t.includes(label))), `${label}筛选结果异常`)
  console.log(`✓ ${label} ${labels.length} 门`)
  return labels
}

async function selectLesson(index, remote) {
  const row = (await page.$$('.lesson-row'))[index]
  const title = await (await row.$('.lesson-title')).text()
  await row.tap()
  assert.equal(await read('.modal-title'), title, '详情标题与选中课程不一致')
  if (remote) await find('.briefing-panel .briefing-note')
  await tap('.modal-actions .primary-button')
  await until('设为今日课程', async () => (await read('.hero-sub')).includes(title))
  console.log(`✓ 设为今日课程 · ${title}`)
}

async function rideStatus() {
  const error = await page.$('.ride-error')
  if (error) throw new Error(`播放失败：${await error.text()}`)
  const status = await page.$('.ride-kicker')
  return status ? await status.text() : ''
}

async function sampleAudio() {
  const status = await rideStatus()
  if (status.includes('练习中')) throw new Error(`音频进度尚未验证即进入练习：${status}`)
  if (!status.includes('播放中')) return
  const clock = await read('.ride-top .ride-elapsed')
  const match = clock.match(/^(\d+):(\d{2})$/)
  assert(match, `计时格式异常：${clock}`)
  return { clock, seconds: Number(match[1]) * 60 + Number(match[2]) }
}

async function play(session, name) {
  const before = await snapshot()
  await tap(`.${session} .round-play`)
  try {
    await find('.ride-overlay')
    assert((await read('.ride-top')).includes(session === 'morning' ? '去程' : '返程'))
    const samples = [await until('音频进入播放状态', sampleAudio, 35000)]
    for (let i = 1; i <= 2; i++) {
      samples.push(await until('音频进度连续增长', async () => {
        const next = await sampleAudio()
        return next && next.seconds > samples[i - 1].seconds && next
      }, 10000))
    }
    await capture(name)
    const mode = (await read('.ride-hint')).includes('前台播放') ? '前台备用' : '原生播放器'
    console.log(`✓ ${name} ${mode} 播放中 ${samples.map(s => s.clock).join(' → ')}`)
    const previousTitle = await read('.ride-title')
    await tap('.ride-next')
    const nextStatus = await until('跳到下一阶段', async () => {
      const next = await sampleAudio()
      if (!next || next.seconds <= samples[2].seconds + 10) return
      const title = await read('.ride-title')
      return title && title !== previousTitle && next
    }, 15000)
    const resumed = await until('跳转后音频继续播放', async () => {
      const next = await sampleAudio()
      return next && next.seconds > nextStatus.seconds && next
    }, 10000)
    console.log(`✓ ${name} 跳转后 · ${nextStatus.clock} → ${resumed.clock}`)
  } catch (error) {
    await capture(`${name}-failed`).catch(() => {})
    throw error
  } finally {
    const exit = await page.$('.ride-exit')
    if (exit) await exit.tap()
    await until('退出播放', async () => !(await page.$('.ride-overlay')))
  }
  assert(isDeepStrictEqual(before, await snapshot()), '提前退出后进度或选课发生变化')
  console.log('✓ 提前退出未计完成')
}

try {
  page = await until('进入骑学首页', () => mini.currentPage(), 15000)
  assert.equal(page.path, 'pages/index/index')
  assert.equal(await read('.brand'), '骑学')
  assert(!(await page.$('.ride-overlay')), '已有播放会话，请在空闲模拟器运行')
  assert(!(await page.$('.lesson-modal')), '请先关闭已有课程详情')
  backup = await snapshot()
  await tab(2, '.page-intro')
  assert((await read('.page-intro')).includes('SPACED REPETITION'))
  assert(await page.$('.review-card') || await page.$('.empty-state'))
  await tab(3, '.profile-card')
  assert.equal((await page.$$('.stat-value')).length, 3)
  assert((await page.$$('.principle-name')).length > 0)
  await tab(0, '.hero-sub')
  await tab(1, '.difficulty-filter')
  console.log('✓ 今日、课程、复习、我的')
  for (const [index, label] of ['全部', '基础', '进阶', '挑战'].entries()) {
    if (index) await filter(index, label)
  }
  await filter(0, '全部')
  await tap('.lesson-row')
  await tap('.modal-close')
  await until('关闭课程详情', async () => !(await page.$('.lesson-modal')))
  assert(isDeepStrictEqual(backup, await snapshot()), '关闭详情时不应修改选课或进度')
  await selectLesson(0, false)
  await play('morning', 'builtin-morning')
  await play('evening', 'builtin-evening')
  await tab(1, '.difficulty-filter')
  const remoteIndex = await until('远程课程可用', async () => {
    const tracks = await page.$$('.lesson-track')
    const labels = await Promise.all(tracks.map(track => track.text()))
    const index = labels.findIndex(label => /自动更新|云端缓存|随版本提供|本地缓存/.test(label))
    return index >= 0 && { index, label: labels[index] }
  }, 25000)
  console.log(`更新课来源 · ${remoteIndex.label}`)
  await selectLesson(remoteIndex.index, true)
  await play('morning', 'remote-morning')
  await play('evening', 'remote-evening')
  assert.equal(errors.length, 0, errors.join('\n'))
} finally {
  try {
    if (backup) {
      // Restore only these three keys. Remove only test-created keys absent at entry.
      await mini.evaluate(entries => {
        for (const entry of entries) {
          if (entry.length === 2) wx.setStorageSync(entry[0], entry[1])
          else wx.removeStorageSync(entry[0])
        }
        return true
      }, backup)
      await mini.reLaunch('/pages/index/index')
      assert(isDeepStrictEqual(backup, await snapshot()), '原学习进度或选课恢复失败')
      console.log('✓ 原学习进度、完成日期及选课已恢复')
    }
  } finally {
    await mini.disconnect()
  }
}
