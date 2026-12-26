/**
 * 上报关键行为，用来在内测期间发现体验问题（例如麦克风打不开、重连失败）。
 *
 * 只报事件名和少量简单属性，绝不放对话内容。上报失败不影响任何功能，也不重试。
 */
type Props = Record<string, string | number | boolean>
const VISITOR_KEY = 'companion.visitor-id'
let visitorId: string | null = null

const FLUSH_DELAY_MS = 2000
const MAX_BATCH = 20
const queue: Array<{ name: string; props?: Props }> = []
let timer: ReturnType<typeof setTimeout> | null = null
let listening = false

function flush() {
  if (timer !== null) { clearTimeout(timer); timer = null }
  const events = queue.splice(0, MAX_BATCH)
  if (!events.length || typeof window === 'undefined') return
  const body = JSON.stringify({ events })
  try {
    // 页面关闭时普通请求会被取消，sendBeacon 能保证发出去。
    if (typeof navigator.sendBeacon === 'function'
      && navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }))) return
    void fetch('/api/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true,
    }).catch(() => undefined)
  } catch { /* 统计不能影响使用 */ }
}

/** 访客标识的格式，和 manager-api 匿名入口的校验一致。 */
const VISITOR_ID = /^[A-Za-z0-9_-]{16,64}$/

/** 随机的访客标识，不含任何个人信息。老的 iOS Safari 没有 randomUUID，退回 getRandomValues。 */
function newVisitorId() {
  try { if (typeof crypto.randomUUID === 'function') return crypto.randomUUID() } catch { /* 往下退 */ }
  try { return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('') } catch { /* 往下退 */ }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.padEnd(16, '0').slice(0, 64)
}

/** 这个浏览器的访客标识：第一次用时生成并存进本地，登录前后的事件靠它接起来。 */
function currentVisitorId() {
  if (visitorId) return visitorId
  let stored: string | null = null
  try { stored = window.localStorage.getItem(VISITOR_KEY) } catch { /* 本地存储不可用 */ }
  visitorId = stored && VISITOR_ID.test(stored) ? stored : newVisitorId()
  if (visitorId !== stored) {
    try { window.localStorage.setItem(VISITOR_KEY, visitorId) } catch { /* 只在这次打开里有效 */ }
  }
  return visitorId
}

export function track(name: string, props?: Props) {
  if (typeof window === 'undefined') return
  try {
    queue.push({ name, props: { visitor_id: currentVisitorId(), ...(props || {}) } })
    if (!listening) {
      listening = true
      window.addEventListener('pagehide', flush)
    }
    if (queue.length >= MAX_BATCH) { flush(); return }
    if (timer === null) timer = setTimeout(flush, FLUSH_DELAY_MS)
  } catch { /* 统计不能影响使用 */ }
}

/** 测试用：立刻发出排队中的事件。 */
export function flushTracking() { flush() }
