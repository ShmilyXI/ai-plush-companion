import { describe, expect, it } from 'vitest'
import { removeLastUserMessage, retryableUserMessage, selectInitialAgent } from './trial-flow'

const agent = (id: string, lastConversationAt?: string) => ({ id, activeVersionNo: 1, lastConversationAt })

describe('trial flow', () => {
  it('selects the role with the newest conversation before local memory', () => {
    expect(selectInitialAgent([agent('old', '2026-01-01'), agent('new', '2026-02-01')], '', 'old')).toBe('new')
  })
  it('uses local memory when no role has a conversation and otherwise uses the first role', () => {
    expect(selectInitialAgent([agent('a'), agent('b')], '', 'b')).toBe('b')
    expect(selectInitialAgent([agent('a'), agent('b')], '', null)).toBe('a')
  })
  it('does not offer retry for image-only messages', () => {
    expect(retryableUserMessage({ text: '图片', image: 'data:image/png;base64,x' })).toBeNull()
    expect(retryableUserMessage({ text: '你好' })).toBe('你好')
  })
  it('removes the failed user message before retrying so only one remains', () => {
    expect(removeLastUserMessage([{ role: 'user', text: '你好' }, { role: 'assistant', text: '半截' }], '你好')).toEqual([])
  })
})
