import { describe, expect, it } from 'vitest'
import { latestConversationAt, selectInitialAgent, serverTime, withoutFailedTurn } from './trial-flow'

const agent = (id: string, lastConversationAt?: string | null) => ({ id, activeVersionNo: 1, lastConversationAt })

describe('trial flow', () => {
  it('reads the server time format as Shanghai time without relying on Date.parse accepting a space', () => {
    expect(serverTime('2026-12-26 10:00:00')).toBe(Date.UTC(2026, 11, 26, 2, 0, 0))
    expect(serverTime('2026-12-26T10:00:00+08:00')).toBe(Date.UTC(2026, 11, 26, 2, 0, 0))
    expect(serverTime(1_700_000_000_000)).toBe(1_700_000_000_000)
    expect(serverTime('')).toBeNull()
    expect(serverTime('not a date')).toBeNull()
    expect(serverTime(null)).toBeNull()
  })

  it('selects the role with the newest conversation before local memory', () => {
    expect(selectInitialAgent([agent('old', '2026-12-01 09:00:00'), agent('new', '2026-12-20 08:00:00'), agent('never')], '', 'old')).toBe('new')
  })

  it('uses local memory when no role has a conversation and otherwise uses the first role', () => {
    expect(selectInitialAgent([agent('a'), agent('b', null)], '', 'b')).toBe('b')
    expect(selectInitialAgent([agent('a'), agent('b')], '', 'gone')).toBe('a')
    expect(selectInitialAgent([agent('a'), agent('b')], '', null)).toBe('a')
    expect(selectInitialAgent([], '', 'a')).toBe('')
  })

  it('keeps the role that is already selected, such as one just created', () => {
    expect(selectInitialAgent([agent('fresh'), agent('talked', '2026-12-20 08:00:00')], 'fresh', null)).toBe('fresh')
  })

  it('finds the latest conversation across roles', () => {
    expect(latestConversationAt([agent('a', '2026-12-01 09:00:00'), agent('b', '2026-12-20 08:00:00'), agent('c')]))
      .toBe(Date.UTC(2026, 11, 20, 0, 0, 0))
    expect(latestConversationAt([agent('a')])).toBeNull()
  })

  it('removes only the failed message and the partial reply of that turn', () => {
    const before = { role: 'user', text: '早' }
    const answer = { role: 'assistant', text: '早呀', turn: 't0' }
    const failed = { role: 'user', text: '你好' }
    const partial = { role: 'assistant', text: '半截', turn: 't1' }
    expect(withoutFailedTurn([before, answer, failed, partial], { message: failed, turnId: 't1' })).toEqual([before, answer])
    expect(withoutFailedTurn([before, answer, failed], { message: failed, turnId: null })).toEqual([before, answer])
  })
})
