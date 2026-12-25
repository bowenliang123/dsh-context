// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  contextBreakdownOf,
  contextPressureOf,
  conversationNodesOf,
  imageLoaderOf,
  numOf,
  timelineOf,
  activeMsOf,
  timingOf,
  tokenUsageOf,
  type ClientCtx,
  type ConversationNodeLike,
} from '../../src/client/services'
import type { TimingTotals } from '../../src/shared/types'
import { ctxWith } from './helpers/servicesCtx'

const useChatOf =
  (snapshot: unknown) =>
  <T>(sel: (s: unknown) => T) =>
    sel(snapshot)
describe('conversationNodesOf — the chat-seat window join', () => {
  const nodes: ConversationNodeLike[] = [
    { kind: 'user', seq: 1 },
    { kind: 'assistant', seq: 2 },
  ]

  test('serves the chat seat (ChatSnapshot.legacy.nodes)', () => {
    const out = conversationNodesOf({ useChat: useChatOf({ legacy: { nodes } }) })
    assert.equal(out, nodes)
  })

  test('absent seats, non-array payloads, and hostile seats degrade to undefined', () => {
    assert.equal(conversationNodesOf({}), undefined)
    assert.equal(conversationNodesOf({ useChat: useChatOf({}) }), undefined, 'chat snapshot without legacy')
    assert.equal(conversationNodesOf({ useChat: useChatOf(null) }), undefined, 'null snapshot')
    assert.equal(conversationNodesOf({ useChat: useChatOf({ legacy: { nodes: 'nope' }, nodes: { values: () => ({}) } }) }), undefined, 'non-array values result')
    assert.equal(conversationNodesOf({ useChat: useChatOf({ nodes: 7 }) }), undefined, 'non-object nodes store')
    assert.equal(conversationNodesOf({ useChat: useChatOf({ nodes: {} }) }), undefined, 'store without values method')
    assert.equal(
      conversationNodesOf({
        useChat: useChatOf({
          get nodes() {
            throw new Error('store getter failed')
          },
        }),
      }),
      undefined,
      'throwing store getter',
    )
    assert.equal(
      conversationNodesOf({
        useChat: () => {
          throw new Error('boom')
        },
      }),
      undefined,
      'hostile seat',
    )
  })

  test('maps the 0.4.0 ChatNodeStore shape (values()) outside the selector, keeping root tool-result meta/subCalls and skipping hostile items', () => {
    const rootResult: Record<string, unknown> = {
      kind: 'tool-result',
      seq: 20,
      call: { name: 'bash', argsRaw: '{"command":"ls"}' },
      content: [{ type: 'text', text: 'ls out' }],
      isError: true,
      meta: { window: [1, 5] },
    }
    rootResult.subCalls = [{ kind: 'tool-result', seq: 21 }, rootResult]
    const hostileItem = {
      kind: 'tool-call',
      get data(): unknown {
        throw new Error('item data getter exploded')
      },
    }
    const raw = [
      null,
      { kind: 'assistant-step' },
      { kind: 42, data: {} },
      { kind: 'assistant-step', data: { finalNode: null } },
      { kind: 'assistant-step', data: { finalNode: { seq: Number.NaN } } },
      { kind: 'assistant-step', data: { finalNode: { seq: 12, messageId: 'm-12' }, blocks: [{ kind: 'text', text: 'from data blocks' }] } },
      { kind: 'assistant-step', data: { finalNode: { seq: 13, blocks: [{ kind: 'reasoning', text: 'fallback blocks' }] } } },
      { kind: 'assistant-step', data: { finalNode: { seq: 14, messageId: 99 } } },
      hostileItem,
      { kind: 'tool-call', data: { root: { kind: 'running-tool' } } },
      { kind: 'tool-call', data: { root: { kind: 'tool-result', seq: NaN } } },
      { kind: 'tool-call', data: { root: undefined } },
      { kind: 'tool-call', data: { root: rootResult } },
      { kind: 'user', data: { seq: 30, content: [{ type: 'text', text: 'u' }] } },
      { kind: 'steering', data: { seq: 31 } },
      { kind: 'context', data: { seq: 32, content: [{ type: 'text', text: 'ctx' }] } },
      { kind: 'turn-trigger', data: { seq: 'bad-seq' } },
      { kind: 'compaction', data: { kind: 'compaction-progress', status: 'running' } },
      { kind: 'compaction', data: { kind: 'compaction', seq: 40 } },
      { kind: 'compaction', data: { kind: 'compaction', seq: 'bad' } },
      { kind: 'manual-compaction', data: { compaction: null } },
      { kind: 'manual-compaction', data: { compaction: { seq: 41 } } },
      { kind: 'manual-compaction', data: { compaction: {} } },
      { kind: 'turn-tail', data: { seq: 99 } },
    ]
    const out = conversationNodesOf({ useChat: useChatOf({ nodes: { values: () => raw } }) })
    assert.ok(out !== undefined)
    assert.deepEqual(
      out.map(n => [n.kind, n.seq]),
      [
        ['assistant', 12],
        ['assistant', 13],
        ['assistant', 14],
        ['tool-result', 20],
        ['user', 30],
        ['user', 31],
        ['user', 32],
        ['compaction', 40],
        ['compaction', 41],
      ],
    )
    assert.deepEqual(out[0]?.blocks, [{ kind: 'text', text: 'from data blocks' }])
    assert.deepEqual(out[1]?.blocks, [{ kind: 'reasoning', text: 'fallback blocks' }])
    assert.deepEqual(out[2]?.blocks, [])
    assert.equal(out[3], rootResult, 'root ToolResultNode passes through verbatim with meta and cyclic subCalls intact')
    assert.deepEqual(out[4]?.content, [{ type: 'text', text: 'u' }])
    assert.deepEqual(out[5]?.content, [])
    assert.equal(out[7]?.summary, null)
    for (const n of out) {
      if (n.seq === 14) assert.ok(!('messageId' in n))
    }
  })

  test('prefers legacy.nodes when both legacy and a store exist', () => {
    const out = conversationNodesOf({ useChat: useChatOf({ legacy: { nodes }, nodes: { values: () => [{ kind: 'user', data: { seq: 99 } }] } }) })
    assert.equal(out, nodes)
  })
})

describe('imageLoaderOf — the uiConversation loader', () => {
  const attachment = { attachmentId: 'a1' }

  test('uses the uiConversation.imageUrl face', async () => {
    const calls: string[] = []
    const load = imageLoaderOf(
      ctxWith({
        uiConversation: {
          imageUrl: (sid: string, att: { attachmentId: string }) => {
            calls.push(`${sid}:${att.attachmentId}`)
            return Promise.resolve('blob:modern')
          },
        },
      }),
      'sv',
    )
    assert.equal(await load!(attachment), 'blob:modern')
    assert.deepEqual(calls, ['sv:a1'])
  })

  test('absent faces, bad session ids, and hostile service reads degrade to undefined', () => {
    assert.equal(imageLoaderOf(ctxWith({}), 'sv'), undefined)
    assert.equal(imageLoaderOf(ctxWith({ uiConversation: {} }), 'sv'), undefined)
    assert.equal(imageLoaderOf(ctxWith({}), undefined), undefined)
    assert.equal(imageLoaderOf(ctxWith({}), ''), undefined)
    const ctxThrows = {
      get: (): never => {
        throw new Error('service absent')
      },
    } as unknown as ClientCtx
    assert.equal(imageLoaderOf(ctxThrows, 'sv'), undefined)
  })
})

describe('numOf', () => {
  test('finite numbers pass through; NaN/Infinity and non-numbers degrade to 0', () => {
    for (const value of [42, 0, -1.5]) assert.equal(numOf(value), value)
    for (const value of [NaN, Infinity, -Infinity, '7', undefined, null, {}]) assert.equal(numOf(value), 0)
  })
})

describe('timelineOf — head tallies on the safe path', () => {
  test('narrows tool/program tallies and command stats, dropping hostile members', () => {
    const out = timelineOf({
      current: { system: 1 },
      requests: 'nope',
      toolTally: { bash: 2, bad: 'x', __proto__: 1, empty: -1 },
      programTally: { ls: 3.9 },
      skillNames: ['tdd', 7, 'ponytail'],
      commandStats: { runs: 3, failed: 'x', ms: 0, bg: 1 },
    })
    assert.deepEqual(out?.toolTally, { bash: 2, __proto__: 0 })
    assert.deepEqual(out?.programTally, { ls: 3 })
    assert.deepEqual(out?.skillNames, ['tdd', 'ponytail'])
    assert.deepEqual(out?.commandStats, { runs: 3, failed: 0, ms: 0, bg: 1 })
    const longKey = 'y'.repeat(130)
    const many: Record<string, number> = {}
    for (let i = 0; i < 140; i++) many[`k${i}`] = i
    const clamped = timelineOf({ current: { system: 1 }, requests: 'nope', toolTally: { [longKey]: 2, ...many } })
    assert.equal(Object.keys(clamped?.toolTally ?? {}).length, 128)
    assert.equal(clamped?.toolTally?.['y'.repeat(120)], 2)
    assert.equal(
      Object.keys(clamped?.toolTally ?? {}).some(key => key.length > 120),
      false,
    )
    const empty = timelineOf({ current: { system: 1 }, requests: 'nope', toolTally: {}, programTally: null, commandStats: null })
    assert.equal(empty?.toolTally, undefined)
    assert.equal(empty?.programTally, undefined)
    assert.equal(empty?.commandStats, undefined)
  })
})

describe('timelineOf', () => {
  const current = { system: 1, tools: 2, user: 3, inject: 4, skill: 0, assistant: 5, assistantReasoning: 3, assistantAnswerTokens: 2, assistantCallTokens: 1, tool: 6, total: 7 }

  test('a well-formed wire value passes through by reference; non-records stay null', () => {
    const wire = {
      ok: true,
      model: 'deepseek-v4-flash',
      provider: 'deepseek',
      contextWindow: 128000,
      current,
      generatedReasoning: 2,
      requests: [],
      events: [],
      nodes: [],
      archive: [],
      droppedNodes: 0,
    }
    assert.equal(timelineOf(wire), wire)
    const withSkills = { ...wire, skillNames: ['tdd', 'ponytail'] }
    assert.equal(timelineOf(withSkills), withSkills)
    assert.deepEqual(timelineOf({ ...wire, skillNames: ['tdd', 7] })?.skillNames, ['tdd'])
    assert.equal(timelineOf({ ...wire, skillNames: 'bad' })?.skillNames, undefined)
    for (const bad of [null, undefined, 5, 'x']) assert.equal(timelineOf(bad), null)
  })

  test('current missing/non-object rebuilds a zeroed breakdown; partial fields are numOf-coerced', () => {
    for (const bad of [{}, { current: null }, { current: 7 }]) {
      assert.deepEqual(timelineOf(bad)?.current, {
        system: 0,
        tools: 0,
        user: 0,
        inject: 0,
        skill: 0,
        assistant: 0,
        assistantReasoning: 0,
        assistantAnswerTokens: 0,
        assistantCallTokens: 0,
        tool: 0,
        total: 0,
      })
    }
    const out = timelineOf({ current: { system: 12, tools: 'x', user: undefined } })
    assert.deepEqual(out?.current, { system: 12, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, assistantReasoning: 0, assistantAnswerTokens: 0, assistantCallTokens: 0, tool: 0, total: 0 })
  })

  test('the assistant subset fields survive the sanitizing path; a hostile generated count drops alone', () => {
    const out = timelineOf({
      current: { system: 1, assistant: 5, assistantReasoning: 3, assistantAnswerTokens: 2, assistantCallTokens: 1 },
      generatedReasoning: 4,
      generatedAnswerTokens: 1,
      generatedCallTokens: 1,
      requests: 'nope',
    })
    assert.equal(out?.current.assistantReasoning, 3)
    assert.equal(out?.current.assistantAnswerTokens, 2)
    assert.equal(out?.current.assistantCallTokens, 1)
    assert.equal(out?.generatedReasoning, 4)
    assert.equal(out?.generatedAnswerTokens, 1)
    assert.equal(out?.generatedCallTokens, 1)
    for (const bad of [-1, '4', Number.NaN, Number.POSITIVE_INFINITY]) {
      const dropped = timelineOf({ current: 1, generatedReasoning: bad, generatedAnswerTokens: bad, generatedCallTokens: bad, requests: 'nope' })
      assert.ok(dropped !== null)
      assert.ok(!('generatedReasoning' in dropped), String(bad))
      assert.ok(!('generatedAnswerTokens' in dropped), String(bad))
      assert.ok(!('generatedCallTokens' in dropped), String(bad))
    }
  })

  test('non-array collections become empty lists', () => {
    const out = timelineOf({ current, requests: 'nope', events: 7, nodes: null, archive: undefined })
    assert.ok(out !== null)
    assert.deepEqual(out.requests, [])
    assert.deepEqual(out.events, [])
    assert.deepEqual(out.nodes, [])
    assert.deepEqual(out.archive, [])
  })

  test('a junk entry inside an otherwise well-formed value leaves the fast path and is dropped', () => {
    const good = { seq: 1, time: 1, system: 0, tools: 0, user: 1, inject: 0, assistant: 0, tool: 0, total: 1 }
    const out = timelineOf({ ok: true, current, requests: [good, null], events: [7], nodes: [{ kind: 'message', seq: 1 }, null, 42, 's'], archive: [], droppedNodes: 0 })
    assert.ok(out !== null)
    assert.deepEqual(out.requests, [good])
    assert.deepEqual(out.events, [])
    assert.deepEqual(out.nodes, [{ kind: 'message', seq: 1 }])
  })

  test('model/provider/contextWindow/maxOutputTokens/reasoningEffort and the numeric tallies prove their shapes; malformed scalars drop alone', () => {
    const kept = timelineOf({ current: 1, model: 'm', provider: 'p', contextWindow: 100, maxOutputTokens: 256000, reasoningEffort: 'max' })
    assert.ok(kept !== null)
    assert.equal(kept.model, 'm')
    assert.equal(kept.provider, 'p')
    assert.equal(kept.contextWindow, 100)
    assert.equal(kept.maxOutputTokens, 256000)
    assert.equal(kept.reasoningEffort, 'max')
    const dropped = timelineOf({ current: 1, model: 5, provider: {}, contextWindow: 'x', reasoningEffort: 7 })
    assert.ok(dropped !== null)
    for (const key of ['model', 'provider', 'contextWindow', 'reasoningEffort']) assert.ok(!(key in dropped), key)
    for (const maxOutputTokens of ['256000', Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      const capped = timelineOf({ current: 1, maxOutputTokens })
      assert.ok(capped !== null)
      assert.ok(!('maxOutputTokens' in capped), String(maxOutputTokens))
    }

    const scalars = timelineOf({ current: 1, images: 3, toolCalls: 2, ptcRuns: 32, ptcInnerCalls: 98, ptcIncomplete: true, humanInputs: 5, surfaceFloor: 10, archiveFloor: 4, droppedNodes: 4 })
    assert.ok(scalars !== null)
    assert.deepEqual([scalars.images, scalars.toolCalls, scalars.humanInputs, scalars.surfaceFloor, scalars.archiveFloor, scalars.droppedNodes], [3, 2, 5, 10, 4, 4])
    assert.deepEqual([scalars.ptcRuns, scalars.ptcInnerCalls, scalars.ptcIncomplete], [32, 98, true])
    const droppedScalars = timelineOf({
      current: 1,
      images: 'n',
      toolCalls: {},
      ptcRuns: -1,
      ptcInnerCalls: 'x',
      ptcIncomplete: 'yes',
      humanInputs: 'x',
      surfaceFloor: null,
      archiveFloor: true,
      droppedNodes: 'x',
    })
    assert.ok(droppedScalars !== null)
    for (const key of ['images', 'toolCalls', 'ptcRuns', 'ptcInnerCalls', 'ptcIncomplete', 'humanInputs', 'surfaceFloor', 'archiveFloor']) assert.ok(!(key in droppedScalars), key)
    assert.equal(droppedScalars.droppedNodes, 0)
  })

  test('lastUser keeps a bounded string; empty or junk drops', () => {
    assert.equal(timelineOf({ current: 1, lastUser: 'fix the flaky spec' })?.lastUser, 'fix the flaky spec')
    assert.equal(timelineOf({ current: 1, lastUser: 'y'.repeat(500) })?.lastUser?.length, 200)
    assert.ok(!('lastUser' in (timelineOf({ current: 1, lastUser: '' }) ?? {})))
    for (const junk of [7, null, {}]) {
      const out = timelineOf({ current: 1, lastUser: junk })
      assert.ok(out !== null && !('lastUser' in out))
    }
  })

  test('cost is rebuilt per provider/model/period; garbage drops or zeroes', () => {
    const cost = {
      'deepseek-official': {
        'deepseek-v4-flash': {
          peak: { uncached: 5, cacheRead: 'x', cacheWrite: null, output: 7 },
          off: { uncached: 1, cacheRead: 2, cacheWrite: 3, output: 4 },
          junk: { uncached: 9, cacheRead: 0, cacheWrite: 0, output: 0 },
          broken: null,
          'broken-array': [],
        },
        'deepseek-v4-pro': { peak: [], off: null },
        'broken-null': null,
        'broken-array': [],
      },
      junk: 'not-a-record',
      empty: {},
    }
    const kept = timelineOf({ current: 1, cost })
    assert.ok(kept !== null)
    assert.deepEqual(kept.cost, {
      'deepseek-official': {
        'deepseek-v4-flash': { peak: { uncached: 5, cacheRead: 0, cacheWrite: 0, output: 7 }, off: { uncached: 1, cacheRead: 2, cacheWrite: 3, output: 4 } },
        'deepseek-v4-pro': {},
      },
      empty: {},
    })
    assert.notEqual(kept.cost, cost, 'the served buckets are a rebuilt copy, never the raw value')
    for (const bad of [[], null, 5]) {
      const out = timelineOf({ current: 1, cost: bad })
      assert.ok(out !== null)
      assert.ok(!('cost' in out))
    }
    const proven = { 'deepseek-official': { 'deepseek-v4-flash': { peak: { uncached: 1, cacheRead: 2, cacheWrite: 3, output: 4 } } } }
    const base = { current: { system: 1, tools: 1, user: 1, inject: 1, skill: 1, assistant: 1, tool: 1, total: 8 }, requests: [], events: [], nodes: [], archive: [] }
    assert.equal(timelineOf({ ...base, cost: proven })?.cost, proven, 'a structurally proven cost keeps the fast path reference')
    assert.ok(!('cost' in (timelineOf({ ...base, cost: 'junk' }) ?? {})), 'a hostile cost drops through the sanitizer')
  })

  test('the unsupported gate record survives the sanitizing slow path only when well-formed', () => {
    const kept = timelineOf({ current: 1, unsupported: { current: '0.1.1-rc.2', minimum: '0.2.0-rc.2' } })
    assert.ok(kept !== null)
    assert.deepEqual(kept.unsupported, { current: '0.1.1-rc.2', minimum: '0.2.0-rc.2' })
    for (const bad of ['x', null, {}, { current: 1, minimum: 'm' }, { current: 'c' }]) {
      const out = timelineOf({ current: 1, unsupported: bad })
      assert.ok(out !== null)
      assert.ok(!('unsupported' in out), JSON.stringify(bad))
    }
  })

  test('the split-generation slim head: counters/anchor/revision and their own ledgers survive', () => {
    const head = {
      ok: true,
      model: 'm',
      current,
      counts: { turns: 3, steps: 12, injects: 2, compactions: 1, prunes: 0, skills: 4 },
      last: { seq: 9, total: 100, prompt: 90 },
      detailRev: 12,
      humanInputs: 2,
      answers: 3,
      fileOps: [{ seq: 2, path: 'a.ts', kind: 'read', tool: 'read', err: false, added: 0, removed: 0 }],
      fileOpsFloor: 5,
      commands: [{ seq: 3, time: 1, tool: 'bash', cmd: 'ls', start: 1, status: 'completed', err: false }],
      commandsFloor: 2,
      commandStats: { runs: 7, failed: 1, ms: 900, bg: 1 },
      spans: [{ kind: 'ttft', start: 0, end: 100 }, null],
    }
    const out = timelineOf(head)
    assert.ok(out !== null)
    assert.deepEqual(out.counts, { turns: 3, steps: 12, injects: 2, compactions: 1, prunes: 0, skills: 4 })
    assert.equal(out.humanInputs, 2)
    assert.equal(out.answers, 3)
    assert.deepEqual(out.last, { seq: 9, total: 100, prompt: 90 })
    assert.equal(out.detailRev, 12)
    assert.equal(out.fileOps?.length, 1, 'the op log survives the head sanitize')
    assert.equal(out.fileOpsFloor, 5)
    assert.equal(out.commands?.length, 1, 'the command log survives the head sanitize')
    assert.equal(out.commandsFloor, 2)
    assert.deepEqual(out.commandStats, { runs: 7, failed: 1, ms: 900, bg: 1 })
    assert.equal(out.spans?.length, 1, 'the strip spans survive, junk entries dropped')
    const noStats = timelineOf({ current, commandStats: 'junk' })
    assert.ok(noStats !== null && !('commandStats' in noStats))

    const partial = timelineOf({ current, counts: { turns: 2, steps: 'many', events: 3, modelSwitches: 4 }, last: { seq: 'x' }, detailRev: 'r', answers: 'many' })
    assert.ok(partial !== null)
    assert.deepEqual(partial.counts, { turns: 2, steps: 0, events: 3, modelSwitches: 4, injects: 0, compactions: 0, prunes: 0, skills: 0 })
    assert.ok(!('answers' in partial), 'a wrong-typed answers tally drops like any other scalar')
    assert.ok(!('last' in partial), 'a wrong-typed seq drops the anchor whole')
    assert.ok(!('detailRev' in partial), 'a wrong-typed revision drops the marker (reads as the inline generation)')
    const noCounts = timelineOf({ current, counts: 'junk', last: null, detailRev: NaN })
    assert.ok(noCounts !== null)
    assert.ok(!('counts' in noCounts))
    assert.ok(!('last' in noCounts))
    assert.ok(!('detailRev' in noCounts))
    const badTotal = timelineOf({ current, last: { seq: 1, total: 'x' } })
    assert.ok(badTotal !== null && !('last' in badTotal))
    const noPrompt = timelineOf({ current, last: { seq: 1, total: 7 } })
    assert.ok(noPrompt !== null)
    assert.deepEqual(noPrompt.last, { seq: 1, total: 7 })
  })
})

describe('contextPressureOf', () => {
  test('the three wire fields pass, each re-proved as a finite number; the rest drops individually', () => {
    assert.deepEqual(contextPressureOf({ pressureTokens: 10, projectedTokens: 30, contextWindow: 128000 }), { pressureTokens: 10, projectedTokens: 30, contextWindow: 128000 })
    assert.deepEqual(contextPressureOf({ pressureTokens: 10, surfaceTokens: 20 }), { pressureTokens: 10 })
    assert.deepEqual(contextPressureOf({ projectedTokens: 'x' }), {})
    assert.deepEqual(contextPressureOf({ contextWindow: Number.NaN }), {})
    assert.deepEqual(contextPressureOf({}), {})
    for (const bad of [null, undefined, 42]) assert.equal(contextPressureOf(bad), null)
  })
})

describe('contextBreakdownOf', () => {
  test('all three finite numbers pass as a value; a non-record or missing/non-finite field degrades the whole to null', () => {
    assert.deepEqual(contextBreakdownOf({ systemTokens: 1, toolsTokens: 2, messageTokens: 3 }), { systemTokens: 1, toolsTokens: 2, messageTokens: 3 })
    for (const bad of [null, 'x']) assert.equal(contextBreakdownOf(bad), null)
    for (const bad of [
      { toolsTokens: 2, messageTokens: 3 },
      { systemTokens: NaN, toolsTokens: 2, messageTokens: 3 },
      { systemTokens: 1, toolsTokens: 'x', messageTokens: 3 },
      { systemTokens: 1, toolsTokens: Infinity, messageTokens: 3 },
      { systemTokens: 1, toolsTokens: 2, messageTokens: undefined },
      { systemTokens: 1, toolsTokens: 2, messageTokens: -Infinity },
    ])
      assert.equal(contextBreakdownOf(bad), null, JSON.stringify(bad))
  })
})

describe('tokenUsageOf', () => {
  test('the four-bucket wire value passes as a value; a missing/wrong-typed/non-finite bucket degrades the WHOLE value to null', () => {
    const good = { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }
    assert.deepEqual(tokenUsageOf(good), good)
    assert.equal(tokenUsageOf({ uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 3 }), null, 'missing bucket')
    assert.equal(tokenUsageOf({ total: { input: 100 } }), null, 'a foreign record shape')
    for (const key of Object.keys(good) as (keyof typeof good)[]) {
      assert.equal(tokenUsageOf({ ...good, [key]: 'x' }), null, `${key} wrong-typed`)
      assert.equal(tokenUsageOf({ ...good, [key]: Number.NaN }), null, `${key} non-finite`)
    }
    for (const bad of [null, undefined, 3]) assert.equal(tokenUsageOf(bad), null)
  })
})

describe('timingOf', () => {
  const wellFormed = { wallMs: 60_000, ttftMs: 8_000, genMs: 12_000, calls: 4, toolsMs: 30_000, toolCalls: 9, tools: { bash: { calls: 5, ms: 20_000 }, read: { calls: 4, ms: 10_000 } } }

  test('a well-formed value round-trips every scalar and row; non-records stay null', () => {
    assert.deepEqual(timingOf(wellFormed), wellFormed)
    for (const bad of [null, undefined, 'x', 5]) assert.equal(timingOf(bad), null)
  })

  test('wrong-typed or negative scalars zero out', () => {
    const out = timingOf({ wallMs: -1, ttftMs: 'x', genMs: NaN, calls: Infinity, toolsMs: Infinity, toolCalls: 3 })
    assert.deepEqual(out, { wallMs: 0, ttftMs: 0, genMs: 0, calls: 0, toolsMs: 0, toolCalls: 3, tools: {} })
  })

  test('rows failing the shape drop individually; a non-record tools map degrades to an empty ranking', () => {
    const out = timingOf({ wallMs: 10, tools: { good: { calls: 1, ms: 5 }, noCalls: { ms: 5 }, negMs: { calls: 1, ms: -5 }, nullRow: null, numRow: 7 } })
    assert.deepEqual(out?.tools, { good: { calls: 1, ms: 5 } })
    for (const tools of [null, 'x', 5, [{ calls: 1, ms: 1 }]]) {
      const empty = timingOf({ wallMs: 1, tools })
      assert.deepEqual(empty?.tools, {})
    }
  })

  test('a hostile __proto__ row is skipped, not assigned as the prototype', () => {
    const out = timingOf({ wallMs: 1, tools: JSON.parse('{"__proto__": {"calls": 1, "ms": 5}}') as unknown })
    assert.deepEqual(out?.tools, {})
    assert.equal(Object.getPrototypeOf(out?.tools ?? {}), Object.prototype)
  })

  test('the idle carve and the hostile idle scalar ride the optional face; activeMsOf prices wall minus idle', () => {
    assert.deepEqual(timingOf({ ...wellFormed, idleMs: 5_000 }), { ...wellFormed, idleMs: 5_000 })
    assert.ok(!('idleMs' in (timingOf({ ...wellFormed, idleMs: -1, toolBusyMs: 3 }) ?? {})), 'a negative carve degrades to absent')
    for (const timing of [null, undefined]) assert.equal(activeMsOf(timing), 0)
    assert.equal(activeMsOf({ ...wellFormed, wallMs: 0, idleMs: 5_000 }), 0)
    assert.equal(activeMsOf({ ...wellFormed, idleMs: 0 }), 60_000, 'a zero carve keeps the wall')
    assert.equal(activeMsOf({ ...wellFormed, idleMs: Number.NaN }), 60_000, 'a hostile carve keeps the wall')
    assert.equal(activeMsOf({ ...wellFormed, idleMs: 90_000 }), 0, 'the carve clamps to the wall')
    assert.equal(activeMsOf(wellFormed), 60_000, 'a pre-field row keeps the wall')
    assert.equal(activeMsOf({ ...wellFormed, idleMs: 5_000 }), 55_000)
  })

  test('optional split and block fields stay ABSENT when absent, pass through when well-formed, and drop alone when hostile', () => {
    const bare = timingOf(wellFormed)
    assert.ok(bare !== null)
    for (const k of ['reasoningMs', 'textMs', 'toolArgMs', 'reasoningBlocks', 'textBlocks', 'toolArgBlocks']) assert.equal(Object.hasOwn(bare, k), false, `${k} stays absent`)
    const split = { reasoningMs: 5_000, textMs: 2_000, toolArgMs: 3_000, reasoningBlocks: 3, textBlocks: 1, toolArgBlocks: 9 }
    assert.deepEqual(timingOf({ ...wellFormed, ...split }), { ...wellFormed, ...split })
    const out = timingOf({ ...wellFormed, reasoningMs: 'x', textMs: -5, toolArgMs: 1_000, reasoningBlocks: 'x', textBlocks: -1, toolArgBlocks: 4 })
    assert.equal(out?.reasoningMs, undefined)
    assert.equal(out?.textMs, undefined)
    assert.equal(out?.toolArgMs, 1_000)
    assert.equal(out?.reasoningBlocks, undefined)
    assert.equal(out?.textBlocks, undefined)
    assert.equal(out?.toolArgBlocks, 4)
    for (const field of ['reasoningMs', 'textBlocks'] as const) {
      const out2 = timingOf({ ...wellFormed, [field]: Number.NaN })
      assert.equal(out2?.[field], undefined, `${field} cannot slip through`)
      assert.equal(out2?.wallMs, wellFormed.wallMs)
    }
  })
})

describe('timelineOf — the live system-prompt nodes', () => {
  const current = { system: 1, tools: 2, user: 3, inject: 4, skill: 0, assistant: 5, tool: 6, total: 7 }
  const base = { ok: true, current, requests: [], events: [], nodes: [], archive: [], droppedNodes: 0 }

  test('a well-formed systems list passes through by reference (fast path)', () => {
    const wire = { ...base, systems: [{ seq: 3, time: 300, tokens: 42 }] }
    assert.equal(timelineOf(wire), wire)
  })

  test('a malformed list takes the sanitizing slow path: entries re-proved and seq-ordered', () => {
    const wire = {
      ...base,
      systems: [
        { seq: 9, time: 900, tokens: 5 },
        null,
        7,
        { seq: 'x', time: 1, tokens: 1 },
        { seq: 2, time: Number.NaN, tokens: 1 },
        { seq: 2, time: 200, tokens: 'nope' },
        { seq: 2, time: 200, tokens: 8 },
        { seq: 5, time: 500, tokens: 3 },
      ],
    }
    const out = timelineOf(wire)
    assert.ok(out !== (wire as unknown))
    assert.deepEqual(out?.systems, [
      { seq: 2, time: 200, tokens: 8 },
      { seq: 5, time: 500, tokens: 3 },
      { seq: 9, time: 900, tokens: 5 },
    ])
  })

  test('section metadata keeps retired entries without an order', () => {
    const out = timelineOf({
      ...base,
      systems: [
        null,
        {
          seq: 7,
          time: 700,
          tokens: 10,
          sections: [
            { name: 'retired', state: 'retired', noticeIndex: [0] },
            { name: 'active', order: 1, state: 'active', contentIndex: 1 },
          ],
        },
      ],
    })
    assert.deepEqual(out?.systems?.[0].sections, [
      { name: 'retired', state: 'retired', noticeIndex: [0] },
      { name: 'active', order: 1, state: 'active', contentIndex: 1 },
    ])
  })

  test('sanitizes system lifecycle fields and malformed section entries', () => {
    const out = timelineOf({
      ...base,
      systems: [
        null,
        {
          seq: 7,
          time: 700,
          tokens: 10,
          position: 7,
          gone: 9,
          reset: true,
          complete: true,
          rebuilt: true,
          sections: [
            null,
            { name: '', state: 'active', order: 1 },
            { name: 'bad-state', state: 'other', order: 1 },
            { name: 'missing-order', state: 'active' },
            { name: 'nan-order', state: 'active', order: Number.NaN },
            { name: 'bad-retired-order', state: 'retired', order: 'old' },
            { name: 'nan-retired-order', state: 'retired', order: Number.NaN },
            { name: 'ordered-retired', state: 'retired', order: 2 },
            { name: 'valid', state: 'active', order: 1, contentIndex: -1, noticeIndex: [0, 'x', 2, -1] },
          ],
        },
        { seq: 8, time: 800, tokens: 5, position: Number.NaN, gone: Number.NaN },
      ],
      systemArchive: [{ seq: 1, time: 100, tokens: 1, gone: 7 }],
    })
    assert.deepEqual(out?.systemArchive, [{ seq: 1, time: 100, tokens: 1, gone: 7 }])
    assert.deepEqual(out?.systems, [
      {
        seq: 7,
        time: 700,
        tokens: 10,
        position: 7,
        gone: 9,
        reset: true,
        complete: true,
        rebuilt: true,
        sections: [
          { name: 'ordered-retired', order: 2, state: 'retired' },
          { name: 'valid', order: 1, state: 'active', noticeIndex: [0, 2] },
        ],
      },
      { seq: 8, time: 800, tokens: 5 },
    ])
  })

  test('system sorting uses seq as the tie breaker for inherited positions', () => {
    const out = timelineOf({ ...base, systems: [null, { seq: 9, time: 900, tokens: 5, position: 1 }, { seq: 2, time: 200, tokens: 3, position: 1 }] })
    assert.deepEqual(
      out?.systems?.map(node => node.seq),
      [2, 9],
    )
  })

  test('new system fields and systemArchive always take the sanitizing path', () => {
    const wire = { ...base, systems: [{ seq: 1, time: 100, tokens: 5, sections: {} }], systemArchive: {} }
    const out = timelineOf(wire)
    assert.notEqual(out, wire)
    assert.deepEqual(out?.systems, [{ seq: 1, time: 100, tokens: 5 }])
    assert.deepEqual(out?.systemArchive, [])
  })

  test('an absent systems key stays absent; a non-list becomes empty', () => {
    assert.equal('systems' in (timelineOf(base) ?? {}), false)
    assert.deepEqual(timelineOf({ ...base, systems: 'nope' })?.systems, [])
  })
})

describe('timelineOf — timing integration', () => {
  const current = { system: 1, tools: 2, user: 3, inject: 4, skill: 0, assistant: 5, tool: 6, total: 7 }
  const base = { ok: true, current, requests: [], events: [], nodes: [], archive: [], droppedNodes: 0 }
  const timing: TimingTotals = { wallMs: 60_000, ttftMs: 8_000, genMs: 12_000, calls: 4, toolsMs: 30_000, toolCalls: 9, tools: { bash: { calls: 5, ms: 20_000 } } }

  test('a well-formed timing passes through by reference (fast path)', () => {
    const wire = { ...base, timing }
    assert.equal(timelineOf(wire), wire)
    const busy = { ...timing, toolBusyMs: 25_000 }
    assert.equal(timelineOf({ ...base, timing: busy })?.timing, busy, 'the optional busy union tolerates the fast path')
  })

  test('the throughput seat survives the system-metadata sanitizing path', () => {
    const paired = { ...timing, speedTokens: 12_345, speedMs: 42_720 }
    const wire = { ...base, timing: paired, systems: [{ seq: 1, time: 100, tokens: 5, position: 1 }] }
    const out = timelineOf(wire)
    assert.notEqual(out, wire)
    assert.deepEqual(out?.timing, paired)
  })

  test('a non-record timing is omitted entirely (no null-valued key)', () => {
    const out = timelineOf({ ...base, timing: 'corrupt' })
    assert.ok(out !== null)
    assert.ok(!('timing' in out))
  })

  test('every timingFastOk rejection arm routes down the sanitizing slow path', () => {
    const sanitized = (timingValue: unknown): TimingTotals => {
      const out = timelineOf({ ...base, timing: timingValue })
      assert.ok(out !== null)
      return out.timing as TimingTotals
    }
    assert.deepEqual(sanitized({ ...timing, wallMs: 'x' }), { ...timing, wallMs: 0 })
    for (const tools of [null, [{ calls: 1, ms: 1 }], 5]) assert.deepEqual(sanitized({ ...timing, tools }), { ...timing, tools: {} })
    assert.deepEqual(sanitized({ ...timing, tools: { bash: null } }), { ...timing, tools: {} })
    assert.deepEqual(sanitized({ ...timing, tools: { bash: 5 } }), { ...timing, tools: {} })
    assert.deepEqual(sanitized({ ...timing, tools: { bash: { calls: 'x', ms: 1 } } }), { ...timing, tools: {} })
    assert.deepEqual(sanitized({ ...timing, tools: { bash: { calls: 1, ms: 'x' } } }), { ...timing, tools: {} })
    assert.deepEqual(sanitized({ ...timing, reasoningMs: 'x' }), timing)
    assert.deepEqual(sanitized({ ...timing, textMs: Number.NaN }), timing)
    assert.deepEqual(sanitized({ ...timing, toolArgMs: -1 }), timing)
    for (const bad of ['x', -1, Number.NaN]) assert.deepEqual(sanitized({ ...timing, toolBusyMs: bad }), timing)
    for (const bad of ['x', -1, Number.NaN]) {
      assert.deepEqual(sanitized({ ...timing, speedTokens: bad }), timing)
      assert.deepEqual(sanitized({ ...timing, speedMs: bad }), timing)
    }
    assert.deepEqual(sanitized({ ...timing, toolBusyMs: 25_000 }), { ...timing, toolBusyMs: 25_000 })
    assert.deepEqual(sanitized({ ...timing, wallMs: 'x', toolBusyMs: 25_000 }), { ...timing, wallMs: 0, toolBusyMs: 25_000 })
  })
})
