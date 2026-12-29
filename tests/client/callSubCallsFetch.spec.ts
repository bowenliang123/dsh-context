import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {makeCallSubCallsFetcher} from '../../src/client/historyPage'

interface LogEvent {
  type: string
  seq: number
  time?: number
  data: Record<string, unknown>
}

interface LogEntry {
  event: LogEvent
}

function dshPaginateSlice(entries: readonly LogEntry[], req: {throughSeq: number; beforeSeq?: number; maxMessages?: number}): LogEntry[] {
  const upperSeq = Math.min(req.throughSeq + 1, req.beforeSeq ?? req.throughSeq + 1)
  const endIdxFound = entries.findIndex(e => e.event.seq >= upperSeq)
  const end = endIdxFound < 0 ? entries.length : endIdxFound
  const maxMessages = req.maxMessages ?? 50
  let count = 0
  let cut = 0
  for (let index = end - 1; index >= 0; index--) {
    const ev = entries[index]?.event
    if (ev === undefined || (ev.type !== 'user/message' && ev.type !== 'assistant/message')) continue
    count++
    if (count >= maxMessages) {
      cut = index
      break
    }
  }
  return entries.slice(cut, end)
}

function rootRows(rootCallId: string, startSeq: number, subCount: number): LogEntry[] {
  const rows: LogEntry[] = [{event: {type: 'tool/call', seq: startSeq, time: startSeq, data: {callId: rootCallId, name: 'run_code', arguments: '{"code":"x"}'}}}]
  for (let i = 0; i < subCount; i++) {
    const s = startSeq + 1 + i * 2
    rows.push({event: {type: 'tool/ptc-dispatch-start', seq: s, time: s, data: {subCallId: `${rootCallId}-s${i}`, parentCallId: rootCallId, rootCallId, name: 'read', arguments: {file_path: '/f'}}}})
    rows.push({
      event: {
        type: 'tool/ptc-dispatch',
        seq: s + 1,
        time: s + 1,
        data: {subCallId: `${rootCallId}-s${i}`, parentCallId: rootCallId, rootCallId, name: 'read', isError: false, content: [{type: 'text', text: 'INNER OK'}]},
      },
    })
  }
  const endSeq = startSeq + 1 + subCount * 2
  rows.push({
    event: {
      type: 'tool/result',
      seq: endSeq,
      time: endSeq,
      data: {message: {role: 'tool', toolCallId: rootCallId, content: [{type: 'text', text: 'OUTER'}], source: {kind: 'tool', callId: rootCallId}}},
    },
  })
  return rows
}

type FetchFn = ReturnType<typeof makeCallSubCallsFetcher>

function makeFakeFetcher(rows: LogEntry[], useSlice = false, calls?: Array<{throughSeq: number; beforeSeq?: number; maxMessages?: number; address?: unknown}>): FetchFn {
  const fakePage = (async (req: {throughSeq: number; beforeSeq?: number; maxMessages?: number; address?: unknown}) => {
    if (calls !== undefined) calls.push(req)
    const records = useSlice ? dshPaginateSlice(rows, req) : rows
    return {ok: true, value: {records}}
  }) as unknown as Parameters<typeof makeCallSubCallsFetcher>[2]
  const ctx = {get: () => null} as unknown as Parameters<typeof makeCallSubCallsFetcher>[0]
  return makeCallSubCallsFetcher(ctx, 's-test', fakePage)
}

describe('makeCallSubCallsFetcher', () => {
  test('distinguishes found outer result with zero inner from missing outer result and guards invalid input', async () => {
    const calls: Array<{throughSeq: number; beforeSeq?: number; maxMessages?: number; address?: unknown}> = []
    const fetcher = makeFakeFetcher(rootRows('root1', 100, 3), false, calls)
    const found = await fetcher('root1', 110)
    assert.ok(found !== null && found.subCalls.length === 3)
    assert.deepEqual(calls[0], {address: {kind: 'session', sessionId: 's-test'}, throughSeq: 109, beforeSeq: 110, maxMessages: 120})
    assert.equal(await fetcher('root1', 999), found, 'cache hit by callId returns same result without extra RPC')
    assert.equal(calls.length, 1)
    const zeroFetcher = makeFakeFetcher(rootRows('zero1', 300, 0))
    assert.deepEqual(await zeroFetcher('zero1', 305), {subCalls: [], truncated: false})
    assert.equal(await fetcher('unknown-id', 110), null)
    const singleMiss = makeFakeFetcher(rootRows('root1', 100, 1))
    assert.equal(await singleMiss('unknown-id', 110), null)
    assert.equal(await fetcher('', 110), null)
    assert.equal(await fetcher('root1', 0), null)
    assert.equal(await fetcher('root1', -2), null)
  })

  test('step-anchored cutSeq finds older execution even when session tail is far ahead (F1 regression)', async () => {
    const log: LogEntry[] = []
    for (let seq = 0; seq <= 1200; seq += 4) log.push({event: {type: 'user/message', seq, time: seq, data: {content: [{type: 'text', text: 'msg'}]}}})
    log.push({event: {type: 'assistant/message', seq: 200, time: 200, data: {message: {content: []}}}})
    for (const r of rootRows('c-old', 205, 12)) log.push(r)
    log.push({event: {type: 'assistant/message', seq: 250, time: 250, data: {message: {content: []}}}})
    log.sort((a, b) => a.event.seq - b.event.seq)
    const tailFetcher = makeFakeFetcher(log, true)
    const stepFetcher = makeFakeFetcher(log, true)
    assert.equal(await tailFetcher('c-old', 1201), null, 'tail-anchored page misses old execution (the F1 bug)')
    const found = await stepFetcher('c-old', 250)
    assert.ok(found !== null, 'step-anchored cutSeq=250 finds old outer result')
    assert.equal(found.subCalls.length, 12, 'all 12 inner calls of old program recovered from step window')
  })

  test('pre-caches sibling results from the same page and never negative-caches misses', async () => {
    const calls: Array<{throughSeq: number; beforeSeq?: number; maxMessages?: number; address?: unknown}> = []
    const fetchInner = makeFakeFetcher([...rootRows('rootA', 400, 2), ...rootRows('rootB', 430, 3)], false, calls)
    const a = await fetchInner('rootA', 440)
    assert.ok(a !== null && a.subCalls.length === 2)
    const b = await fetchInner('rootB', 999)
    assert.ok(b !== null && b.subCalls.length === 3, 'sibling rootB reused from pre-cached page without second RPC')
    assert.equal(calls.length, 1, 'one RPC served both sibling program cards')
    assert.equal(await fetchInner('', 440), null)
    assert.equal(await fetchInner('rootA', -1), null)
    assert.equal(calls.length, 1, 'invalid args short-circuit without RPC')
    assert.equal(await fetchInner('miss-root', 440), null)
    await fetchInner('miss-root', 440)
    assert.equal(calls.length, 3, 'missing outer result null is not negative-cached')
  })
})
