// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {activityOf} from '../../src/client/fileActivity'
import {makeContentFetcher, pageNodesOf, watchHistoryFaces} from '../../src/client/historyPage'
import {assistantSubTallyOf, innerTalliesOf, subCallsIndexOf, attachPageSubCalls, isProgramToolName, normalizeSubCalls, subCallsWithinCacheSize, type PagePtcEvent} from '../../src/client/ptcSubCalls'
import type {ConversationNodeLike} from '../../src/client/seats'
import {asClientCtx, TestClientCtx} from './helpers/harness'

function ev(type: string, seq: number, data: unknown, time?: unknown): unknown {
  return {type, seq, time, data}
}

describe('ptcSubCalls page fold', () => {
  test('maps inner dispatches in submission order with meta, errors, nested parents and legacy event names', () => {
    const page = [
      ev('tool/call', 10, {callId: 'r1', name: 'run_code', arguments: '{"code":"x"}'}),
      ev('tool/ptc-dispatch-start', 12, {rootCallId: 'r1', parentCallId: 'r1', subCallId: 's1', name: 'pwsh', arguments: {command: 'ls'}}, 100),
      ev('tool/ptc-dispatch-start', 13, {rootCallId: 'r1', parentCallId: 'r1', subCallId: 's2', name: 'read', arguments: {file_path: '/a.ts'}}, 110),
      ev(
        'tool/ptc-dispatch',
        14,
        {
          rootCallId: 'r1',
          parentCallId: 'r1',
          subCallId: 's2',
          name: 'read',
          arguments: {file_path: '/a.ts'},
          isError: true,
          content: [{type: 'text', text: 'miss'}],
          meta: {cwd: '/w'},
          error: {name: 'FsError', code: 'ENOENT', reason: 'no such file'},
        },
        130,
      ),
      ev('tool/ptc-dispatch', 15, {rootCallId: 'r1', parentCallId: 'r1', subCallId: 's1', name: 'pwsh', arguments: {command: 'ls'}, isError: false, content: [{type: 'text', text: 'ok'}]}, 120),
      ev('plugin:tool/code-dispatch-start', 16, {rootCallId: 'r1', parentCallId: 'r1', subCallId: 's3', name: 'cua_run_code', arguments: {code: 'inner'}}, 140),
      ev('plugin:tool/code-dispatch-start', 17, {rootCallId: 'r1', parentCallId: 's3', subCallId: 's4', name: 'cua', arguments: {}}, 141),
      ev('plugin:tool/code-dispatch', 18, {rootCallId: 'r1', parentCallId: 's3', subCallId: 's4', name: 'cua', arguments: {}, isError: false, content: []}, 142),
      ev('plugin:tool/code-dispatch', 19, {rootCallId: 'r1', parentCallId: 'r1', subCallId: 's3', name: 'cua_run_code', arguments: {code: 'inner'}, isError: false, content: []}, 143),
      ev('tool/result', 20, {message: {toolCallId: 'r1', content: [{type: 'text', text: 'out'}]}, meta: {outer: true}}),
      ev('tool/result', 21, {message: {toolCallId: 'plain', content: 'not-array'}}),
    ]
    const nodes = pageNodesOf(page)
    const outer = nodes.get(20)!
    assert.deepEqual(outer.meta, {outer: true})
    assert.equal('subCallsTruncated' in outer, false)
    const subs = outer.subCalls as ConversationNodeLike[]
    assert.deepEqual(
      subs.map(s => s.call?.name),
      ['pwsh', 'read', 'cua_run_code'],
      'start seq order, not settle seq order',
    )
    assert.equal(subs[0].seq, 15)
    assert.equal(subs[0].time, 120)
    assert.equal(subs[0].callTime, 100)
    assert.equal(subs[0].isError, false)
    assert.equal('meta' in subs[0], false, 'absent meta is omitted')
    assert.deepEqual(subs[0].call, {name: 'pwsh', argsRaw: '{"command":"ls"}'})
    assert.equal(subs[1].isError, true)
    assert.deepEqual(subs[1].meta, {cwd: '/w'})
    assert.deepEqual(subs[1].error, {name: 'FsError', code: 'ENOENT', reason: 'no such file'})
    assert.deepEqual(subs[2].subCalls?.[0], {kind: 'tool-result', seq: 18, time: 142, callId: 's4', call: {name: 'cua', argsRaw: '{}'}, callTime: 141, content: [], isError: false})
    assert.equal('subCalls' in subs[0], false, 'leaf inner call omits subCalls')
    assert.equal('meta' in nodes.get(21)!, false)
  })

  test('handles malformed, duplicate, self-parented, orphan, interrupted and hostile rows deterministically', () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const page: unknown[] = [
      ev('tool/ptc-dispatch-start', 5, null),
      ev('tool/ptc-dispatch-start', 6, {rootCallId: 'r', subCallId: 'r', name: 'self'}),
      ev('tool/ptc-dispatch-start', 7, {rootCallId: 'r', subCallId: '__proto__', name: 'proto'}),
      ev('tool/call', 8, {callId: 'r', name: 'run_code'}),
      ev('tool/ptc-dispatch-start', 10, {rootCallId: 'r', parentCallId: 'r', subCallId: 'c1', name: 'later', arguments: circular}, NaN),
      ev('tool/ptc-dispatch-start', 9, {rootCallId: 'r', parentCallId: 'r', subCallId: 'c1', name: 'first'}, 95),
      ev('tool/ptc-dispatch', 12, {rootCallId: 'r', parentCallId: 'r', subCallId: 'c1', isError: false, content: 'not-arr'}, 'bad-time'),
      ev('tool/ptc-dispatch-start', 13, {rootCallId: 'r', parentCallId: 'r', subCallId: 'c2', name: 'c2'}, 96),
      ev('tool/ptc-dispatch', 14, {rootCallId: 'r', parentCallId: 'r', subCallId: 'c2', isError: true, arguments: '{"raw":1}', meta: {m: 1}, error: {code: 'E2'}}, 97),
      ev('tool/ptc-dispatch-start', 15, {rootCallId: 'r', parentCallId: 'r', subCallId: 'c3', name: 'c3', arguments: 0}, undefined),
      ev('tool/ptc-dispatch', 16, {rootCallId: 'r', parentCallId: 'r', subCallId: 'c3', isError: false, error: {reason: 'only reason'}}, undefined),
      ev('tool/ptc-dispatch-start', 17, {rootCallId: 'r', parentCallId: 'sElf', subCallId: 'sElf', name: 'selfParent'}),
      ev('tool/ptc-dispatch-start', 18, {rootCallId: 'r', parentCallId: 'ghost', subCallId: 'orphanParent', name: 'unknownParent'}),
      ev('tool/ptc-dispatch-start', 19, {rootCallId: 'r', parentCallId: 'r', subCallId: 'neverSettled', name: 'dangling'}, 88),
      ev('tool/ptc-dispatch', 20, {rootCallId: 'r', parentCallId: 'r', subCallId: 'settleOnly', name: '', arguments: undefined, isError: false, error: {x: 1}}),
      ev('tool/ptc-dispatch', 21, {rootCallId: 'r', parentCallId: 'r', subCallId: 'settleCirc', name: 'circ', arguments: circular, isError: true, error: {name: 'OnlyName'}}),
      ev('tool/ptc-dispatch-start', 22, {rootCallId: 'other', parentCallId: 'other', subCallId: 'o1', name: 'otherRoot'}, 50),
      ev('tool/ptc-dispatch-start', 23, {rootCallId: 'r', parentCallId: 'r', subCallId: 'danglingNoTime', name: 'd2'}, undefined),
      ev('tool/ptc-dispatch-start', 24, {rootCallId: 'r', parentCallId: 'r', subCallId: 'strArgs', name: 'strArgs', arguments: '{"s":1}'}, undefined),
      ev('tool/result', 30, {message: {toolCallId: 'r', content: []}}),
    ]
    const nodes = pageNodesOf(page)
    const subs = nodes.get(30)!.subCalls as ConversationNodeLike[]
    const byId = new Map(subs.map(s => [s.callId, s]))
    assert.ok(!byId.has('r') && !byId.has('__proto__') && !byId.has('o1'), 'unrelated or hostile ids excluded')
    assert.equal(subs.find(s => s.call?.name === 'selfParent')?.callId, 'sElf', 'self parent falls back to root')
    assert.equal(subs.find(s => s.call?.name === 'unknownParent')?.callId, 'orphanParent', 'unknown parent falls back to root')
    const c1 = byId.get('c1')!
    assert.equal(c1.call?.name, 'first', 'first start wins over duplicate')
    assert.equal(c1.call?.argsRaw, 'null', 'missing arguments normalize to null json')
    assert.equal(c1.time, 12, 'settled row falls back to settle seq for time')
    assert.equal(c1.callTime, 95)
    assert.deepEqual(c1.content, [])
    assert.deepEqual(byId.get('c2')!.meta, {m: 1})
    assert.deepEqual(byId.get('c2')!.error, {code: 'E2'})
    assert.equal(byId.get('c2')!.isError, true)
    assert.equal(byId.get('c3')!.callTime, null, 'missing start time yields null callTime')
    assert.equal(byId.get('c3')!.time, 16)
    assert.deepEqual(byId.get('c3')!.error, {reason: 'only reason'})
    const dangling = byId.get('neverSettled')!
    assert.equal(dangling.isError, true)
    assert.equal(dangling.error?.code, 'interrupted')
    assert.equal(dangling.time, undefined, 'unsettled row never fabricates an end time')
    assert.equal(dangling.callTime, 88)
    assert.deepEqual(dangling.error, {name: 'Interrupted', code: 'interrupted'})
    assert.deepEqual(dangling.content, [])
    assert.equal(byId.get('danglingNoTime')?.callTime, null)
    assert.equal(byId.get('strArgs')?.call?.argsRaw, '{"s":1}')
    assert.equal(byId.get('settleOnly')?.call?.name, '?')
    assert.equal(byId.get('settleOnly')?.call?.argsRaw, 'null')
    assert.equal('error' in byId.get('settleOnly')!, false, 'shapeless error omitted')
    assert.equal(byId.get('settleCirc')?.call?.argsRaw, '', 'circular args degrade to empty raw')
    assert.deepEqual(byId.get('settleCirc')?.error, {name: 'OnlyName'})
  })

  test('breaks deep chains and cycles safely without unbounded nesting', () => {
    const page: unknown[] = []
    for (let i = 0; i < 45; i++) {
      const id = `d${String(i)}`
      const parent = i === 0 ? 'deepRoot' : `d${String(i - 1)}`
      page.push(ev('tool/ptc-dispatch-start', 100 + i * 2, {rootCallId: 'deepRoot', parentCallId: parent, subCallId: id, name: `t${String(i)}`}, 100 + i))
      page.push(ev('tool/ptc-dispatch', 101 + i * 2, {rootCallId: 'deepRoot', parentCallId: parent, subCallId: id, name: `t${String(i)}`, arguments: {}, isError: false, content: []}, 200 + i))
    }
    const seenIds = new Set<string>()
    const collect = (list: readonly ConversationNodeLike[], depth: number): number => {
      let max = depth
      for (const item of list) {
        assert.ok(!seenIds.has(String(item.callId)), 'no duplicate subCallId emitted')
        seenIds.add(String(item.callId))
        const sub = item.subCalls as ConversationNodeLike[] | undefined
        if (Array.isArray(sub)) max = Math.max(max, collect(sub, depth + 1))
      }
      return max
    }
    const nodes = pageNodesOf([...page, ev('tool/result', 500, {message: {toolCallId: 'deepRoot', content: []}})])
    const outer = nodes.get(500)!
    const subs = outer.subCalls as ConversationNodeLike[]
    const maxDepth = collect(subs, 0)
    assert.ok(seenIds.size > 0 && seenIds.size <= 45)
    assert.ok(maxDepth <= 32, `tree depth bounded, got ${String(maxDepth)}`)
    assert.ok(maxDepth >= 20)
    assert.equal(outer.subCallsTruncated, true, 'depth-capped page tree sets truncation marker')
  })

  test('caps runaway per-root records at the configured ceiling and flags truncation', () => {
    const makeStarts = Array.from({length: 2005}, (_, i) =>
      ev('tool/ptc-dispatch-start', 1000 + i, {rootCallId: 'capStart', parentCallId: 'capStart', subCallId: `a${String(i)}`, name: 'read', arguments: {}}, i),
    )
    const makeSettles = Array.from({length: 2005}, (_, i) =>
      ev('tool/ptc-dispatch', 5000 + i, {rootCallId: 'capSettle', parentCallId: 'capSettle', subCallId: `b${String(i)}`, name: 'read', arguments: {}, isError: false, content: []}, i),
    )
    const nodes = pageNodesOf([
      ...makeStarts,
      ...makeSettles,
      ev('tool/result', 9000, {message: {toolCallId: 'capStart', content: []}}),
      ev('tool/result', 9001, {message: {toolCallId: 'capSettle', content: []}}),
    ])
    assert.equal((nodes.get(9000)!.subCalls as unknown[]).length, 2000)
    assert.equal(nodes.get(9000)!.subCallsTruncated, true)
    assert.equal((nodes.get(9001)!.subCalls as unknown[]).length, 2000)
    assert.equal(nodes.get(9001)!.subCallsTruncated, true)
  })

  test('attachPageSubCalls skips early returns, unmapped roots and non-result rows', () => {
    const node: ConversationNodeLike = {kind: 'tool-result', seq: 1, call: {name: 'run_code', argsRaw: '{}'}, content: [], isError: false}
    const nodes = new Map<number, ConversationNodeLike>([[1, node]])
    attachPageSubCalls([], nodes, new Map([[1, 'r']]))
    assert.equal(nodes.get(1), node)
    const evs: PagePtcEvent[] = [{type: 'tool/ptc-dispatch-start', seq: 0, data: {rootCallId: 'r', subCallId: 's', name: 'x'}}]
    attachPageSubCalls(evs, nodes, new Map())
    assert.equal(nodes.get(1), node)
    attachPageSubCalls(
      evs,
      nodes,
      new Map([
        [2, 'r'],
        [1, '__proto__'],
      ]),
    )
    assert.equal(nodes.get(1), node)
    attachPageSubCalls(
      [
        {type: 'tool/ptc-dispatch-start', seq: 0, data: {subCallId: 's1', name: 'x'}},
        {type: 'tool/ptc-dispatch-start', seq: 1, data: {rootCallId: 'other', subCallId: 's2', name: 'y'}},
        {type: 'tool/ptc-dispatch-start', seq: 2, data: {rootCallId: 'r', subCallId: 'r', name: 'self'}},
      ],
      nodes,
      new Map([[1, 'r']]),
    )
    assert.equal(nodes.get(1), node, 'root with only self-matching rows gets no subCalls')
  })
})

describe('normalizeSubCalls and helpers', () => {
  test('produces a normalized tree whose total matches mounted cards and marks live dangling starts interrupted', () => {
    const shared = {name: 'read', time: 10, subCalls: [{name: 'leaf'}]}
    const input: unknown[] = [
      null,
      42,
      {foo: 1},
      shared,
      shared,
      {name: 'noTime', subCalls: 'not-array'},
      {
        kind: 'tool-result',
        callId: 's1',
        call: {name: 'pwsh', argsRaw: '{"command":"x"}'},
        isError: true,
        content: [{type: 'text', text: 'bad'}],
        callTime: 10,
        time: 30,
        meta: {m: 1},
        error: {name: 'E', code: 'C1', reason: 'R1'},
      },
      {kind: 'tool-result', seq: 2, call: 42, name: 'fromTopName', argsRaw: 'raw', error: {code: 'interrupted'}, content: 'bad'},
      {kind: 'tool-result', error: {code: 'interrupted'}},
      {kind: 'tool-result', error: {name: 'Interrupted'}, call: {name: 'viaCall'}},
      {kind: 'tool-result', error: {x: 1}},
    ]
    const out = normalizeSubCalls(input)
    assert.equal(out.truncated, true, 'duplicate object reference marks truncation')
    const counted = (list: readonly {children: readonly unknown[]}[]): number => {
      let sum = 0
      for (const item of list) sum += 1 + counted(item.children as readonly {children: readonly unknown[]}[])
      return sum
    }
    assert.equal(out.total, counted(out.nodes), 'total equals number of nodes in normalized tree')
    assert.equal(out.total, 8, 'null, scalar, and nameless objects excluded')
    const live = out.nodes[0]
    assert.equal(live.name, 'read')
    assert.equal(live.interrupted, true)
    assert.equal(live.isError, true)
    assert.equal(live.startTime, 10)
    assert.equal(live.endTime, undefined)
    assert.equal(live.children.length, 1)
    assert.equal(out.nodes[1].startTime, undefined)
    assert.equal(out.nodes[2].name, 'pwsh')
    assert.equal(out.nodes[2].interrupted, false)
    assert.deepEqual(out.nodes[2].error, {name: 'E', code: 'C1', reason: 'R1'})
    assert.equal(out.nodes[3].name, 'fromTopName')
    assert.equal(out.nodes[3].argsRaw, 'raw')
    assert.equal(out.nodes[3].interrupted, true)
    assert.equal(out.nodes[4].name, '?')
    assert.equal(out.nodes[4].interrupted, true)
    assert.equal(out.nodes[5].name, 'viaCall')
    assert.equal(out.nodes[5].interrupted, true)
    assert.equal('error' in out.nodes[6], false)
    assert.deepEqual(normalizeSubCalls([], true), {nodes: [], total: 0, truncated: true})
  })

  test('bounds UI normalization by depth and total count so total always matches tree', () => {
    let deep: Record<string, unknown> = {name: 'leaf'}
    for (let i = 0; i < 15; i++) deep = {name: `w${String(i)}`, subCalls: [deep]}
    const deepOut = normalizeSubCalls([deep])
    assert.equal(deepOut.total, 9, 'depths 0..8 included only')
    assert.equal(deepOut.truncated, true)
    const many = Array.from({length: 2010}, (_, i) => ({name: `t${String(i)}`}))
    const capOut = normalizeSubCalls(many)
    assert.equal(capOut.total, 2000)
    assert.equal(capOut.truncated, true)
    assert.equal(capOut.nodes.length, 2000)
  })

  test('program name check and cache byte guard cover normal, oversized and circular inputs', () => {
    assert.equal(isProgramToolName('run_code'), true)
    assert.equal(isProgramToolName('cua_run_code'), true)
    assert.equal(isProgramToolName('read'), false)
    assert.equal(isProgramToolName(undefined), false)
    assert.equal(subCallsWithinCacheSize([{name: 'read'}]), true)
    assert.equal(subCallsWithinCacheSize([{text: 'x'.repeat(500_100)}]), false)
    const circ: unknown[] = []
    circ.push(circ)
    assert.equal(subCallsWithinCacheSize(circ), false)
  })

  test('activityOf skips client-synthetic interrupted blocks (both flags and shapes) while keeping real ABORTED settles', () => {
    const conv = {
      kind: 'tool-result',
      seq: 10,
      call: {name: 'run_code', argsRaw: '{}'},
      content: [],
      subCalls: [
        {
          kind: 'tool-result',
          seq: 11,
          isError: true,
          error: {name: 'Interrupted', code: 'interrupted'},
          call: {name: 'write', argsRaw: JSON.stringify({file_path: '/ws/ghost.txt', content: 'abc'})},
          content: [],
        },
        {kind: 'tool-result', seq: 12, isError: false, call: {name: 'write', argsRaw: JSON.stringify({file_path: '/ws/real.txt', content: 'abc'})}, content: [{type: 'text', text: 'ok'}]},
        {
          kind: 'tool-result',
          seq: 13,
          isError: true,
          error: {name: 'AbortError', code: 'ABORTED'},
          call: {name: 'write', argsRaw: JSON.stringify({file_path: '/ws/aborted.txt', content: 'abc'})},
          content: [],
        },
      ],
    } as unknown as ConversationNodeLike
    const res = activityOf([{seq: 10, cat: 'tool', tool: 'run_code', tokens: 10}], () => conv, null)
    const serialized = JSON.stringify(res)
    assert.ok(serialized.includes('real.txt'), 'real settled write still counted')
    assert.ok(!serialized.includes('ghost.txt'), 'never-settled synthetic write not counted as file op')
    assert.ok(serialized.includes('aborted.txt'), 'real settled ABORTED dispatch still counted like host fold')
  })
})

describe('makeContentFetcher PTC pre-caching', () => {
  function setupPageFetcher(allEvents: unknown[]) {
    const requests: {throughSeq?: number}[] = []
    const ctx = new TestClientCtx()
    const sessionFace = {
      events: (req: {throughSeq?: number}) => {
        requests.push(req)
        return Promise.resolve({ok: true, value: {records: allEvents.filter(raw => (raw as {seq: number}).seq <= (req.throughSeq ?? Infinity)).map(event => ({type: 'event', event}))}})
      },
    }
    ctx.setService('remote', {session: sessionFace})
    ctx.setService('remote.session', sessionFace)
    watchHistoryFaces(asClientCtx(ctx))
    const fetch = makeContentFetcher(() => ({kind: 'session', sessionId: 's-ptc'}))!
    return {
      requests,
      fetch,
      dispose: () => {
        ctx.dispose()
      },
    }
  }

  test('caches sibling PTC results from one window with isolated per-root subCalls and never refetches them', async () => {
    const allEvents = [
      ev('user/message', 1, {content: [{type: 'text', text: 'hi'}]}),
      ev('tool/call', 10, {callId: 'ra', name: 'run_code', arguments: '{"code":"a"}'}),
      ev('tool/ptc-dispatch-start', 11, {rootCallId: 'ra', parentCallId: 'ra', subCallId: 'ra:1', name: 'read', arguments: {file_path: '/a'}}, 11),
      ev('tool/ptc-dispatch', 12, {rootCallId: 'ra', parentCallId: 'ra', subCallId: 'ra:1', name: 'read', arguments: {file_path: '/a'}, isError: false, content: [{type: 'text', text: 'A'}]}, 12),
      ev('tool/result', 20, {message: {toolCallId: 'ra', role: 'tool', content: [{type: 'text', text: 'modelA'}]}}),
      ev('tool/result', 35, {message: {content: []}}),
      ev('tool/call', 30, {callId: 'rb', name: 'run_code', arguments: '{"code":"b"}'}),
      ev('tool/ptc-dispatch-start', 31, {rootCallId: 'rb', parentCallId: 'rb', subCallId: 'rb:1', name: 'pwsh', arguments: {command: 'pwd'}}, 31),
      ev('tool/ptc-dispatch', 32, {rootCallId: 'rb', parentCallId: 'rb', subCallId: 'rb:1', name: 'pwsh', arguments: {command: 'pwd'}, isError: false, content: [{type: 'text', text: 'B'}]}, 32),
      ev('tool/result', 40, {message: {toolCallId: 'rb', role: 'tool', content: [{type: 'text', text: 'modelB'}]}}),
    ]
    const env = setupPageFetcher(allEvents)
    try {
      const b = await env.fetch(40)
      assert.equal((b?.subCalls as ConversationNodeLike[]).length, 1)
      assert.equal((b?.subCalls as ConversationNodeLike[])[0].call?.name, 'pwsh')
      const a = await env.fetch(20)
      assert.equal(env.requests.length, 1, 'sibling PTC result pre-cached from the same page window')
      assert.equal((a?.subCalls as ConversationNodeLike[]).length, 1)
      assert.equal((a?.subCalls as ConversationNodeLike[])[0].call?.name, 'read')
      assert.equal(a, await env.fetch(20))
      const plain = await env.fetch(35)
      assert.equal(plain?.subCalls, undefined)
      assert.equal(env.requests.length, 2, 'non-PTC tool results are not pre-cached, so they do not churn the cache')
    } finally {
      env.dispose()
    }
    assert.equal(
      makeContentFetcher(() => ({kind: 'session', sessionId: 's-ptc'})),
      undefined,
    )
  })

  test('pre-cache respects per-page sibling count cap and per-entry size budget', async () => {
    const manyEvents: unknown[] = []
    for (let i = 1; i <= 20; i++) {
      const seq = i * 10
      manyEvents.push(ev('tool/ptc-dispatch-start', seq - 2, {rootCallId: `r${String(i)}`, parentCallId: `r${String(i)}`, subCallId: `r${String(i)}:1`, name: 'read', arguments: {}}, seq - 2))
      manyEvents.push(
        ev(
          'tool/ptc-dispatch',
          seq - 1,
          {rootCallId: `r${String(i)}`, parentCallId: `r${String(i)}`, subCallId: `r${String(i)}:1`, name: 'read', arguments: {}, isError: false, content: [{type: 'text', text: `body${String(i)}`}]},
          seq - 1,
        ),
      )
      manyEvents.push(ev('tool/result', seq, {message: {toolCallId: `r${String(i)}`, content: []}}))
    }
    const many = setupPageFetcher(manyEvents)
    try {
      await many.fetch(200)
      assert.equal(many.requests.length, 1)
      await many.fetch(10)
      assert.equal(many.requests.length, 1, 'first pre-cached sibling hit from cache')
      await many.fetch(190)
      assert.equal(many.requests.length, 2, 'sibling past 16-item pre-cache cap is fetched on demand')
    } finally {
      many.dispose()
    }

    const hugeEvents = [
      ev('tool/ptc-dispatch', 11, {rootCallId: 'big', parentCallId: 'big', subCallId: 'big:1', name: 'read', arguments: {}, isError: false, content: [{type: 'text', text: 'x'.repeat(500_100)}]}),
      ev('tool/result', 20, {message: {toolCallId: 'big', content: []}}),
      ev('tool/ptc-dispatch', 31, {rootCallId: 'small', parentCallId: 'small', subCallId: 'small:1', name: 'read', arguments: {}, isError: false, content: [{type: 'text', text: 'small'}]}),
      ev('tool/result', 40, {message: {toolCallId: 'small', content: []}}),
    ]
    const sized = setupPageFetcher(hugeEvents)
    try {
      await sized.fetch(40)
      assert.equal(sized.requests.length, 1)
      await sized.fetch(20)
      assert.equal(sized.requests.length, 2, 'oversized inner payload skipped during pre-cache and fetched fresh on demand')
    } finally {
      sized.dispose()
    }
  })
})

describe('subCallsIndexOf', () => {
  test('indexes tool-result nodes by non-empty callId when subCalls array is present', () => {
    const a: ConversationNodeLike = {kind: 'tool-result', seq: 1, callId: 'call-a', subCalls: [{seq: 2}], subCallsTruncated: true}
    const b: ConversationNodeLike = {kind: 'tool-result', seq: 3, callId: 'call-b', subCalls: []}
    const map = subCallsIndexOf(
      new Map([
        [1, a],
        [3, b],
      ]).values(),
    )
    assert.deepEqual(map.get('call-a'), {subCalls: [{seq: 2}], truncated: true})
    assert.deepEqual(map.get('call-b'), {subCalls: [], truncated: false})
    assert.equal(map.size, 2)
  })

  test('skips non-tool-result kinds, missing/empty/non-string callIds and absent subCalls arrays', () => {
    const nodes = [
      {kind: 'assistant', seq: 1, callId: 'call-assist', subCalls: [1]},
      {kind: 'tool-result', seq: 2, subCalls: [1]},
      {kind: 'tool-result', seq: 3, callId: '', subCalls: [1]},
      {kind: 'tool-result', seq: 4, callId: 42 as unknown as string, subCalls: [1]},
      {kind: 'tool-result', seq: 5, callId: 'call-no-arr', subCalls: undefined},
      {kind: 'tool-result', seq: 6, callId: 'call-non-arr', subCalls: {} as unknown as readonly unknown[]},
    ]
    const map = subCallsIndexOf(nodes)
    assert.equal(map.size, 2)
    assert.deepEqual(map.get('call-no-arr'), {subCalls: [], truncated: false})
    assert.deepEqual(map.get('call-non-arr'), {subCalls: [], truncated: false})
  })
})

describe('assistantSubTallyOf', () => {
  const runTally = (conv: ConversationNodeLike | undefined, map: Map<string, {subCalls: readonly unknown[]; truncated: boolean}>) => assistantSubTallyOf(conv, innerTalliesOf(map))
  let subSeq = 100
  const innerCall = (name: string, isError = false, children: unknown[] = []): Record<string, unknown> => {
    subSeq += 1
    return {
      seq: subSeq,
      kind: 'tool-result',
      callId: `sub-${String(subSeq)}`,
      call: {name, argsRaw: '{}'},
      content: [],
      ...(isError ? {isError: true, error: {code: 'E_FAIL'}} : {}),
      ...(children.length > 0 ? {subCalls: children} : {}),
    }
  }

  test('returns null for missing conversation, non-array blocks or unmatched program blocks', () => {
    assert.equal(runTally(undefined, new Map()), null)
    assert.equal(runTally({kind: 'assistant', seq: 1, blocks: null as unknown as unknown[]}, new Map()), null)
    const blocks: unknown[] = [
      null,
      'text',
      {kind: 'text', text: 'hello'},
      {kind: 'tool-call', name: 'read', callId: 'c-read'},
      {kind: 'tool-call', name: 42, callId: 'c-num'},
      {kind: 'tool-call', name: 'run_code'},
      {kind: 'tool-call', name: 'run_code', callId: ''},
      {kind: 'tool-call', name: 'run_code', callId: 99},
      {kind: 'tool-call', name: 'run_code', callId: 'c-missing'},
      {kind: 7, type: 'tool-call', name: 'run_code', callId: 'c-kind-num'},
    ]
    assert.equal(runTally({kind: 'assistant', seq: 1, blocks}, new Map([['c-read', {subCalls: [innerCall('read')], truncated: false}]])), null)
    assert.equal(runTally({kind: 'assistant', seq: 1, blocks: [{type: 'tool-call', name: 'run_code', callId: 'c-zero'}]}, new Map([['c-zero', {subCalls: [], truncated: false}]])), null)
    assert.equal(runTally({kind: 'assistant', seq: 1, blocks: [{type: 9, name: 'run_code', callId: 'c-tnum'}]}, new Map([['c-tnum', {subCalls: [innerCall('read')], truncated: false}]])), null)
  })

  test('tallies nested inner calls across multiple program blocks with error count, truncation and 12-item cap', () => {
    const longName = 'x'.repeat(130)
    const longKey = 'x'.repeat(120)
    const manyNames = Array.from({length: 15}, (_, i) => innerCall(`tool_${String(i).padStart(2, '0')}`))
    const subA = [innerCall('read'), innerCall('read', true, [innerCall('grep')]), innerCall(longName), ...manyNames]
    const subB = [innerCall('read'), innerCall('edit')]
    const conv: ConversationNodeLike = {
      kind: 'assistant',
      seq: 10,
      blocks: [
        {kind: 'tool-call', name: 'cua_run_code', callId: 'prog-a'},
        {type: 'tool-call', name: 'run_code', callId: 'prog-b'},
      ],
    }
    const inner = new Map([
      ['prog-a', {subCalls: subA, truncated: false}],
      ['prog-b', {subCalls: subB, truncated: true}],
    ])
    const tally = runTally(conv, inner)
    assert.ok(tally !== null)
    assert.equal(tally.tool, 'run_code')
    assert.equal(tally.subTotal, 21)
    assert.equal(tally.subErr, 1)
    assert.equal(tally.subTools.length, 12)
    assert.deepEqual(tally.subTools.slice(0, 4), [
      {name: 'read', count: 3},
      {name: 'edit', count: 1},
      {name: 'grep', count: 1},
      {name: 'tool_00', count: 1},
    ])
    const longOnly = runTally(
      {kind: 'assistant', seq: 12, blocks: [{kind: 'tool-call', name: 'run_code', callId: 'prog-long'}]},
      new Map([['prog-long', {subCalls: [innerCall(longName)], truncated: false}]]),
    )
    assert.deepEqual(longOnly?.subTools, [{name: longKey, count: 1}])
    const sumTop = tally.subTools.reduce((acc, item) => acc + item.count, 0)
    assert.ok(tally.subTotal - sumTop > 0, 'unlisted remainder preserved for tooltip')

    const single = runTally(
      {kind: 'assistant', seq: 11, blocks: [{kind: 'tool-call', name: 'cua_run_code', callId: 'prog-c'}]},
      new Map([['prog-c', {subCalls: [innerCall('pwsh')], truncated: false}]]),
    )
    assert.deepEqual(single, {subTools: [{name: 'pwsh', count: 1}], subTotal: 1, subErr: 0, tool: 'cua_run_code'})
  })

  test('dedupes repeated object references, counts legacy interrupted nodes, and labels contributing program tool in tooltip', () => {
    const shared = innerCall('read')
    const legacy = {seq: 900, kind: 'legacy', name: 'web_search'}
    const noName = {seq: 901, kind: 'legacy'}
    const cyc: Record<string, unknown> = innerCall('edit')
    cyc.subCalls = [cyc, null]
    const conv: ConversationNodeLike = {
      kind: 'assistant',
      seq: 40,
      blocks: [
        {kind: 'tool-call', name: 'run_code', callId: 'empty-prog'},
        {kind: 'tool-call', name: 'cua_run_code', callId: 'full-prog'},
      ],
    }
    const map = new Map([
      ['empty-prog', {subCalls: [], truncated: false}],
      ['full-prog', {subCalls: [shared, shared, legacy, noName, cyc], truncated: false}],
    ])
    const res = runTally(conv, map)
    assert.ok(res !== null)
    assert.equal(res.tool, 'cua_run_code')
    assert.equal(res.subTotal, 3)
    assert.equal(res.subErr, 1)
    assert.deepEqual(res.subTools, [
      {name: 'edit', count: 1},
      {name: 'read', count: 1},
      {name: 'web_search', count: 1},
    ])
  })
})
