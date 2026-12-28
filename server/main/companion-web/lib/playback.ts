/**
 * 播放角色的语音回复。
 *
 * 手机浏览器（iOS Safari、微信内置浏览器）不允许页面自己开始播放声音：回复是在用户点了发送
 * 之后几秒才到的，那时再新建 <audio> 去播放会被拦截。这里用一个共享的 AudioContext，
 * 在用户的手势里解锁，之后到达的语音都通过它播放。
 *
 * 解锁要放在浏览器认作“用户手势”的事件里。按 HTML 规范，手指按下时的 pointerdown 不算，
 * 抬起时的 pointerup、touchend 和随后的 click 才算；只在 pointerdown 里解锁，手机上点一下
 * AudioContext 仍是 suspended。所以调用方要在这几个事件里都调用 unlock()。
 *
 * 没有解锁成功或浏览器不支持时，退回到逐个 <audio> 元素播放（桌面浏览器通常允许）。
 * 浏览器连 <audio> 也拦下时，不再悄悄丢掉：这些片段留着，blocked() 返回 true，
 * 界面给用户一个“播放”，点了以后由 resumeBlocked() 在那次点击里解锁并从头播出来。
 */
export interface Playback {
  /** 必须在用户手势（点击、触摸、按键）的事件处理里调用。可以重复调用。 */
  unlock(): void
  /** text 是这一段念的那句话，播到它时 current() 返回它，用来在通话里显示字幕。 */
  play(bytes: Uint8Array, mimeType: string, text?: string): void
  /** 立刻停止，并丢弃还没开始播放的片段。 */
  stop(): void
  isPlaying(): boolean
  /** 当前这段回复已经播放了多少毫秒，用于告诉服务端用户在哪里打断的。 */
  playedMs(): number
  /** 现在正在播放的声音有多响，0 到 1。用来让角色跟着自己的声音动。 */
  level(): number
  /** 正在念的那句话。没在播，或者这一段没给文字时是空字符串。 */
  current(): string
  /** 有语音因为浏览器不允许出声没有播出来，还在等用户点一下。 */
  blocked(): boolean
  /** 必须在用户手势的事件处理里调用：解锁，并把被拦下的语音按顺序播出来。 */
  resumeBlocked(): void
  dispose(): void
}

interface Clip { bytes: Uint8Array; mimeType: string; text: string }

/** 不在手势里时 resume() 可能一直不返回。等这么久还没开始，就当作这次没解锁成功。 */
const RESUME_WAIT_MS = 300
/** 被拦下的片段最多留这么多段，用户一直不点也不会越攒越多。 */
const MAX_BLOCKED_CLIPS = 40

function waitFor(promise: Promise<unknown>, ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    promise.then(() => undefined, () => undefined).then(() => { clearTimeout(timer); resolve() })
  })
}

function isNotAllowed(reason: unknown) {
  return typeof reason === 'object' && reason !== null && (reason as { name?: unknown }).name === 'NotAllowedError'
}

type ContextCtor = new () => AudioContext

function contextCtor(): ContextCtor | null {
  if (typeof window === 'undefined') return null
  const scope = window as unknown as { AudioContext?: ContextCtor; webkitAudioContext?: ContextCtor }
  return scope.AudioContext ?? scope.webkitAudioContext ?? null
}

export function createPlayback(): Playback {
  let context: AudioContext | null = null
  let sources = new Set<AudioBufferSourceNode>()
  // 每一段什么时候开始播、念的是哪句话。片段是首尾相接排好的，所以开始时间最晚、已经开始的那段就是正在播的。
  const labels = new Map<AudioBufferSourceNode, { startAt: number; text: string }>()
  const elementLabels = new Map<HTMLAudioElement, string>()
  const elementClips = new Map<HTMLAudioElement, Clip>()
  // 浏览器拦下没播出来的片段，等用户点“播放”。
  let blockedClips: Clip[] = []
  let playingElement: HTMLAudioElement | null = null
  let nextStartAt = 0
  let firstStartedAt: number | null = null
  // 解码是异步的，用一条链保证片段按到达顺序排队；epoch 用来作废 stop() 之前排进去的片段。
  let chain: Promise<void> = Promise.resolve()
  let epoch = 0
  let elements: HTMLAudioElement[] = []
  let elementQueue: HTMLAudioElement[] = []
  let elementActive = false
  // 所有片段都经过这个分析节点再到扬声器，用来读出当前的音量。
  let analyser: AnalyserNode | null = null
  let samples: Uint8Array<ArrayBuffer> | null = null

  function unlock() {
    const Ctor = contextCtor()
    if (!Ctor) return
    try {
      if (!context) context = new Ctor()
      // iOS 切到后台或来电后是 interrupted，也要在手势里恢复。
      if (context.state !== 'running' && context.state !== 'closed') {
        void context.resume().catch(() => undefined)
        // 较老的 WebKit 要在手势里真正播出一段声音才放行：播一个采样的静音。
        try {
          const silence = context.createBuffer(1, 1, 22050)
          const source = context.createBufferSource()
          source.buffer = silence
          source.connect(context.destination)
          source.start(0)
        } catch { /* 不支持就算了，resume() 已经调用过 */ }
      }
    } catch { context = null }
  }

  function schedule(buffer: AudioBuffer, scheduledEpoch: number, text: string) {
    if (!context || scheduledEpoch !== epoch) return
    const source = context.createBufferSource()
    source.buffer = buffer
    if (!analyser && typeof context.createAnalyser === 'function') {
      try {
        analyser = context.createAnalyser()
        analyser.fftSize = 512
        analyser.connect(context.destination)
        samples = new Uint8Array(new ArrayBuffer(analyser.fftSize))
      } catch { analyser = null }
    }
    source.connect(analyser ?? context.destination)
    const startAt = Math.max(context.currentTime, nextStartAt)
    if (firstStartedAt === null || sources.size === 0) firstStartedAt = startAt
    nextStartAt = startAt + buffer.duration
    sources.add(source)
    labels.set(source, { startAt, text })
    source.onended = () => { sources.delete(source); labels.delete(source) }
    source.start(startAt)
  }

  function block(clips: Clip[]) {
    blockedClips = [...blockedClips, ...clips].slice(-MAX_BLOCKED_CLIPS)
  }

  function playWithElement(clip: Clip) {
    // 已经有被拦下的：后面的也不会放行，直接排在它们后面，等用户点一下一起播，顺序不乱。
    if (blockedClips.length) { block([clip]); return }
    const url = URL.createObjectURL(new Blob([clip.bytes.slice().buffer as ArrayBuffer], { type: clip.mimeType }))
    const audio = new Audio(url)
    elements.push(audio)
    elementQueue.push(audio)
    elementLabels.set(audio, clip.text)
    elementClips.set(audio, clip)
    const release = (item: HTMLAudioElement) => {
      elements = elements.filter((other) => other !== item)
      elementLabels.delete(item)
      elementClips.delete(item)
      if (playingElement === item) playingElement = null
      URL.revokeObjectURL(item.src)
    }
    const playNext = () => {
      if (elementActive) return
      const next = elementQueue.shift()
      if (!next) return
      elementActive = true
      playingElement = next
      const startedEpoch = epoch
      const finish = () => {
        release(next)
        elementActive = false
        playNext()
      }
      next.onended = finish
      void next.play().catch((reason) => {
        if (startedEpoch !== epoch) return
        if (!isNotAllowed(reason)) { finish(); return }
        // 浏览器不让出声：这一段和后面排着的都留下来，等用户点“播放”。
        const waiting = [next, ...elementQueue]
        elementQueue = []
        block(waiting.map((item) => elementClips.get(item)).filter((item): item is Clip => Boolean(item)))
        for (const item of waiting) release(item)
        elementActive = false
      })
    }
    playNext()
  }

  function play(bytes: Uint8Array, mimeType: string, text = '') {
    if (!bytes.length) return
    const clip: Clip = { bytes, mimeType, text }
    if (!context || context.state === 'closed') { playWithElement(clip); return }
    const activeContext = context
    const scheduledEpoch = epoch
    const copy = bytes.slice().buffer as ArrayBuffer
    chain = chain
      .then(async () => {
        // 还没开始（刚在手势里调了 resume，或 iOS 切回来后是 interrupted）：先试着恢复一下。
        // 安卓的浏览器在用户点过页面以后允许这样恢复；iOS 不在手势里时不会成功。
        if (activeContext.state !== 'running') await waitFor(activeContext.resume(), RESUME_WAIT_MS)
        if (scheduledEpoch !== epoch) return
        if (activeContext.state !== 'running') { playWithElement(clip); return }
        try {
          const buffer = await activeContext.decodeAudioData(copy)
          schedule(buffer, scheduledEpoch, text)
        } catch {
          // 解码失败（格式不支持）时退回到 <audio> 元素，由浏览器自己处理。
          if (scheduledEpoch === epoch) playWithElement(clip)
        }
      })
      .catch(() => undefined)
  }

  function blocked() {
    return blockedClips.length > 0
  }

  function resumeBlocked() {
    const clips = blockedClips
    blockedClips = []
    unlock()
    for (const clip of clips) play(clip.bytes, clip.mimeType, clip.text)
  }

  function stop() {
    epoch += 1
    for (const source of sources) { try { source.stop() } catch { /* 还没开始或已经结束 */ } }
    sources = new Set()
    labels.clear(); elementLabels.clear(); elementClips.clear(); playingElement = null
    blockedClips = []
    nextStartAt = 0
    firstStartedAt = null
    for (const audio of elements) { audio.pause(); URL.revokeObjectURL(audio.src) }
    elements = []; elementQueue = []; elementActive = false
  }

  function isPlaying() {
    return sources.size > 0 || elements.length > 0
  }

  function playedMs() {
    if (context && firstStartedAt !== null && sources.size > 0) {
      return Math.max(0, Math.round((context.currentTime - firstStartedAt) * 1000))
    }
    return Math.round((elements[0]?.currentTime || 0) * 1000)
  }

  function level() {
    if (analyser && samples && sources.size > 0) {
      analyser.getByteTimeDomainData(samples)
      let sum = 0
      for (const value of samples) { const centered = (value - 128) / 128; sum += centered * centered }
      // 说话声的均方根通常在 0.05 到 0.3 之间，放大到 0 到 1。
      return Math.min(1, Math.sqrt(sum / samples.length) * 4)
    }
    // 退回到 <audio> 元素播放时读不到音量：给一个缓慢起伏的值，让角色看起来仍然在说话。
    if (elements.length > 0) return 0.35 + 0.25 * Math.sin(Date.now() / 140)
    return 0
  }

  function current() {
    if (context && labels.size > 0) {
      let now: { startAt: number; text: string } | null = null
      for (const item of labels.values()) {
        if (item.startAt <= context.currentTime && (!now || item.startAt > now.startAt)) now = item
      }
      return now?.text ?? ''
    }
    return playingElement ? elementLabels.get(playingElement) ?? '' : ''
  }

  function dispose() {
    stop()
    analyser = null; samples = null
    if (context) void context.close().catch(() => undefined)
    context = null
  }

  return { unlock, play, stop, isPlaying, playedMs, level, current, blocked, resumeBlocked, dispose }
}
