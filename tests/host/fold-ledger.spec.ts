import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { dayKeyOf } from '../../src/shared/days'
import { assistantMessage, codeDispatch, codeDispatchStart, endSeed, stepEnd, stepStart, toolCall, toolResult, userMessage } from './helpers/events'
import { driveTimeline } from './helpers/projection'

const text = (value: string) => [{ type: 'text', text: value }]

function chunkAt(time: number): unknown {
  return { type: 'chunk', time, chunk: { type: 'text-delta', text: 'x' } }
}

describe('request-time daily ledger', () => {
  test('timing and token composition stay on the request-start day across midnight', () => {
    const start = new Date(2026, 10, 1, 23, 59, 59).getTime()
    const day = dayKeyOf(start)
    assert.ok(day !== null)
    const drive = driveTimeline([
      userMessage(1, text('hello'), { kind: 'user' }, { time: start }),
      stepStart(2, { time: start }),
      assistantMessage(3, {
        time: start + 5_000,
        content: text('reply'),
        usage: { inputTokens: 10, cacheReadTokens: 2, cacheWriteTokens: 1, outputTokens: 5, reasoningTokens: 2 },
        stream: [chunkAt(start + 1_000)],
      }),
      stepEnd(4, { time: start + 6_000 }),
    ])
    assert.deepEqual(Object.keys(drive.state.timingDays ?? {}), [day])
    assert.deepEqual(Object.keys(drive.state.tokenDays ?? {}), [day])
    assert.equal(drive.state.timingDays?.[day].calls, 1)
    assert.equal(drive.state.timingDays?.[day].ttftMs, 1_000)
    assert.equal(drive.state.timingDays?.[day].wallMs, 6_000)
    assert.equal(drive.state.timingDays?.[day].idleMs, undefined)
    const tokens = drive.state.tokenDays?.[day] ?? {}
    assert.equal(
      Object.values(tokens).reduce((sum, value) => sum + value, 0),
      18,
    )
    assert.deepEqual(drive.view.timingDays, drive.state.timingDays)
    assert.deepEqual(drive.view.tokenDays, drive.state.tokenDays)
  })

  test('tool runs book their request-start day and inherited seeds clear both ledgers', () => {
    const start = new Date(2026, 10, 2, 12).getTime()
    const day = dayKeyOf(start)
    assert.ok(day !== null)
    const events = [
      stepStart(1, { time: start }),
      toolCall(2, { callId: 'c', name: 'read', time: start + 100 }),
      toolResult(3, { callId: 'c', content: text('ok'), time: start + 600 }),
      stepEnd(4, { time: start + 1_000 }),
    ]
    const drive = driveTimeline(events)
    assert.equal(drive.state.timingDays?.[day].toolCalls, 1)
    assert.equal(drive.state.timingDays?.[day].toolsMs, 500)
    assert.equal(drive.state.timingDays?.[day].wallMs, 1_000)
    assert.equal(drive.state.timingDays?.[day].toolBusyMs, 500)
    const seeded = driveTimeline([...events, endSeed(5, { inherited: true })]).state
    assert.equal(seeded.timingDays, undefined)
    assert.equal(seeded.tokenDays, undefined)
  })

  test('a PTC dispatch keeps the root request day when stepStart moves', () => {
    const first = new Date(2026, 10, 3, 23, 59, 59).getTime()
    const next = new Date(2026, 10, 4, 0, 0, 4).getTime()
    const day = dayKeyOf(first)
    assert.ok(day !== null)
    const state = driveTimeline([
      stepStart(1, { time: first }),
      toolCall(2, { callId: 'root', name: 'run_code', arguments: '{}', time: first + 100 }),
      codeDispatchStart(3, { rootCallId: 'root', subCallId: 'sub', name: 'read', time: next }),
      stepStart(4, { time: next + 1_000 }),
      codeDispatch(5, { rootCallId: 'root', subCallId: 'sub', name: 'read', time: next + 1_500 }),
    ]).state
    assert.equal(state.timingDays?.[day]?.toolCalls, 1)
    assert.equal(state.timingDays?.[day]?.toolsMs, 1_500)
    assert.equal(Object.keys(state.timingDays ?? {}).length, 1)
  })

  test('unreadable native instants never create daily buckets while unstarted inner settles book on their settle day', () => {
    const missing = driveTimeline([toolCall(1, { callId: 'c', name: 'read', time: Number.NaN }), toolResult(2, { callId: 'c', content: text('ok'), time: 5_000 })]).state
    assert.equal(missing.timing?.toolCalls, 1)
    assert.equal(missing.timingDays, undefined)
    const start = new Date(2026, 10, 2, 12).getTime()
    const day = dayKeyOf(start)
    assert.ok(day !== null)
    const fallback = driveTimeline([
      toolCall(1, { callId: 'c', name: 'read', time: Number.NaN }),
      stepStart(2, { time: start }),
      toolResult(3, { callId: 'c', content: text('ok'), time: start + 500 }),
    ]).state
    assert.equal(fallback.timingDays?.[day]?.toolCalls, 1)
    const unreadable = driveTimeline([
      codeDispatchStart(1, { rootCallId: 'r', subCallId: 's', name: 'read', time: -86_400_000 }),
      codeDispatch(2, { rootCallId: 'r', subCallId: 's', name: 'read', time: 1_000 }),
    ]).state
    assert.equal(unreadable.timing?.toolCalls, 1)
    assert.equal(unreadable.timing?.toolsMs, 0)
    assert.equal(unreadable.timingDays?.['1970-01-01']?.toolCalls, 1)
    assert.equal(unreadable.timingDays?.['1970-01-01']?.toolsMs, 0)
  })
})
