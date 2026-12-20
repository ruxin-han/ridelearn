type WindowMetrics = {
  windowWidth?: number
  screenHeight?: number
  statusBarHeight?: number
  safeArea?: { top?: number; bottom?: number }
  safeAreaInsets?: { top?: number; bottom?: number }
}

type Capsule = { top?: number; bottom?: number; left?: number; right?: number }

function pixels(value?: number) {
  return value && Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0
}

// Window and capsule coordinates are in logical px, not rpx. A custom
// navigation bar shares its row with the WeChat menu when its rect is valid.
export function wechatLayoutStyle(info: WindowMetrics = {}, capsule: Capsule = {}) {
  const width = pixels(info.windowWidth)
  const height = pixels(info.screenHeight)
  const top = pixels(capsule.top)
  const bottom = pixels(capsule.bottom)
  const left = Math.floor(capsule.left || 0)
  const right = pixels(capsule.right)
  const status = Math.max(pixels(info.statusBarHeight), pixels(info.safeArea?.top),
    pixels(info.safeAreaInsets?.top)) || (top > 8 ? top - 4 : 44)
  const safeBottom = pixels(info.safeArea?.bottom)
  const inset = Math.max(pixels(info.safeAreaInsets?.bottom), safeBottom ? height - safeBottom : 0)
  const validRow = top >= status && bottom > top && (!height || bottom <= height)
  const clear = Math.max(status + 44, validRow ? bottom : 0) + 8
  // On cold launch and rotation WeChat can temporarily return an empty rect.
  // In that case put the whole heading below the system controls.
  const shareRow = validRow && left >= 200 && right > left && right <= width
  const navTop = shareRow ? Math.max(status + 4, Math.ceil((top + bottom - 42) / 2)) : clear
  const navRight = shareRow ? width - left + 12 : 18
  return `--wx-nav-top:${navTop}px;--wx-nav-right:${navRight}px;--wx-clear:${clear}px;--wx-bottom:${inset}px`
}

export function readWechatLayout() {
  let info: WindowMetrics = {}
  let capsule: Capsule = {}
  try {
    info = uni.getWindowInfo()
  } catch {
    try { info = uni.getSystemInfoSync() } catch { /* use conservative offsets */ }
  }
  try { capsule = uni.getMenuButtonBoundingClientRect() } catch { /* unavailable during launch */ }
  return wechatLayoutStyle(info || {}, capsule || {})
}
