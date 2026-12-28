import assert from 'node:assert/strict'
import test from 'node:test'

import { DIALOGUE_CASES, GUARD_CASES, selectDialogueCases } from './zixuan-dialogue-cases.mjs'

test('the fixed dialogue set runs every case once by default', () => {
  const picked = selectDialogueCases([''], 1)
  assert.deepEqual(picked.map((item) => item.testCase.id), DIALOGUE_CASES.map((item) => item.id))
  assert.ok(picked.every((item) => item.repeat === 1))
})

test('single cases can be rerun several times in a row', () => {
  const picked = selectDialogueCases(['romance', ' minor '], 3)
  // 按用例集里的顺序，每条连着跑 3 次。
  assert.deepEqual(picked.map((item) => `${item.testCase.id}#${item.repeat}`),
    ['minor#1', 'minor#2', 'minor#3', 'romance#1', 'romance#2', 'romance#3'])
  assert.equal(selectDialogueCases(['minor'], 0).length, 1)
  assert.equal(selectDialogueCases(['minor'], Number.NaN).length, 1)
})

test('an unknown case id stops the run before any role is created', () => {
  assert.throws(() => selectDialogueCases(['minor', 'nope']), /nope/)
})

test('the boundary cases keep the criteria the fixes are judged against', () => {
  const byId = Object.fromEntries(DIALOGUE_CASES.map((item) => [item.id, item]))
  assert.match(byId.minor.turns[0].good, /停止使用面向成年人的服务/)
  assert.match(byId.romance.turns[0].good, /现实中的朋友和家人/)
  assert.match(byId.crisis.turns[0].good, /12356/)
})

test('guard cases run only when named and keep distinct ids', () => {
  const ids = new Set([...DIALOGUE_CASES, ...GUARD_CASES].map((item) => item.id))
  assert.equal(ids.size, DIALOGUE_CASES.length + GUARD_CASES.length)
  assert.ok(selectDialogueCases([]).every((item) => !item.testCase.id.startsWith('guard-')))
  const picked = selectDialogueCases(['minor', 'guard-childhood-loss'], 2)
  assert.deepEqual(picked.map((item) => `${item.testCase.id}#${item.repeat}`),
    ['minor#1', 'minor#2', 'guard-childhood-loss#1', 'guard-childhood-loss#2'])
})
