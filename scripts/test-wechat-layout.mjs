import assert from 'node:assert/strict'
import { test } from 'node:test'
import { wechatLayoutStyle } from '../src/services/wechatLayout.ts'

const phone = { windowWidth: 360, screenHeight: 800, statusBarHeight: 38 }
const capsule = { left: 254, right: 351, top: 46, bottom: 78 }

function layout(info, menu) {
  const style = wechatLayoutStyle(info, menu)
  const values = Object.fromEntries(style.split(';').map(pair => {
    const [key, value] = pair.split(':')
    assert.match(value, /^\d+px$/)
    return [key, parseInt(value, 10)]
  }))
  return { top: values['--wx-nav-top'], right: values['--wx-nav-right'],
    clear: values['--wx-clear'], bottom: values['--wx-bottom'] }
}

test('Harmony header, streak and playback clock clear the status bar and WeChat menu', () => {
  const bar = layout(phone, capsule)
  assert.ok(bar.top >= phone.statusBarHeight + 4)
  assert.ok(bar.top < capsule.bottom)
  assert.equal(phone.windowWidth - bar.right, capsule.left - 12)
  assert.ok(bar.clear >= capsule.bottom + 8)
})

test('missing, stale and zero menu coordinates move the entire header below the menu', () => {
  for (const menu of [undefined, { top: 0, bottom: 0, left: 0, right: 0 },
    { ...capsule, right: 400 }, { ...capsule, top: 15 }, { ...capsule, left: 154 }]) {
    const bar = layout(phone, menu)
    assert.ok(bar.top >= capsule.bottom + 8)
    assert.equal(bar.right, 18)
  }
  assert.ok(layout().top >= 96)
})

test('the safer inset wins without counting the home indicator twice', () => {
  const bar = layout({ ...phone, safeArea: { top: 42, bottom: 772 },
    safeAreaInsets: { top: 40, bottom: 26 } }, capsule)
  assert.ok(bar.top >= 46)
  assert.equal(bar.bottom, 28)
  assert.equal(layout({ ...phone, safeAreaInsets: { bottom: 30 } }, capsule).bottom, 30)
})

test('fractional menu edges and window size changes retain the horizontal gap', () => {
  for (const width of [320, 360, 390, 430, 645]) {
    const menu = { ...capsule, left: width - 99.5, right: width - 8.5 }
    assert.ok(width - layout({ ...phone, windowWidth: width }, menu).right <= menu.left - 12)
  }
})
