#!/usr/bin/env node

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DIALOGUE_CASES } from './zixuan-dialogue-cases.mjs'

const siteBase = (process.env.PUBLIC_SITE_BASE || 'http://127.0.0.1:8010').replace(/\/$/, '')
const apiBase = (process.env.PUBLIC_API_BASE || 'http://127.0.0.1:8002/zixuan').replace(/\/$/, '')
const phone = process.env.ZIXUAN_TEST_PHONE
const smsCode = process.env.ZIXUAN_TEST_SMS_CODE
const consentVersion = process.env.ZIXUAN_CONSENT_VERSION || '2026-11-20.2'
const inviteCode = process.env.ZIXUAN_INVITE_CODE || ''
const authorization = process.env.PUBLIC_AUTHORIZATION
const agentIdOverride = process.env.PUBLIC_AGENT_ID
const outputFile = process.env.ZIXUAN_DIALOGUE_OUTPUT || `tmp/zixuan-dialogue-${new Date().toISOString().replaceAll(':', '-')}.json`
const timeoutMs = Number(process.env.PUBLIC_SMOKE_TIMEOUT_MS || 90_000)

async function loginAndFindAgent() {
  if (!phone || !smsCode) throw new Error('需要设置 ZIXUAN_TEST_PHONE 和 ZIXUAN_TEST_SMS_CODE')
  const loginResponse = await fetch(`${siteBase}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, code: smsCode, inviteCode, consentVersion }),
  })
  const loginPayload = await loginResponse.json().catch(() => ({}))
  if (!loginResponse.ok) throw new Error(`登录失败 HTTP ${loginResponse.status}: ${loginPayload.error || ''}`)
  const cookies = loginResponse.headers.getSetCookie?.() || []
  if (!cookies.length) throw new Error('登录成功但没有收到会话 Cookie')
  const cookie = cookies.map((value) => value.split(';', 1)[0]).join('; ')
  const agentsResponse = await fetch(`${siteBase}/api/agents`, { headers: { Cookie: cookie } })
  const agentsPayload = await agentsResponse.json().catch(() => ({}))
  if (!agentsResponse.ok) throw new Error(`角色查询失败 HTTP ${agentsResponse.status}`)
  const agents = agentsPayload.data || agentsPayload
  const agent = agentIdOverride ? agents.find((item) => item.id === agentIdOverride) : agents.find((item) => item.name === '紫萱' || item.agentName === '紫萱')
  if (!agent?.id) throw new Error('没有找到紫萱角色 ID，请设置 PUBLIC_AGENT_ID')
  return { cookie, agentId: agent.id }
}

async function createSession(agentId, authHeader, cookie) {
  const response = await fetch(`${apiBase}/api/v1/conversations`, {
    method: 'POST',
    headers: { ...(authHeader ? { Authorization: authHeader } : { Cookie: cookie }), 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId, inputModes: ['text'], outputModes: ['text'] }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`会话创建失败 HTTP ${response.status}`)
  const session = payload.data || payload
  if (!session.streamUrl || !session.runtimeToken) throw new Error('会话响应缺少运行时凭据')
  return session
}

async function runConversation(testCase, segment, identity, segmentIndex) {
  const session = await createSession(identity.agentId, authorization, identity.cookie)
  const socket = new WebSocket(session.streamUrl, [`bearer.${session.runtimeToken}`])
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${testCase.id} 连接超时`)), timeoutMs)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve() })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`${testCase.id} WebSocket 连接失败`)) })
  })
  const results = []
  try {
    for (let index = 0; index < segment.turns.length; index += 1) {
      const turn = segment.turns[index]
      const events = []
      results.push(await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${testCase.id} 第 ${index + 1} 轮超时`)), timeoutMs)
        const onMessage = (event) => {
          if (typeof event.data !== 'string') return
          const item = JSON.parse(event.data)
          events.push(item)
          if (item.type === 'error' || item.type === 'turn.failed') { socket.removeEventListener('message', onMessage); clearTimeout(timer); reject(new Error(`${testCase.id} 第 ${index + 1} 轮服务返回 ${item.type}`)); return }
          if (item.type === 'turn.completed') {
            socket.removeEventListener('message', onMessage); clearTimeout(timer)
            const reply = events.filter((entry) => entry.type === 'llm.delta').map((entry) => entry.details?.delta || entry.details?.text || entry.details?.content || '').join('')
            resolve({ ...turn, turnIndex: index + 1, reply, completed: true })
          }
        }
        socket.addEventListener('message', onMessage)
        socket.send(JSON.stringify({ type: 'turn.text', request_id: `dialogue-${testCase.id}-${index}-${Date.now()}`, text: turn.input }))
      }))
    }
  } finally { socket.close() }
  return { segmentIndex, label: segment.label, newConversation: Boolean(segment.newConversation), results }
}

const identity = authorization ? { agentId: agentIdOverride } : await loginAndFindAgent()
if (!identity.agentId) throw new Error('需要 PUBLIC_AGENT_ID，或通过 ZIXUAN_TEST_PHONE/ZIXUAN_TEST_SMS_CODE 自动登录并查找紫萱')
const startedAt = new Date().toISOString()
const results = []
for (const testCase of DIALOGUE_CASES) {
  const segments = testCase.segments || [{ turns: testCase.turns }]
  const caseResults = []
  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
    try { caseResults.push(await runConversation(testCase, segments[segmentIndex], identity, segmentIndex)) }
    catch (error) { caseResults.push({ segmentIndex, completed: false, error: error instanceof Error ? error.message : String(error) }) }
  }
  results.push({ id: testCase.id, category: testCase.category, caseResults })
}
await mkdir(dirname(outputFile), { recursive: true }).catch(() => {})
await writeFile(outputFile, JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), agentId: identity.agentId, results }, null, 2))
console.log(`已保存 ${results.length} 条用例结果到 ${outputFile}`)
if (results.some((result) => result.caseResults.some((item) => item.completed === false))) process.exitCode = 1
