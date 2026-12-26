import type { WebAgent } from './manager'

/**
 * manager-api 的时间是上海时间，写成 "2026-12-26 10:00:00"。Safari 的 Date.parse 不认中间的空格，
 * 会得到 NaN，所以这里按 +08:00 自己拼成标准写法再解析。数字当作毫秒。
 */
export function serverTime(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim()
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2}(?:\.\d{1,3})?)?$/.exec(text)
  const parsed = Date.parse(local ? `${local[1]}T${local[2]}${local[3] || ':00'}+08:00` : text)
  return Number.isFinite(parsed) ? parsed : null
}

/** 所有角色里最近一轮对话的时间，没有聊过时为 null。 */
export function latestConversationAt(agents: WebAgent[]) {
  let latest: number | null = null
  for (const item of agents) {
    const at = serverTime(item.lastConversationAt)
    if (at != null && (latest == null || at > latest)) latest = at
  }
  return latest
}

/**
 * 打开页面时停在哪个角色上。当前选中的还在就不动（比如刚新建的角色）；
 * 否则按服务端记的最近对话时间，换了设备也对；都没聊过时用这个浏览器记住的；再没有就是列表第一个。
 */
export function selectInitialAgent(agents: WebAgent[], current: string, saved: string | null) {
  if (agents.some((item) => item.id === current)) return current
  let recent: WebAgent | null = null
  let recentAt = -Infinity
  for (const item of agents) {
    const at = serverTime(item.lastConversationAt)
    if (at != null && at > recentAt) { recent = item; recentAt = at }
  }
  if (recent) return recent.id
  if (saved && agents.some((item) => item.id === saved)) return saved
  return agents[0]?.id || ''
}

/** 重发时从对话里拿掉失败的那句话，以及这一轮已经出来的半截回复。别的消息不动。 */
export function withoutFailedTurn<T extends { role: string; turn?: string }>(messages: T[], failed: { message: T; turnId: string | null }) {
  return messages.filter((item) => item !== failed.message
    && !(failed.turnId && item.role === 'assistant' && item.turn === failed.turnId))
}
