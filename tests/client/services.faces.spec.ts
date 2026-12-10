import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  activityOf,
  costFullyQuantified,
  entrySeated,
  headersOf,
  seedConversationViewVia,
  sessionAddressOf,
  workspaceOf,
  CONTEXT_VIEW_ID,
  type ClientCtx,
} from '../../src/client/services'
import { ctxWith } from './helpers/servicesCtx'

describe('headersOf', () => {
  test('a malformed envelope, epoch, or tool entry degrades the WHOLE value to null', () => {
    for (const value of [
      null,
      7,
      {},
      { headers: 'x' },
      { headers: [null] },
      { headers: ['s'] },
      { headers: [{ tools: 'x' }] },
      { headers: [{ tools: [], systemTokens: 'x' }] },
      { headers: [{ tools: [], systemTokens: Number.NaN }] },
      { headers: [{ tools: [42] }] },
      { headers: [{ tools: [null] }] },
      { headers: [{ tools: [{ name: 7, tokens: 10 }] }] },
      { headers: [{ tools: [{ name: 'bash' }] }] },
      { headers: [{ tools: [{ name: 'bash', tokens: 'x' }] }] },
      { headers: [{ tools: [{ name: 'bash', tokens: Number.NaN }] }] },
      { headers: [{ tools: [{ name: 'bash', tokens: 1, plugin: 7 }] }] },
    ]) assert.equal(headersOf(value), null, JSON.stringify(value))
  })

  test('a tool entry with an optional plugin string passes, and a valid value keeps its reference', () => {
    const value = {
      headers: [
        { seq: 1, time: 1000, tools: [], systemTokens: 12 },
        { seq: 2, time: 2000, tools: [{ name: 'bash', tokens: 10, plugin: 'mcp:x' }] },
      ],
    }
    assert.equal(headersOf(value), value)
    const plain = { headers: [{ seq: 1, time: 1000, tools: [{ name: 'bash', tokens: 10 }], systemTokens: 12 }] }
    assert.equal(headersOf(plain), plain)
  })

  test('a legacy content-bearing epoch (pre-#37 wire) normalizes to the metadata shape; mixed generations price only the unpriced entries', () => {
    const legacy = { headers: [{ seq: 12, time: 1000, system: 'x'.repeat(16), tools: [{ name: 'bash', tokens: 815 }] }] }
    const legacyOut = headersOf(legacy)
    assert.equal(legacyOut?.headers[0]?.systemTokens, 8)
    assert.equal((legacyOut?.headers[0] as { system?: string }).system, 'x'.repeat(16))
    const value = {
      headers: [
        { seq: 0, time: 500, system: 'x'.repeat(16), tools: [] },
        { seq: 1, time: 1000, system: 'prompt', tools: [] },
        { seq: 2, time: 2000, system: 'kept', systemTokens: 55, tools: [] },
        { seq: 3, time: 3000, tools: [] },
      ],
    }
    const out = headersOf(value)
    assert.equal(out?.headers[0]?.systemTokens, 8)
    assert.equal(out?.headers[1]?.systemTokens, Math.ceil(6 / 4) + 4)
    assert.equal(out?.headers[2]?.systemTokens, 55)
    assert.equal(out?.headers[3]?.systemTokens, undefined)
    const unpriced = headersOf({ headers: [{ seq: 1, time: 1, system: '', tools: [] }, { seq: 2, time: 2, system: 7, tools: [] }] })
    assert.equal(unpriced?.headers[0]?.systemTokens, undefined)
    assert.equal(unpriced?.headers[1]?.systemTokens, undefined)
  })
})

describe('workspaceOf', () => {
  test('reads the session row cwd off the sessions list snapshot', () => {
    const ctx = ctxWith({ sessions: { list: { getSnapshot: () => ({ byId: { sv: { cwd: '/repo' } } }) } } })
    assert.equal(workspaceOf(ctx, 'sv'), '/repo')
    assert.equal(workspaceOf(ctx, 'other'), undefined)
  })

  test('absent, malformed, or hostile faces degrade to undefined', () => {
    const throwProp = (): never => { throw new Error('boom') }
    assert.equal(workspaceOf(ctxWith({}), 'sv'), undefined)
    assert.equal(workspaceOf(ctxWith({ sessions: {} }), 'sv'), undefined)
    assert.equal(workspaceOf(ctxWith({ sessions: { list: { getSnapshot: () => ({ byId: { sv: { cwd: 7 } } }) } } }), 'sv'), undefined)
    assert.equal(workspaceOf(ctxWith({ sessions: { list: { getSnapshot: () => ({ byId: { sv: { cwd: '/repo' } } }) } } }), undefined), undefined)
    assert.equal(workspaceOf(ctxWith({ sessions: { list: { getSnapshot: throwProp } } }), 'sv'), undefined)
    assert.equal(workspaceOf(ctxWith({ sessions: { list: { getSnapshot: () => Object.defineProperty({}, 'byId', { get: throwProp }) } } }), 'sv'), undefined)
    assert.equal(workspaceOf(ctxWith({ sessions: { list: { getSnapshot: () => ({ byId: Object.defineProperty({}, 'sv', { get: throwProp }) }) } } }), 'sv'), undefined)
    const ctxThrows = { get: throwProp } as unknown as ClientCtx
    assert.equal(workspaceOf(ctxThrows, 'sv'), undefined)
  })
})

describe('sessionAddressOf — the address a history read must carry', () => {
  const address = (id: string) => ({ parentSessionId: 'p', childSessionId: id, mode: 'continuable' })

  test('a plain session keeps the session address', () => {
    assert.deepEqual(sessionAddressOf(ctxWith({}), 's'), { kind: 'session', sessionId: 's' })
    assert.deepEqual(sessionAddressOf(ctxWith({ sessions: { subagentAddress: () => {} } }), 's'), { kind: 'session', sessionId: 's' })
    assert.deepEqual(sessionAddressOf(ctxWith({}), ''), { kind: 'session', sessionId: '' })
  })

  test('a subagent child carries its direct parent and the harness mode', () => {
    const ctx = ctxWith({ sessions: { subagentAddress: address } })
    assert.deepEqual(sessionAddressOf(ctx, 'c'), { kind: 'subagent', parentSessionId: 'p', childSessionId: 'c', mode: 'continuable' })
    assert.deepEqual(
      sessionAddressOf(ctxWith({ sessions: { subagentAddress: () => ({ ...address('c'), mode: 'one-shot' }) } }), 'c'),
      { kind: 'subagent', parentSessionId: 'p', childSessionId: 'c', mode: 'one-shot' },
    )
  })

  test('an unrecognized or absent mode degrades to the host-accepted unknown', () => {
    for (const mode of [undefined, 'external', 7]) {
      const ctx = ctxWith({ sessions: { subagentAddress: () => ({ ...address('c'), mode }) } })
      assert.deepEqual(sessionAddressOf(ctx, 'c'), { kind: 'subagent', parentSessionId: 'p', childSessionId: 'c', mode: 'unknown' })
    }
  })

  test('the listed subagent row is the fallback the summary-less line needs', () => {
    const ctx = ctxWith({ sessions: { list: { getSnapshot: () => ({ byId: { c: { origin: 'subagent', parentId: 'p' } } }) } } })
    assert.deepEqual(sessionAddressOf(ctx, 'c'), { kind: 'subagent', parentSessionId: 'p', childSessionId: 'c', mode: 'unknown' })
    const fork = ctxWith({ sessions: { list: { getSnapshot: () => ({ byId: { c: { parentId: 'p' } } }) } } })
    assert.deepEqual(sessionAddressOf(fork, 'c'), { kind: 'session', sessionId: 'c' }, 'a fork seed is no subagent edge')
  })

  test('a shapeless parent never becomes an address', () => {
    const cases = [
      { parentSessionId: '' },
      { parentSessionId: 7 },
      { parentSessionId: 'c' },
    ]
    for (const shape of cases) {
      const ctx = ctxWith({ sessions: { subagentAddress: () => ({ ...shape, childSessionId: 'c' }) } })
      assert.deepEqual(sessionAddressOf(ctx, 'c'), { kind: 'session', sessionId: 'c' })
    }
    const rows = [
      { origin: 'subagent', parentId: '' },
      { origin: 'subagent', parentId: 7 },
      { origin: 'subagent', parentId: 'c' },
    ]
    for (const row of rows) {
      const ctx = ctxWith({ sessions: { list: { getSnapshot: () => ({ byId: { c: row } }) } } })
      assert.deepEqual(sessionAddressOf(ctx, 'c'), { kind: 'session', sessionId: 'c' })
    }
    const throwAll = (): never => { throw new Error('boom') }
    assert.deepEqual(sessionAddressOf({ get: throwAll } as unknown as ClientCtx, 'c'), { kind: 'session', sessionId: 'c' })
    assert.deepEqual(
      sessionAddressOf(ctxWith({ sessions: { subagentAddress: throwAll } }), 'c'),
      { kind: 'session', sessionId: 'c' },
    )
  })
})

describe('activityOf', () => {
  const dayOf = (out: unknown, key = '2026-09-16'): Record<string, unknown> =>
    (out as { days: Record<string, Record<string, unknown>> }).days[key]

  test('absent or non-record values stay null; a well-formed payload passes through untouched (reference-stable)', () => {
    assert.equal(activityOf(null), null)
    assert.equal(activityOf(undefined), null)
    assert.equal(activityOf(7), null)
    assert.equal(activityOf('x'), null)
    assert.equal(activityOf({}), null, 'a record without a days map')
    assert.equal(activityOf({ days: 7 }), null)
    assert.equal(activityOf({ days: [] }), null, 'an array is not a ledger')
    const wire = { days: { '2026-09-16': { tokens: 15, requests: 1 }, '2026-09-15': { tokens: 0, requests: 3 } } }
    assert.ok(activityOf(wire) === (wire as never))
  })

  test('malformed entries drop individually; the readable days survive', () => {
    const out = activityOf({
      days: {
        '2026-09-16': { tokens: 15, requests: 1 },
        '09-16': { tokens: 1, requests: 1 },
        '2026-09-17': null,
        '2026-09-18': [1, 2],
        '2026-09-19': { tokens: 'x', requests: 1 },
        '2026-09-20': { tokens: Number.NaN, requests: 1 },
        '2026-09-21': { tokens: -3, requests: 1 },
        '2026-09-22': { tokens: 1, requests: 'x' },
        '2026-09-23': { tokens: 1, requests: Number.POSITIVE_INFINITY },
        '2026-09-24': { tokens: 1, requests: -1 },
      },
    })
    assert.deepEqual(out, { days: { '2026-09-16': { tokens: 15, requests: 1 } } })
  })

  test('a well-formed day fee rides the pass-through, sparse leaves included', () => {
    const cost = { deepseek: { 'deepseek-v4': { peak: { uncached: 10, cacheRead: 5, cacheWrite: 0, output: 2 } } } }
    const wire = { days: { '2026-09-16': { tokens: 15, requests: 1, cost } } }
    assert.ok(activityOf(wire) === (wire as never))
    const dirty = { days: { '2026-09-16': { tokens: 15, requests: 1, cost }, '09-16': { tokens: 1, requests: 1 } } }
    assert.deepEqual(activityOf(dirty), { days: { '2026-09-16': { tokens: 15, requests: 1, cost } } })
    const sparse = { deepseek: { 'deepseek-v4': { peak: { uncached: 1 } } } }
    const sparseWire = { days: { '2026-09-16': { tokens: 15, requests: 1, cost: sparse } } }
    assert.ok(activityOf(sparseWire) === (sparseWire as never), 'missing fields are not malformed')
  })

  test('a malformed day fee drops whole or zero-fills its own day; sibling days ride untouched', () => {
    assert.deepEqual(activityOf({
      days: {
        '2026-09-16': { tokens: 15, requests: 1, cost: 'x' },
        '2026-09-15': { tokens: 3, requests: 1, cost: { deepseek: 7 } },
        '2026-09-14': { tokens: 2, requests: 1, cost: {} },
      },
    }), {
      days: {
        '2026-09-16': { tokens: 15, requests: 1 },
        '2026-09-15': { tokens: 3, requests: 1 },
        '2026-09-14': { tokens: 2, requests: 1 },
      },
    }, 'a malformed or empty fee drops whole; the day survives')
    const garbage = { deepseek: { 'deepseek-v4': { peak: { uncached: 'x', cacheRead: 5, cacheWrite: 0, output: 2 } } } }
    const mixed = activityOf({
      days: { '2026-09-16': { tokens: 15, requests: 1, cost: garbage }, '2026-09-15': { tokens: 3, requests: 1 } },
    })
    assert.deepEqual(mixed, {
      days: {
        '2026-09-16': { tokens: 15, requests: 1, cost: { deepseek: { 'deepseek-v4': { peak: { uncached: 0, cacheRead: 5, cacheWrite: 0, output: 2 } } } } },
        '2026-09-15': { tokens: 3, requests: 1 },
      },
    }, 'the malformed leaf zero-fills; the sibling day rides untouched')
  })

  test('the clean proof reads own keys only; an inherited key neither proves nor drops a record', () => {
    const day = Object.assign(Object.create({ injected: { tokens: 1, requests: 1 } }), { tokens: 15, requests: 1 }) as { tokens: number; requests: number }
    const wire = { days: Object.assign(Object.create({ '1999-01-01': { tokens: 1, requests: 1 } }), { '2026-09-16': day }) as Record<string, unknown> }
    assert.ok(activityOf(wire) === (wire as never))
  })

  test('a malformed fee repairs deterministically: a bad level drops, a bad leaf zero-fills', () => {
    const inheritedCost = Object.assign(Object.create({ 'injected-model': { peak: { uncached: 1, cacheRead: 1, cacheWrite: 1, output: 1 } } }), {}) as unknown
    const cases: [unknown, unknown][] = [
      [inheritedCost, undefined],
      [{ deepseek: [1] }, undefined],
      [{ deepseek: { 'deepseek-v4': [1] } }, { deepseek: {} }],
      [{ deepseek: { 'deepseek-v4': 7 } }, { deepseek: {} }],
      [{ deepseek: { 'deepseek-v4': { peak: { uncached: 1, cacheRead: 1, cacheWrite: 1, output: 'x' } } } },
        { deepseek: { 'deepseek-v4': { peak: { uncached: 1, cacheRead: 1, cacheWrite: 1, output: 0 } } } }],
    ]
    for (const [cost, expected] of cases) {
      const out = activityOf({ days: { '2026-09-16': { tokens: 1, requests: 1, cost } } })
      assert.deepEqual(dayOf(out).cost ?? undefined, expected, `cost fixture ${JSON.stringify(cost)}`)
      assert.deepEqual(dayOf(out).tokens, 1)
    }
  })

  test('a well-formed skill table rides the pass-through; malformed tallies and inherited-only tables fail the proof', () => {
    const inheritedSkills = Object.assign(Object.create({ ghost: { n: 1, last: 1 } }), { tdd: { n: 2, last: 3 } }) as unknown
    const skillsOf = (out: unknown): unknown => dayOf(out).skills
    assert.deepEqual(skillsOf(activityOf({ days: { '2026-09-16': { tokens: 15, requests: 1, skills: inheritedSkills } } })), { tdd: { n: 2, last: 3 } })
    assert.deepEqual(skillsOf(activityOf({ days: { '2026-09-16': { tokens: 15, requests: 1, skills: { tdd: 7 } } } })), undefined)
    assert.deepEqual(skillsOf(activityOf({ days: { '2026-09-16': { tokens: 15, requests: 1, skills: [1] } } })), undefined)
    assert.deepEqual(skillsOf(activityOf({ days: { '2026-09-16': { tokens: 15, requests: 1, skills: { tdd: { n: -1, last: 3 } } } } })), undefined)
    const inheritedOnly = Object.create({ ghost: { n: 1, last: 1 } }) as Record<string, unknown>
    assert.deepEqual(skillsOf(activityOf({ days: { '2026-09-16': { tokens: 15, requests: 1, skills: inheritedOnly } } })), undefined)
    const skills = { tdd: { n: 2, last: 1_758_000_000_000 } }
    const wire = { days: { '2026-09-16': { tokens: 15, requests: 1, skills } } }
    assert.ok(activityOf(wire) === (wire as never))
    const out = activityOf({
      days: {
        '2026-09-16': {
          tokens: 15,
          requests: 1,
          skills: {
            tdd: { n: 1, last: 5 },
            'bad-count': { n: 'x', last: 5 },
            'bad-last': { n: 1, last: Number.NaN },
            'neg-count': { n: -1, last: 5 },
            'not-record': null,
          },
        },
        '2026-09-17': { tokens: 1, requests: 1, skills: 'x' },
        '2026-09-18': { tokens: 1, requests: 1, skills: [] },
        '2026-09-19': { tokens: 1, requests: 1, skills: {} },
      },
    })
    assert.deepEqual(out, {
      days: {
        '2026-09-16': { tokens: 15, requests: 1, skills: { tdd: { n: 1, last: 5 } } },
        '2026-09-17': { tokens: 1, requests: 1 },
        '2026-09-18': { tokens: 1, requests: 1 },
        '2026-09-19': { tokens: 1, requests: 1 },
      },
    }, 'non-record and empty-after-scrubbing tables drop whole; the days survive')
  })

  test('the tool and command tables repair like the skill table', () => {
    const clean = {
      days: { '2026-09-16': { tokens: 1, requests: 1, tools: { read: { n: 2, last: 5 } }, cmds: { git: { n: 1, last: 6 } } } },
    }
    assert.ok(activityOf(clean) === (clean as never), 'clean tables ride the pass-through')
    const dirty = activityOf({
      days: {
        '2026-09-16': {
          tokens: 1,
          requests: 1,
          tools: { read: { n: 1 }, 'bad-name': { n: -1, last: 2 } },
          cmds: { git: { n: 2, last: 3 } },
        },
        '2026-09-17': { tokens: 1, requests: 1, tools: { read: { n: 2, last: 4 } }, cmds: [1] },
      },
    })
    assert.deepEqual(dayOf(dirty).tools, undefined, 'no readable tool tally leaves no table')
    assert.deepEqual(dayOf(dirty).cmds, { git: { n: 2, last: 3 } })
    assert.deepEqual(dayOf(dirty, '2026-09-17'), { tokens: 1, requests: 1, tools: { read: { n: 2, last: 4 } } }, 'a malformed command table drops alone')
  })

  test('the daily tallies ride the pass-through and the sanitized copy; malformed figures drop alone', () => {
    const tallies = { turns: 2, toolCalls: 3, toolsMs: 4.5, wallMs: 5 }
    const wire = { days: { '2026-09-16': { tokens: 15, requests: 1, ...tallies } } }
    assert.ok(activityOf(wire) === wire, 'a clean payload keeps its reference')
    const dirty = { days: { '2026-09-16': { tokens: 15, requests: 1, ...tallies }, bad: { tokens: 1, requests: 1 } } }
    assert.deepEqual(activityOf(dirty), { days: { '2026-09-16': { tokens: 15, requests: 1, ...tallies } } })
    const out = activityOf({
      days: { '2026-09-16': { tokens: 15, requests: 1, turns: 'x', toolCalls: -1, toolsMs: Number.NaN, wallMs: Number.POSITIVE_INFINITY } },
    })
    assert.deepEqual(out, { days: { '2026-09-16': { tokens: 15, requests: 1 } } }, 'each malformed tally drops, the day survives')
  })
})

describe('entrySeated — the slot-ledger second-mount guard', () => {
  const ctxWith = (entries: unknown): ClientCtx => ({ slots: { entries: () => entries } } as unknown as ClientCtx)

  test('true when the ledger seats the id; false when the slot seats other ids only, or nothing', () => {
    const ctx = ctxWith([
      { component: () => null, options: { id: 'context-jump', order: 20 } },
    ])
    assert.equal(entrySeated(ctx, 'conversation.chat.assistant-actions', 'context-jump'), true)
    const other = ctxWith([{ component: () => null, options: { id: 'feedback' } }])
    assert.equal(entrySeated(other, 'conversation.chat.assistant-actions', 'context-jump'), false)
    const empty = ctxWith([])
    assert.equal(entrySeated(empty, 'conversation.chat.assistant-actions', 'context-jump'), false)
  })

  test('fail-open and shape-shifted ledgers read as unseated, and one bad entry never hides a real marker', () => {
    assert.equal(entrySeated({ slots: {} } as unknown as ClientCtx, 's', 'x'), false, 'no entries member')
    const primitive = { slots: { entries: 7 } } as unknown as ClientCtx
    assert.equal(entrySeated(primitive, 's', 'x'), false, 'entries is not callable')
    assert.equal(entrySeated(ctxWith('nope'), 's', 'x'), false, 'ledger is not an array')
    const hostile = { slots: { entries: () => { throw new Error('boom') } } } as unknown as ClientCtx
    assert.equal(entrySeated(hostile, 's', 'x'), false, 'the read throws')
    const mixed = ctxWith([
      null,
      'row',
      { component: () => null, options: 'not-a-record' },
      { component: () => null, options: { id: 'context-jump' } },
    ])
    assert.equal(entrySeated(mixed, 's', 'context-jump'), true)
    assert.equal(entrySeated(ctxWith([{ component: () => null, options: 7 }]), 's', 'context-jump'), false)
  })

  test('the ledger read is keyed by slot: the face is asked for the named slot only', () => {
    const asked: string[] = []
    const ctx = {
      slots: { entries: (name: string) => { asked.push(name); return [] } },
    } as unknown as ClientCtx
    assert.equal(entrySeated(ctx, 'conversation.chat.assistant-actions', 'context-jump'), false)
    assert.deepEqual(asked, ['conversation.chat.assistant-actions'])
  })
})

describe('seedConversationViewVia — the pre-jump view preference', () => {
  test('seeds a fresh key and merges into an existing state, draft riding along', () => {
    globalThis.localStorage.clear()
    seedConversationViewVia('session-1', CONTEXT_VIEW_ID)
    assert.equal(globalThis.localStorage.getItem('dsh.conversation.session-1'), JSON.stringify({ view: 'context' }))
    globalThis.localStorage.setItem('dsh.conversation.session-2', JSON.stringify({ draft: { text: 'hi', references: [] }, view: 'chat', viewRequest: null }))
    seedConversationViewVia('session-2', CONTEXT_VIEW_ID)
    assert.deepEqual(JSON.parse(globalThis.localStorage.getItem('dsh.conversation.session-2')!), {
      draft: { text: 'hi', references: [] }, view: 'context', viewRequest: null,
    })
    globalThis.localStorage.clear()
  })

  test('a malformed stored state is replaced whole; storage failures degrade silently', () => {
    globalThis.localStorage.clear()
    globalThis.localStorage.setItem('dsh.conversation.session-3', 'not-json')
    seedConversationViewVia('session-3', CONTEXT_VIEW_ID)
    assert.equal(globalThis.localStorage.getItem('dsh.conversation.session-3'), JSON.stringify({ view: 'context' }))
    globalThis.localStorage.setItem('dsh.conversation.session-4', '[1]')
    seedConversationViewVia('session-4', CONTEXT_VIEW_ID)
    assert.equal(globalThis.localStorage.getItem('dsh.conversation.session-4'), JSON.stringify({ view: 'context' }))
    const denied = (): never => { throw new Error('denied') }
    const getItem = Object.getOwnPropertyDescriptor(Storage.prototype, 'getItem')
    const setItem = Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')
    Object.defineProperty(Storage.prototype, 'getItem', { value: denied, configurable: true })
    Object.defineProperty(Storage.prototype, 'setItem', { value: denied, configurable: true })
    seedConversationViewVia('session-5', CONTEXT_VIEW_ID)
    if (getItem !== undefined) Object.defineProperty(Storage.prototype, 'getItem', getItem)
    if (setItem !== undefined) Object.defineProperty(Storage.prototype, 'setItem', setItem)
    assert.equal(globalThis.localStorage.getItem('dsh.conversation.session-5'), null)
    globalThis.localStorage.clear()
  })
})

describe('costFullyQuantified', () => {
  test('a merged-shape record aliases; every deviation sends the rebuild', () => {
    const bucket = { uncached: 1, cacheRead: 2, cacheWrite: 3, output: 4 }
    assert.equal(costFullyQuantified({ deepseek: { 'deepseek-v4': { peak: bucket, off: { ...bucket } } } }), true)
    assert.equal(costFullyQuantified(undefined), false, 'undefined is not a merged record')
    assert.equal(costFullyQuantified(null), false)
    assert.equal(costFullyQuantified(7), false)
    assert.equal(costFullyQuantified([1]), false)
    assert.equal(costFullyQuantified({}), false, 'no bucket ever merged')
    assert.equal(costFullyQuantified({ deepseek: 7 }), false, 'a non-record model level')
    assert.equal(costFullyQuantified({ deepseek: [1] }), false)
    assert.equal(costFullyQuantified({ deepseek: { m: 7 } }), false, 'a non-record periods level')
    assert.equal(costFullyQuantified({ deepseek: { m: [1] } }), false)
    assert.equal(costFullyQuantified({ deepseek: { m: { peak: { uncached: 'x', cacheRead: 1, cacheWrite: 1, output: 1 } } } }), false, 'a non-numeric bucket field')
    assert.equal(costFullyQuantified({ deepseek: { m: { peak: [1] } } }), false)
    assert.equal(costFullyQuantified({ deepseek: { m: { peak: { uncached: 1, cacheRead: 2 } } } }), false, 'a sparse bucket')
  })

  test('a garbage day repairs its scalar fields and keeps readable counters; a bad tally `last` fails the proof on its own', () => {
    const out = activityOf({
      days: {
        '2026-09-16': {
          tokens: 5, requests: 1, turns: 'x', toolCalls: -1, toolsMs: Number.NaN, wallMs: 7,
          cost: { deepseek: { m: { peak: [1], off: { uncached: 2, cacheRead: 2, cacheWrite: 2, output: 2 } } } },
        },
        '2026-09-15': { tokens: 5, requests: 1, skills: { tdd: { n: 0, last: 5 } } },
      },
    })
    assert.deepEqual(out, {
      days: {
        '2026-09-16': {
          tokens: 5, requests: 1, wallMs: 7,
          cost: { deepseek: { m: { off: { uncached: 2, cacheRead: 2, cacheWrite: 2, output: 2 } } } },
        },
        '2026-09-15': { tokens: 5, requests: 1, skills: { tdd: { n: 0, last: 5 } } },
      },
    })
    const counters = activityOf({
      days: {
        '2026-09-16': {
          tokens: 9, requests: 2, turns: 3, toolCalls: 4, toolsMs: 500, wallMs: 900,
          cost: { deepseek: 7 },
          skills: { tdd: { n: 1, last: 'x' } },
        },
      },
    })
    assert.deepEqual(counters, {
      days: { '2026-09-16': { tokens: 9, requests: 2, turns: 3, toolCalls: 4, toolsMs: 500, wallMs: 900 } },
    }, 'the malformed fee drops, the bad-last tally drops the table, the counters stay')
    const nanLast = activityOf({ days: { '2026-09-16': { tokens: 1, requests: 1, skills: { tdd: { n: 1, last: Number.NaN } } } } })
    assert.deepEqual(nanLast, { days: { '2026-09-16': { tokens: 1, requests: 1 } } })
  })

  test('an own __proto__ key at either level never aliases (the merge it stands in for drops it)', () => {
    const protoProvider = JSON.parse('{"__proto__":{"m":{"peak":{"uncached":1,"cacheRead":2,"cacheWrite":3,"output":4}}}}') as Record<string, unknown>
    assert.ok(Object.keys(protoProvider).includes('__proto__'), 'the fixture really holds an own __proto__ key')
    assert.equal(costFullyQuantified(protoProvider), false)
    const protoModel = JSON.parse('{"deepseek":{"__proto__":{"peak":{"uncached":1,"cacheRead":2,"cacheWrite":3,"output":4}}}}') as Record<string, unknown>
    assert.equal(costFullyQuantified(protoModel), false)
  })
})
