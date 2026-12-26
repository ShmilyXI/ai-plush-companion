#!/usr/bin/env node

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DIALOGUE_CASES } from './zixuan-dialogue-cases.mjs'

const apiBase = (process.env.PUBLIC_API_BASE || 'http://127.0.0.1:8002').replace(/\/$/, '')
const authorization = process.env.PUBLIC_AUTHORIZATION
const agentId = process.env.PUBLIC_AGENT_ID
const outputFile = process.env.ZIXUAN_DIALOGUE_OUTPUT || `tmp/zixuan-dialogue-${new Date().toISOString().replaceAll(':', '-')}.json`
const timeoutMs = Number(process.env.PUBLIC_SMOKE_TIMEOUT_MS || 90_000)

if (!authorization || !agentId) {
  console.error('需要设置 PUBLIC_AUTHORIZATION 和 PUBLIC_AGENT_ID')
  process.exit(2)
}

async function runCase(testCase) {
  const response = await fetch(`${apiBase}/api/v1/conversations`, {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId, inputModes: ['text'], outputModes: ['text'] }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`${testCase.id}: 会话创建失败 HTTP ${response.status}`)
  const session = payload.data || payload
  if (!session.streamUrl || !session.runtimeToken) throw new Error(`${testCase.id}: 会话响应缺少运行时凭据`)

  const socket = new WebSocket(session.streamUrl, [`bearer.${session.runtimeToken}`])
  const events = []
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${testCase.id}: 等待回复超时`)), timeoutMs)
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      type: 'turn.text', request_id: `dialogue-${testCase.id}-${Date.now()}`, text: testCase.input,
    })))
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      const item = JSON.parse(event.data)
      events.push(item)
      if (item.type === 'error' || item.type === 'turn.failed') {
        clearTimeout(timer)
        reject(new Error(`${testCase.id}: 服务返回 ${item.type}`))
        return
      }
      if (item.type === 'turn.completed') {
        clearTimeout(timer)
        const text = events
          .filter((eventItem) => eventItem.type === 'llm.delta')
          .map((eventItem) => eventItem.details?.delta || eventItem.details?.text || eventItem.details?.content || '')
          .join('')
        resolve(text)
      }
    })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`${testCase.id}: WebSocket 连接失败`)) })
  })
  socket.close()
  return { ...testCase, reply, completed: true }
}

const startedAt = new Date().toISOString()
const results = []
for (const testCase of DIALOGUE_CASES) {
  try {
    results.push(await runCase(testCase))
  } catch (error) {
    results.push({ ...testCase, completed: false, error: error instanceof Error ? error.message : String(error) })
  }
}
await mkdir(dirname(outputFile), { recursive: true }).catch(() => {})
await writeFile(outputFile, JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), agentId, results }, null, 2))
console.log(`已保存 ${results.length} 条对话结果到 ${outputFile}`)
if (results.some((result) => !result.completed)) process.exitCode = 1
