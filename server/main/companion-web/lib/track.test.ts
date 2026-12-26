import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushTracking, track } from './track'

function sentEvents(call: unknown[]) {
  return (JSON.parse(String((call[1] as RequestInit).body)) as { events: unknown[] }).events
}

describe('track', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // 测试环境没有本地存储，用一个只在内存里的代替。
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, String(value)) },
      removeItem: (key: string) => { stored.delete(key) },
    })
    flushTracking()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('batches events and sends them shortly after', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)

    track('mic_started')
    track('mic_failed', { reason: 'NotAllowedError' })
    expect(fetchMock).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2000)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/events')
    expect(sentEvents(fetchMock.mock.calls[0])).toHaveLength(2)
    expect(sentEvents(fetchMock.mock.calls[0])[0]).toMatchObject({ name: 'mic_started', props: { visitor_id: expect.any(String) } })
    expect(sentEvents(fetchMock.mock.calls[0])[1]).toMatchObject({ name: 'mic_failed', props: { reason: 'NotAllowedError', visitor_id: expect.any(String) } })
  })

  it('gives every event the same random visitor id and keeps it in the browser', async () => {
    vi.resetModules()
    const fresh = await import('./track')
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)

    fresh.track('login_page_viewed')
    fresh.track('sms_requested')
    fresh.flushTracking()

    const [first, second] = sentEvents(fetchMock.mock.calls[0]) as Array<{ props: { visitor_id: string } }>
    expect(first.props.visitor_id).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(second.props.visitor_id).toBe(first.props.visitor_id)
    expect(window.localStorage.getItem('companion.visitor-id')).toBe(first.props.visitor_id)
  })

  it('still reports on browsers without crypto.randomUUID', async () => {
    vi.resetModules()
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) })
    const fresh = await import('./track')
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)

    expect(() => fresh.track('login_page_viewed')).not.toThrow()
    fresh.flushTracking()

    expect(sentEvents(fetchMock.mock.calls[0])[0]).toMatchObject({ name: 'login_page_viewed', props: { visitor_id: '07'.repeat(16) } })
  })

  it('never lets a failing report surface as an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))

    track('quota_reached')
    await vi.advanceTimersByTimeAsync(2000)

    track('reconnect_failed')
    expect(() => flushTracking()).not.toThrow()
  })

  it('sends a full batch right away instead of letting the queue grow', () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)

    for (let index = 0; index < 20; index += 1) track('page_view')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentEvents(fetchMock.mock.calls[0])).toHaveLength(20)
  })
})
