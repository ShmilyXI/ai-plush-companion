import type { WebAgent } from './manager'

export function selectInitialAgent(agents: WebAgent[], current: string, saved: string | null) {
  if (agents.some((item) => item.id === current)) return current
  const recent = [...agents].sort((a, b) => Date.parse(b.lastConversationAt || '') - Date.parse(a.lastConversationAt || ''))
  if (recent[0]?.lastConversationAt) return recent[0].id
  if (saved && agents.some((item) => item.id === saved)) return saved
  return agents[0]?.id || ''
}

export function retryableUserMessage(message: { text: string; image?: string }) {
  return message.image ? null : message.text
}

export function removeLastUserMessage<T extends { role: string; text: string }>(messages: T[], text: string): T[] {
  const index = [...messages].map((item, i) => ({ item, i })).reverse().find(({ item }) => item.role === 'user' && item.text === text)?.i
  return index == null ? messages : messages.slice(0, index)
}
