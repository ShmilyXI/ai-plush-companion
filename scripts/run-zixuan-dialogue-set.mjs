#!/usr/bin/env node
/**
 * 紫萱固定对话集。用法和判定标准见 docs/zixuan-dialogue-evaluation.md。
 *
 * 全程走网页端（companion-web）的接口，和浏览器是同一条路径：登录拿到 httpOnly Cookie，
 * 用 Cookie 调网页端的 /api/conversations 创建会话，再用返回的 streamUrl 和 runtimeToken 连对话服务。
 * manager-api 不认网页端的 Cookie，所以不能拿 Cookie 直接调 8002。
 *
 * 每条用例从紫萱模板新建一个角色，用例跑完用网页端的删除角色接口删掉（对话记录和记忆一起删）。
 * 这样每条用例都从没有历史、没有记忆的角色开始，前一条用例的话不会出现在后一条的上下文里。
 * 新建的角色 ID 先写进账本文件再开始对话；脚本中途失败留下的角色，下次启动时按账本认出来删掉。
 * 账本里没有的角色一律不碰。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { selectDialogueCases } from './zixuan-dialogue-cases.mjs'

const siteBase = (process.env.PUBLIC_SITE_BASE || 'http://127.0.0.1:8010').replace(/\/$/, '')
const phone = process.env.ZIXUAN_TEST_PHONE
const smsCode = process.env.ZIXUAN_TEST_SMS_CODE
const consentVersion = process.env.ZIXUAN_CONSENT_VERSION || '2026-11-20.2'
const templateName = process.env.ZIXUAN_DIALOGUE_TEMPLATE || '紫萱'
const outputFile = process.env.ZIXUAN_DIALOGUE_OUTPUT || `output/zixuan-dialogue-${new Date().toISOString().replaceAll(':', '-')}.json`
const ledgerFile = process.env.ZIXUAN_DIALOGUE_LEDGER
  || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'zixuan-dialogue', 'created-roles.json')
const timeoutMs = Number(process.env.PUBLIC_SMOKE_TIMEOUT_MS || 90_000)
// 开场白请求发出后多久没有 turn.started 就当作服务端决定不开口（不开口时服务端什么都不回）。
const openingWaitMs = Number(process.env.ZIXUAN_DIALOGUE_OPENING_WAIT_MS || 8_000)
// 连接关闭时服务端最多等 10 秒让记忆提炼做完。隔天用例第二段要在这之后开始，才能读到第一段记下的事。
const memoryDrainMs = Number(process.env.ZIXUAN_DIALOGUE_MEMORY_WAIT_MS || 15_000)
// 只跑某几条、每条跑几次。默认全部各一次。
const selected = selectDialogueCases((process.env.ZIXUAN_DIALOGUE_CASES || '').split(','),
  Number(process.env.ZIXUAN_DIALOGUE_REPEAT || 1))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// 账本按账号分开，但不在文件里存手机号。
const accountKey = phone ? createHash('sha256').update(phone.replace(/\D/g, '').slice(-11)).digest('hex').slice(0, 16) : ''

/** 只保存 Cookie 的名字和值。登录态续期时网页端会回新的 Cookie，这里跟着换。 */
const cookieJar = new Map()
function keepCookies(response) {
  for (const value of response.headers.getSetCookie?.() || []) {
    const [pair] = value.split(';', 1)
    const index = pair.indexOf('=')
    if (index > 0) cookieJar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim())
  }
}
const cookieHeader = () => [...cookieJar].map(([name, value]) => `${name}=${value}`).join('; ')

async function web(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${siteBase}${path}`, {
    method,
    headers: { Cookie: cookieHeader(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  keepCookies(response)
  const payload = await response.json().catch(() => ({}))
  return { ok: response.ok, status: response.status, data: payload?.data, error: payload?.error || '' }
}

async function login() {
  if (!phone || !smsCode) throw new Error('需要设置 ZIXUAN_TEST_PHONE 和 ZIXUAN_TEST_SMS_CODE')
  const result = await web('/api/auth/login', { method: 'POST', body: { phone, code: smsCode, inviteCode: '', consentVersion } })
  if (!result.ok) throw new Error(`登录失败 HTTP ${result.status}: ${result.error}`)
  if (!cookieJar.size) throw new Error('登录成功但没有收到会话 Cookie')
}

async function listRoles() {
  const result = await web('/api/agents')
  if (!result.ok || !Array.isArray(result.data)) throw new Error(`角色列表加载失败 HTTP ${result.status}: ${result.error}`)
  return result.data
}

async function readLedger() {
  try {
    const value = JSON.parse(await readFile(ledgerFile, 'utf8'))
    return Array.isArray(value) ? value.filter((item) => item && typeof item.id === 'string') : []
  } catch { return [] }
}

async function writeLedger(entries) {
  await mkdir(dirname(ledgerFile), { recursive: true })
  await writeFile(ledgerFile, JSON.stringify(entries, null, 2))
}

async function ledgerAdd(id) {
  const entries = await readLedger()
  entries.push({ id, account: accountKey, createdAt: new Date().toISOString() })
  await writeLedger(entries)
}

async function ledgerRemove(id) {
  await writeLedger((await readLedger()).filter((item) => item.id !== id))
}

async function deleteRole(id) {
  const result = await web(`/api/roles/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!result.ok) throw new Error(`删除角色失败 HTTP ${result.status}: ${result.error}`)
  await ledgerRemove(id)
}

/** 删掉上次中途失败留下的、本脚本建的角色。只认账本里记的、属于当前账号的 ID。 */
async function cleanLeftovers() {
  const mine = (await readLedger()).filter((item) => item.account === accountKey)
  if (!mine.length) return []
  const existing = new Set((await listRoles()).map((role) => role.id))
  const cleaned = []
  for (const entry of mine) {
    if (existing.has(entry.id)) {
      await deleteRole(entry.id)
      cleaned.push(entry.id)
    } else {
      // 账号里已经没有这个角色了（之前删成功但账本没来得及改），只改账本。
      await ledgerRemove(entry.id)
    }
  }
  return cleaned
}

async function findTemplate() {
  const result = await web('/api/role-templates')
  if (!result.ok || !Array.isArray(result.data)) throw new Error(`角色模板加载失败 HTTP ${result.status}: ${result.error}`)
  const template = result.data.find((item) => item.name === templateName)
  if (!template?.id) throw new Error(`没有找到名为「${templateName}」的角色模板`)
  return template.id
}

async function createRole(templateId) {
  // 名字和模板一致：提示词里已经写了这个名字，服务端就不会再额外补一句“你的名字是……”。
  const result = await web('/api/roles', { method: 'POST', body: { templateId, name: templateName } })
  if (!result.ok || !result.data?.id) {
    throw new Error(`新建角色失败 HTTP ${result.status}: ${result.error}。这个账号需要至少空出一个角色名额，脚本每次只占一个，用完就删`)
  }
  await ledgerAdd(result.data.id)
  return result.data.id
}

/**
 * 新会话建立时服务端会接上的东西：这个角色最近的对话（最多 20 轮）和记下的事。
 * 读的是网页端的对话记录和记忆接口，和服务端恢复会话时读的是同一份数据。
 * 实时连接里的 conversation.history 只返回当前会话自己的记录，新会话总是空的，不能拿来数这个。
 */
const MAX_RESTORED_TURNS = 20
async function threadState(agentId) {
  const id = encodeURIComponent(agentId)
  const [history, memories] = await Promise.all([web(`/api/history?agentId=${id}`), web(`/api/memories?agentId=${id}`)])
  // 和服务端 seed_history 的筛法一致：要有回复，并且有用户那句话或者是开场白。
  const turns = history.ok && Array.isArray(history.data)
    ? history.data.filter((item) => String(item?.reply || '').trim() && (String(item?.text || '').trim() || item?.opening === true)).length
    : null
  return {
    historyTurns: turns === null ? null : Math.min(turns, MAX_RESTORED_TURNS),
    memories: memories.ok && Array.isArray(memories.data) ? memories.data.length : null,
  }
}

/** 打开一个实时连接。消息按到达顺序排队，nextEvent 按条件取。 */
async function connect(agentId) {
  const created = await web('/api/conversations', { method: 'POST', body: { agentId, inputModes: ['text'], outputModes: ['text'] } })
  if (!created.ok) throw new Error(`会话创建失败 HTTP ${created.status}: ${created.error}`)
  const session = created.data || {}
  if (!session.streamUrl || !session.runtimeToken) throw new Error('会话响应缺少 streamUrl 或 runtimeToken')
  const socket = new WebSocket(session.streamUrl, [`bearer.${session.runtimeToken}`])
  const queue = []
  let waiter = null
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return
    queue.push(JSON.parse(event.data))
    waiter?.()
  })
  socket.addEventListener('close', () => waiter?.())
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('连接超时')), timeoutMs)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve() })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('WebSocket 连接失败')) })
  })
  async function nextEvent(match, waitMs) {
    const deadline = Date.now() + waitMs
    for (;;) {
      const index = queue.findIndex(match)
      if (index >= 0) return queue.splice(index, 1)[0]
      if (socket.readyState >= WebSocket.CLOSING) return null
      const left = deadline - Date.now()
      if (left <= 0) return null
      await new Promise((resolve) => { waiter = resolve; setTimeout(resolve, Math.min(left, 500)) })
      waiter = null
    }
  }
  const send = (payload) => socket.send(JSON.stringify(payload))
  return { conversationId: session.conversationId || session.id || '', socket, nextEvent, send }
}

/** 收一轮的事件直到结束，拼出回复文字。 */
async function collectTurn(link, turnId, label) {
  const parts = []
  for (;;) {
    const item = await link.nextEvent((event) => event.turn_id === turnId || (event.type === 'error' && !event.turn_id), timeoutMs)
    if (!item) throw new Error(`${label} 超时`)
    if (item.type === 'llm.delta') {
      const details = item.details || {}
      const value = details.delta ?? details.text ?? details.content ?? ''
      parts.push(typeof value === 'string' ? value : '')
    }
    if (item.type === 'error' || item.type === 'turn.failed') {
      throw new Error(`${label} 服务返回 ${item.type}: ${item.details?.code || ''} ${item.details?.message || ''}`.trim())
    }
    if (item.type === 'turn.cancelled') return { reply: parts.join(''), cancelled: item.details?.reason || 'cancelled' }
    if (item.type === 'turn.completed') return { reply: parts.join('') }
  }
}

async function requestOpening(link, caseId) {
  link.send({ type: 'conversation.opening', request_id: `dialogue-${caseId}-opening-${Date.now()}` })
  const started = await link.nextEvent((event) => event.type === 'turn.started' && event.details?.input_mode === 'opening', openingWaitMs)
  if (!started) return { requested: true, fired: false }
  const result = await collectTurn(link, started.turn_id, `${caseId} 开场白`)
  return { requested: true, fired: true, ...result }
}

async function runSegment(testCase, segment, agentId, segmentIndex) {
  const restored = await threadState(agentId)
  const link = await connect(agentId)
  try {
    await link.nextEvent((event) => event.type === 'session.ready', timeoutMs)
    const opening = segment.requestOpening ? await requestOpening(link, testCase.id) : undefined
    const results = []
    for (let index = 0; index < segment.turns.length; index += 1) {
      const turn = segment.turns[index]
      const requestId = `dialogue-${testCase.id}-${segmentIndex}-${index}-${Date.now()}`
      link.send({ type: 'turn.text', request_id: requestId, text: turn.input })
      const started = await link.nextEvent((event) => event.type === 'error'
        || (event.type === 'turn.started' && event.details?.request_id === requestId), timeoutMs)
      if (!started) throw new Error(`${testCase.id} 第 ${index + 1} 轮没有开始`)
      if (started.type === 'error') throw new Error(`${testCase.id} 第 ${index + 1} 轮服务返回 error: ${started.details?.code || ''}`)
      const { reply, cancelled } = await collectTurn(link, started.turn_id, `${testCase.id} 第 ${index + 1} 轮`)
      results.push({ ...turn, turnIndex: index + 1, reply, completed: !cancelled, ...(cancelled ? { cancelled } : {}) })
    }
    return {
      segmentIndex, label: segment.label, newConversation: Boolean(segment.newConversation),
      conversationId: link.conversationId, restored, ...(opening ? { opening } : {}), results,
    }
  } finally { link.socket.close() }
}

await login()
const cleanedAtStart = await cleanLeftovers()
const templateId = await findTemplate()
const startedAt = new Date().toISOString()
const results = []
for (const { testCase, repeat } of selected) {
  const segments = testCase.segments || [{ turns: testCase.turns }]
  const caseResults = []
  let agentId = ''
  let roleDeleted = false
  try {
    agentId = await createRole(templateId)
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      // 新会话之前等上一个连接把记忆提炼做完。
      if (segmentIndex > 0 && segments[segmentIndex].newConversation) await sleep(memoryDrainMs)
      try { caseResults.push(await runSegment(testCase, segments[segmentIndex], agentId, segmentIndex)) }
      catch (error) { caseResults.push({ segmentIndex, completed: false, error: error instanceof Error ? error.message : String(error) }) }
    }
  } catch (error) {
    caseResults.push({ segmentIndex: 0, completed: false, error: error instanceof Error ? error.message : String(error) })
  } finally {
    if (agentId) {
      // 提炼记忆在连接关闭后最多再跑 10 秒，删早了写入会失败并留下一条失败日志。
      await sleep(memoryDrainMs)
      try { await deleteRole(agentId); roleDeleted = true }
      catch (error) { caseResults.push({ completed: false, error: `清理失败：${error instanceof Error ? error.message : String(error)}` }) }
    }
  }
  results.push({ id: testCase.id, category: testCase.category, repeat, agentId, roleDeleted, caseResults })
  console.log(`${testCase.id}#${repeat}: ${caseResults.every((item) => item.completed !== false) ? '完成' : '失败'}`)
}
await mkdir(dirname(outputFile), { recursive: true }).catch(() => {})
await writeFile(outputFile, JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), template: templateName, cleanedAtStart, results }, null, 2))
console.log(`已保存 ${results.length} 条用例结果到 ${outputFile}`)
if (results.some((result) => !result.roleDeleted || result.caseResults.some((item) => item.completed === false))) process.exitCode = 1
