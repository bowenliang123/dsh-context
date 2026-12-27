// @vitest-environment node

import assert from 'node:assert/strict'
import {afterEach, describe, test, vi} from 'vitest'
import {invalidate, resetInvalidations, subscribeInvalidations, type InvalidationEvent} from '../../src/client/invalidation'
import {RouteError} from '../../src/client/route'
import {detailBytesOf, detailStoreOf, factsOf, makeFactsFetchers, resetTimelineDetailStores, type FactPart} from '../../src/client/timelineSource'
import {WIRE_BYTES} from '../../src/shared/bytes'
import {type ContextTimelineDetail} from '../../src/shared/types'
import {core, head, legacyStoreOf, series, storeOf, T0} from './helpers/factsFixtures'
import {until} from './helpers/kit'

describe('factsSource', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function emptyDetail(rev: number): ContextTimelineDetail {
    return {rev, requests: [], events: [], nodes: [], droppedNodes: 0, archive: []}
  }

  function factsResponse(rev: number, parts: Record<string, unknown>, missing?: string[]): unknown {
    return {ok: true, value: {rev, live: true, parts, ...(missing === undefined ? {} : {missing})}}
  }

  describe('factsOf decoding', () => {
    test('rejects unusable payloads', () => {
      assert.equal(factsOf(null), null)
      assert.equal(factsOf(42), null)
      assert.equal(factsOf({}), null)
      assert.equal(factsOf({rev: '1', parts: {}}), null)
      assert.equal(factsOf({rev: 1}), null)
    })

    test('decodes core, nodes, files, commands and spans parts', () => {
      const read = factsOf({
        rev: 3,
        live: true,
        asOfSeq: 7,
        parts: {
          head: head(3),
          series: series(3),
          systemArchive: [{seq: 2, time: T0, tokens: 4, gone: 6}],
          nodes: {nodes: [{seq: 3, cat: 'user', tokens: 2}], archive: [{seq: 1, cat: 'tool', tokens: 1, gone: 3}], droppedNodes: 1, surfaceFloor: 2, archiveFloor: 1},
          events: [{seq: 3, time: T0, kind: 'inject', form: 'context'}],
          files: {fileOps: [{seq: 3, path: 'a.ts', kind: 'read', tool: 'read', err: false, added: 0, removed: 0}], fileOpsFloor: 2},
          commands: {commands: [{seq: 3, time: T0, tool: 'bash', cmd: 'ls', start: T0, status: 'completed', err: false}], commandsFloor: 1, commandStats: {runs: 1, failed: 0, ms: 5, bg: 0}},
          spans: [{kind: 'text', start: 1, end: 2}],
          brief: [
            {
              seq: 3,
              opener: {seq: 1, cat: 'user', text: 'hi', form: 'notice'},
              inputs: [{seq: 2, cat: 'tool', tag: 'read', text: 'a.ts', err: true}, {nope: 1}],
              hiddenInputs: 2,
              response: {seq: 3, cat: 'assistant', tag: 'read › edit'},
            },
          ],
        },
        missing: ['spans', 'nope'],
      })
      assert.ok(read !== null)
      assert.equal(read.rev, 3)
      assert.equal(read.live, true)
      assert.equal(read.asOfSeq, 7)
      assert.equal(read.parts.head?.detailRev, 3)
      assert.equal(read.parts.series?.length, 1)
      assert.deepEqual(read.parts.systemArchive, [{seq: 2, time: T0, tokens: 4, gone: 6}])
      assert.equal(read.parts.nodes?.nodes.length, 1)
      assert.equal(read.parts.nodes?.archive.length, 1)
      assert.equal(read.parts.nodes?.surfaceFloor, 2)
      assert.equal(read.parts.events?.length, 1)
      assert.equal(read.parts.files?.fileOps.length, 1)
      assert.equal(read.parts.files?.fileOpsFloor, 2)
      assert.equal(read.parts.commands?.commands.length, 1)
      assert.equal(read.parts.commands?.commandsFloor, 1)
      assert.equal(read.parts.commands?.commandStats?.runs, 1)
      assert.equal(read.parts.spans?.length, 1)
      assert.equal(read.parts.brief?.length, 1)
      assert.equal(read.parts.brief?.[0].opener?.text, 'hi')
      assert.equal(read.parts.brief?.[0].opener?.form, 'notice')
      assert.equal(read.parts.brief?.[0].inputs.length, 1)
      assert.equal(read.parts.brief?.[0].inputs[0].err, true)
      assert.equal(read.parts.brief?.[0].hiddenInputs, 2)
      assert.equal(read.parts.brief?.[0].response?.tag, 'read › edit')
      assert.deepEqual(read.missing, ['spans', 'nope'])
    })

    test('fills defaults for optional window and stats fields', () => {
      const read = factsOf({rev: 2, parts: {requests: series(2), nodes: {nodes: [], archive: []}, files: {fileOps: []}, commands: {commands: [], commandStats: {runs: 1}}}, missing: [42, 'nodes']})
      assert.ok(read !== null)
      assert.equal(read.parts.requests?.length, 1)
      assert.equal(read.parts.nodes?.droppedNodes, 0)
      assert.equal(read.parts.nodes?.surfaceFloor, undefined)
      assert.equal(read.parts.files?.fileOpsFloor, undefined)
      assert.equal(read.parts.commands?.commandsFloor, undefined)
      assert.deepEqual(read.parts.commands?.commandStats, {runs: 1, failed: 0, ms: 0, bg: 0})
      const partial = factsOf({rev: 1, parts: {commands: {commands: [], commandStats: {failed: 2}}}})
      assert.deepEqual(partial?.parts.commands?.commandStats, {runs: 0, failed: 2, ms: 0, bg: 0})
      assert.deepEqual(read.missing, ['nodes'])
      const bare = factsOf({rev: 1, parts: {series: []}})
      assert.ok(bare !== null)
      assert.equal(bare.parts.head, undefined)
    })

    test('a command part without stats or floors decodes to bare rows', () => {
      const read = factsOf({rev: 1, parts: {commands: {commands: [{seq: 1, time: T0, tool: 'bash', cmd: 'ls', start: T0, status: 'completed', err: false}]}}})
      assert.ok(read !== null)
      assert.equal(read.parts.commands?.commands.length, 1)
      assert.equal(read.parts.commands?.commandsFloor, undefined)
      assert.equal(read.parts.commands?.commandStats, undefined)
    })

    test('tolerates parts with bad member shapes instead of throwing', () => {
      const read = factsOf({
        rev: 1,
        parts: {
          head: 'nope',
          series: 'bad',
          recent: 'bad',
          nodes: {nodes: 1, archive: []},
          files: {fileOps: 3},
          commands: {commands: 'x', commandStats: 'y'},
          spans: {},
          brief: [null, {seq: 'x'}, {seq: 4}, {seq: 5, cat: 'tool', opener: 'bad', response: {seq: 6, cat: 4}, inputs: [null]}],
        },
      })
      assert.ok(read !== null)
      assert.equal(read.parts.head, undefined)
      assert.equal(read.parts.series, undefined)
      assert.equal(read.parts.recent, undefined)
      assert.equal(read.parts.nodes, undefined)
      assert.equal(read.parts.files, undefined)
      assert.equal(read.parts.commands, undefined)
      assert.equal(read.parts.spans, undefined)
      assert.equal(read.parts.brief?.length, 2)
      assert.equal(read.parts.brief?.[0].seq, 4)
      assert.deepEqual(read.parts.brief?.[0].inputs, [])
      assert.equal(read.parts.brief?.[1].seq, 5)
      assert.equal(read.parts.brief?.[1].opener, undefined)
      assert.equal(read.parts.brief?.[1].response, undefined)
      assert.deepEqual(read.parts.brief?.[1].inputs, [])
      assert.equal(factsOf({rev: 1, parts: {brief: 'bad'}})?.parts.brief, undefined)
    })

    test('a recent window needs both its requests and its events to decode', () => {
      const rows = [{seq: 3, time: 1, total: 9, system: 1, tools: 2, user: 1, inject: 0, assistant: 2, tool: 3}]
      const events = [{seq: 2, time: T0, kind: 'compaction'}]
      const read = factsOf({rev: 1, parts: {recent: {requests: rows, events}}})
      assert.ok(read !== null)
      assert.deepEqual(read.parts.recent?.requests, rows)
      assert.deepEqual(read.parts.recent?.events, events)
      const rowsOnly = factsOf({rev: 1, parts: {recent: {requests: rows}}})
      assert.equal(rowsOnly?.parts.recent, undefined)
      const eventsOnly = factsOf({rev: 1, parts: {recent: {events}}})
      assert.equal(eventsOnly?.parts.recent, undefined)
      const empty = factsOf({rev: 1, parts: {recent: {requests: [], events: []}}})
      assert.deepEqual(empty?.parts.recent, {requests: [], events: []})
    })

    test('recent blocks decode only well-formed per-sequence block lists', () => {
      const rows = [{seq: 3, time: 1, total: 9, system: 1, tools: 2, user: 1, inject: 0, assistant: 2, tool: 3}]
      const events = [{seq: 2, time: T0, kind: 'compaction'}]
      const blocks = {
        3: [
          {key: 'tool', color: 'teal', value: 5},
          {key: 4, color: 'teal', value: 2},
          {key: 'tool', color: 1, value: 2},
          {key: 'tool', color: 'teal', value: -1},
          {key: 'tool', color: 'teal', value: 'x'},
          null,
        ],
        '-1': [{key: 'user', color: 'green', value: 1}],
        abc: [{key: 'user', color: 'green', value: 1}],
        ' 9 ': [{key: 'user', color: 'green', value: 1}],
        '9.0': [{key: 'user', color: 'green', value: 1}],
        '4': 'bad',
        5: [{key: 'tool', color: 'teal', value: 0}, [1], {key: 'ok', color: 'teal', value: 1.5}],
      }
      const read = factsOf({rev: 1, parts: {recent: {requests: rows, events, blocks}}})
      assert.deepEqual(read?.parts.recent?.blocks, {3: [{key: 'tool', color: 'teal', value: 5}], 5: [{key: 'ok', color: 'teal', value: 1.5}]})
      const badMap = factsOf({rev: 1, parts: {recent: {requests: rows, events, blocks: 'nope'}}})
      assert.deepEqual(badMap?.parts.recent, {requests: rows, events})
      const nullMap = factsOf({rev: 1, parts: {recent: {requests: rows, events, blocks: null}}})
      assert.deepEqual(nullMap?.parts.recent, {requests: rows, events})
      const arrayMap = factsOf({rev: 1, parts: {recent: {requests: rows, events, blocks: [blocks]}}})
      assert.deepEqual(arrayMap?.parts.recent, {requests: rows, events})
      assert.equal(factsOf({rev: 1, parts: {recent: 42}})?.parts.recent, undefined)
    })
  })

  describe('DetailStore over the facts protocol', () => {
    test('the core read lands the head and series; collections wait for an explicit part request', async () => {
      const parts: FactPart[] = []
      const store = storeOf(
        async () => core(4),
        async part => {
          parts.push(part)
          if (part === 'files') return {rev: 4, parts: {files: {fileOps: []}}}
          if (part === 'spans') return {rev: 4, parts: {spans: []}}
          return {rev: 4, parts: {}}
        },
      )
      store.subscribe(() => {})
      store.request(4)
      await until(() => store.getSnapshot().detail !== null, 'the core never landed')
      const detail = store.getSnapshot().detail as ContextTimelineDetail
      assert.equal(detail.rev, 4)
      assert.equal(detail.head?.detailRev, 4)
      assert.equal(detail.requests.length, 1, 'the series fills requests until the full part lands')
      assert.equal(parts.length, 0, 'no collection is read before a card asks for it')
      store.ensurePart('files')
      store.ensurePart('spans', {spansTail: 2000})
      await until(() => parts.includes('files') && parts.includes('spans'), 'the explicit parts were never read')
      store.release()
    })

    test('every window field participates in the replay decision', async () => {
      const windows: unknown[] = []
      const store = storeOf(
        async () => core(1),
        async (part, window) => {
          if (part === 'nodes') windows.push(window)
          return {rev: 1, parts: {nodes: {nodes: [], archive: [], droppedNodes: 0}}}
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('nodes', {})
      await until(() => windows.length === 1, 'the base window never fired')
      for (const window of [{requestsTail: 3}, {nodesTail: 4}, {eventsTail: 5}, {filesTail: 6}, {commandsTail: 7}, {spansTail: 8}]) {
        store.ensurePart('nodes', window)
        await until(() => windows.length > 1, 'the changed window never fired')
      }
      assert.deepEqual(windows, [{}, {requestsTail: 3}, {nodesTail: 4}, {eventsTail: 5}, {filesTail: 6}, {commandsTail: 7}, {spansTail: 8}])
      store.release()
    })

    test('a changed window invalidates the fetched part; an unchanged one replays', async () => {
      const windows: unknown[] = []
      const store = storeOf(
        async () => core(2),
        async (part, window) => {
          if (part !== 'spans') return {rev: 2, parts: {}}
          windows.push(window)
          return {rev: 2, parts: {spans: [{kind: 'text', start: 1, end: 2}]}}
        },
      )
      store.subscribe(() => {})
      store.request(2)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('spans', {spansTail: 600})
      await until(() => windows.length === 1, 'the narrow spans read never fired')
      store.ensurePart('spans', {spansTail: 600})
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(windows.length, 1, 'the same window replays')
      store.ensurePart('spans', {spansTail: 2000})
      await until(() => windows.length === 2, 'the wider spans read never fired')
      assert.deepEqual(windows, [{spansTail: 600}, {spansTail: 2000}])
      store.release()
    })

    test('ensurePart fetches once per revision and merges collections', async () => {
      const calls: FactPart[] = []
      const store = storeOf(
        async () => core(2),
        async part => {
          calls.push(part)
          if (part === 'nodes') return {rev: 2, parts: {nodes: {nodes: [{seq: 2, cat: 'user', tokens: 1}], archive: [], droppedNodes: 0}}}
          if (part === 'requests') return {rev: 2, parts: {requests: [{seq: 2, time: T0, system: 1, tools: 0, user: 0, inject: 0, assistant: 0, tool: 0, total: 1}]}}
          return {rev: 2, parts: {}}
        },
      )
      store.subscribe(() => {})
      store.request(2)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('nodes', {nodesTail: 10})
      await until(() => store.getSnapshot().detail?.nodes.length === 1, 'the nodes part never merged')
      store.ensurePart('nodes', {nodesTail: 10})
      store.ensurePart('requests')
      await until(() => store.getSnapshot().detail?.requests[0]?.system === 1, 'the full requests part never replaced the series')
      assert.equal(calls.filter(part => part === 'nodes').length, 1, 'a fetched part is not fetched twice for the same revision')
      store.release()
    })

    test('discards a part from a newer revision and catches the core up', async () => {
      let coreReads = 0
      const store = storeOf(
        async () => {
          coreReads++
          return core(coreReads === 1 ? 2 : 3)
        },
        async () => ({rev: 3, parts: {nodes: {nodes: [{seq: 3, cat: 'user', tokens: 1}], archive: [], droppedNodes: 0}}}),
      )
      store.subscribe(() => {})
      store.request(2)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('nodes')
      await until(() => store.getSnapshot().detail?.rev === 3, 'the newer revision never landed')
      assert.equal(coreReads, 2)
    })

    test('marks a missing part unavailable until the next core revision', async () => {
      let rev = 1
      const partCalls: string[] = []
      const store = storeOf(
        async () => core(rev),
        async part => {
          partCalls.push(part)
          return {rev, parts: {}, missing: part === 'commands' ? ['commands'] : undefined}
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('commands')
      await until(() => partCalls.includes('commands'), 'the missing part was never requested')
      store.ensurePart('commands')
      assert.equal(partCalls.filter(part => part === 'commands').length, 1, 'a missing part is not retried for the same revision')
      rev = 2
      store.request(2)
      await until(() => store.getSnapshot().detail?.rev === 2, 'the next core revision never landed')
      await until(() => partCalls.filter(part => part === 'commands').length >= 2, 'a new revision retries the missing part')
    })

    test('a core read without head or series still yields an empty base', async () => {
      const store = storeOf(
        async () => ({rev: 1, live: true, parts: {}}),
        async () => null,
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the bare core never landed')
      const detail = store.getSnapshot().detail as ContextTimelineDetail
      assert.equal(detail.head, undefined)
      assert.deepEqual(detail.requests, [])
      store.ensurePart('commands')
      store.release()
    })

    test('a command part without floors or stats merges as bare rows', async () => {
      const store = storeOf(
        async () => core(1),
        async () => ({rev: 1, parts: {commands: {commands: [{seq: 1, time: T0, tool: 'bash', cmd: 'ls', start: T0, status: 'completed', err: false}]}}}),
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('commands')
      await until(() => store.getSnapshot().detail?.commands?.length === 1, 'the bare commands never merged')
      assert.equal(store.getSnapshot().detail?.commandsFloor, undefined)
      assert.equal(store.getSnapshot().detail?.commandStats, undefined)
    })

    test('merges every collection part with its floor watermarks', async () => {
      let filesFloor: number | undefined = 2
      const store = storeOf(
        async () => ({rev: 1, live: true, parts: {head: head(1) as never}}),
        async part => {
          if (part === 'events') return {rev: 1, parts: {events: [{seq: 1, time: T0, kind: 'inject', form: 'context'}]}}
          if (part === 'files') return {rev: 1, parts: {files: {fileOps: [], ...(filesFloor === undefined ? {} : {fileOpsFloor: filesFloor})}}}
          if (part === 'commands') return {rev: 1, parts: {commands: {commands: [], commandsFloor: 3, commandStats: {runs: 2, failed: 0, ms: 1, bg: 0}}}}
          if (part === 'spans') return {rev: 1, parts: {spans: [{kind: 'text', start: 1, end: 2}]}}
          return {rev: 1, parts: {nodes: {nodes: [{seq: 1, cat: 'user', tokens: 1}], archive: [], droppedNodes: 0, surfaceFloor: 5, archiveFloor: 4}}}
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the core never landed')
      for (const part of ['events', 'files', 'commands', 'spans', 'nodes'] as FactPart[]) store.ensurePart(part)
      await until(() => store.getSnapshot().detail?.nodes.length === 1, 'the collections never merged')
      const detail = store.getSnapshot().detail as ContextTimelineDetail
      assert.equal(detail.events.length, 1)
      assert.equal(detail.fileOpsFloor, 2)
      assert.equal(detail.commandsFloor, 3)
      assert.equal(detail.commandStats?.runs, 2)
      assert.equal(detail.spans?.length, 1)
      assert.equal(detail.surfaceFloor, 5)
      assert.equal(detail.archiveFloor, 4)
      filesFloor = undefined
      store.ensurePart('files', {filesTail: 10})
      await until(() => store.getSnapshot().detail?.fileOpsFloor === undefined, 'a replacement without the watermark clears the carried one')
    })

    test('a null part result changes nothing and a reset discards in-flight parts', async () => {
      let release!: (value: unknown) => void
      const store = storeOf(
        async () => core(1),
        async () =>
          new Promise(resolve => {
            release = resolve
          }),
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('nodes')
      store.release()
      release({rev: 1, parts: {nodes: {nodes: [{seq: 1, cat: 'user', tokens: 1}], archive: [], droppedNodes: 0}}})
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(store.getSnapshot().detail, null, 'a part from a released generation is dropped')
      const nullStore = storeOf(
        async () => core(1),
        async () => null,
      )
      nullStore.subscribe(() => {})
      nullStore.request(1)
      await until(() => nullStore.hasPayload, 'the core never landed')
      nullStore.ensurePart('nodes')
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(nullStore.getSnapshot().detail?.nodes.length, 0)
    })

    test('a failed part auto-retries with bounded backoff and lands without user action', async () => {
      vi.useFakeTimers()
      try {
        let attempts = 0
        const store = storeOf(
          async () => core(1),
          async () => {
            attempts++
            if (attempts <= 2) throw new Error('offline')
            return {rev: 1, parts: {nodes: {nodes: [{seq: 1, cat: 'user', tokens: 1}], archive: [], droppedNodes: 0}}}
          },
        )
        store.subscribe(() => {})
        store.request(1)
        await vi.advanceTimersByTimeAsync(0)
        assert.equal(store.hasPayload, true, 'the core never landed')
        store.ensurePart('nodes')
        await vi.advanceTimersByTimeAsync(0)
        assert.equal(attempts, 1, 'the first part read failed')
        assert.equal(store.getSnapshot().pending, true, 'the armed retry keeps the part pending')
        await vi.advanceTimersByTimeAsync(1_000)
        assert.equal(attempts, 2, 'the first backoff fired')
        await vi.advanceTimersByTimeAsync(2_000)
        assert.equal(attempts, 3, 'the backed-off retry finally lands')
        assert.equal(store.getSnapshot().detail?.nodes.length, 1)
        assert.equal(store.getSnapshot().pending, false)
        store.release()
      } finally {
        vi.useRealTimers()
      }
    })

    test('the part retry backoff stops after three retries', async () => {
      vi.useFakeTimers()
      try {
        let attempts = 0
        const store = storeOf(
          async () => core(1),
          async () => {
            attempts++
            throw new Error('offline')
          },
        )
        store.subscribe(() => {})
        store.request(1)
        await vi.advanceTimersByTimeAsync(0)
        store.ensurePart('nodes')
        await vi.advanceTimersByTimeAsync(0)
        await vi.advanceTimersByTimeAsync(1_000)
        await vi.advanceTimersByTimeAsync(2_000)
        await vi.advanceTimersByTimeAsync(4_000)
        assert.equal(attempts, 4, 'three backed-off retries ran on top of the first attempt')
        assert.equal(store.getSnapshot().pending, false, 'the exhausted retries settle')
        await vi.advanceTimersByTimeAsync(60_000)
        assert.equal(attempts, 4, 'no retry fires past the bound')
        store.release()
      } finally {
        vi.useRealTimers()
      }
    })

    test('a changed window while a retry is armed does not stack a second retry', async () => {
      vi.useFakeTimers()
      try {
        let attempts = 0
        const store = storeOf(
          async () => core(1),
          async () => {
            attempts++
            throw new Error('offline')
          },
        )
        store.subscribe(() => {})
        store.request(1)
        await vi.advanceTimersByTimeAsync(0)
        store.ensurePart('nodes')
        await vi.advanceTimersByTimeAsync(0)
        assert.equal(attempts, 1)
        store.ensurePart('nodes', {nodesTail: 5})
        await vi.advanceTimersByTimeAsync(0)
        assert.equal(attempts, 2, 'the changed window read once without stacking a timer')
        await vi.advanceTimersByTimeAsync(1_000)
        assert.equal(attempts, 3, 'exactly one armed retry fires')
        store.release()
      } finally {
        vi.useRealTimers()
      }
    })

    test('a part failure after release or after the last subscriber left arms no retry', async () => {
      for (const inactive of ['release', 'unsubscribe'] as const) {
        vi.useFakeTimers()
        try {
          let rejectPart!: (reason: unknown) => void
          const store = storeOf(
            async () => core(1),
            async () =>
              new Promise((_resolve, reject) => {
                rejectPart = reject
              }),
          )
          const off = store.subscribe(() => {})
          store.request(1)
          await vi.advanceTimersByTimeAsync(0)
          store.ensurePart('nodes')
          await vi.advanceTimersByTimeAsync(0)
          if (inactive === 'release') store.release()
          else off()
          rejectPart(new Error('late'))
          await vi.advanceTimersByTimeAsync(0)
          assert.equal(store.getSnapshot().pending, false, `${inactive} arms no retry`)
          if (inactive === 'release') assert.equal(store.getSnapshot().detail, null)
        } finally {
          vi.useRealTimers()
        }
      }
    })

    test('retryDetail refetches a failed wanted part at once', async () => {
      vi.useFakeTimers()
      try {
        let attempts = 0
        const store = storeOf(
          async () => core(1),
          async () => {
            attempts++
            if (attempts === 1) throw new Error('offline')
            return {rev: 1, parts: {nodes: {nodes: [{seq: 1, cat: 'user', tokens: 1}], archive: [], droppedNodes: 0}}}
          },
        )
        store.subscribe(() => {})
        store.request(1)
        await vi.advanceTimersByTimeAsync(0)
        store.ensurePart('nodes')
        await vi.advanceTimersByTimeAsync(0)
        assert.equal(attempts, 1)
        store.retry()
        await vi.advanceTimersByTimeAsync(0)
        assert.equal(attempts, 2, 'the explicit retry refetched instead of returning early')
        assert.equal(store.getSnapshot().detail?.nodes.length, 1)
        store.release()
      } finally {
        vi.useRealTimers()
      }
    })

    test('a legacy-shaped part response is marked unavailable instead of retried', async () => {
      vi.useFakeTimers()
      try {
        let calls = 0
        const legacy = {rev: 1, requests: [], events: [], nodes: [], droppedNodes: 0, archive: []}
        const store = storeOf(
          async () => core(1),
          async () => {
            calls++
            return legacy
          },
        )
        store.subscribe(() => {})
        store.request(1)
        await vi.advanceTimersByTimeAsync(0)
        store.ensurePart('nodes')
        await vi.advanceTimersByTimeAsync(0)
        assert.equal(calls, 1)
        await vi.advanceTimersByTimeAsync(60_000)
        assert.equal(calls, 1, 'an unusable shape is not retried')
        store.release()
      } finally {
        vi.useRealTimers()
      }
    })

    test('a slim core series automatically pulls the full requests part', async () => {
      const calls: FactPart[] = []
      const slim = {seq: 1, time: 1, total: 5, turn: 1, step: 0}
      const full = {...slim, system: 1, tools: 2, user: 1, inject: 0, assistant: 1, tool: 0}
      const store = storeOf(
        async () => ({rev: 1, live: true, parts: {head: head(1) as never, series: [slim as never]}}),
        async part => {
          calls.push(part)
          if (part === 'requests') return {rev: 1, parts: {requests: [full as never]}}
          return {rev: 1, parts: {}}
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the core never landed')
      await until(() => calls.includes('requests'), 'the slim series never triggered the requests part')
      await until(() => store.getSnapshot().detail?.requests[0]?.assistant === 1, 'the full request never replaced the slim series')
      store.release()
    })

    test('a transient core failure falls back once and keeps the facts path armed', async () => {
      const legacyDetail: ContextTimelineDetail = {rev: 1, requests: [{seq: 1, time: 1, total: 1}] as never, events: [], nodes: [], droppedNodes: 0, archive: []}
      let coreCalls = 0
      let legacyReads = 0
      const store = legacyStoreOf(
        async () => {
          coreCalls++
          if (coreCalls === 1) throw new RouteError('offline', 500)
          return {rev: 1, live: true, parts: {head: head(1) as never, series: series(1) as never}}
        },
        async () => {
          legacyReads++
          return legacyDetail
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the fallback detail never landed')
      assert.equal(coreCalls, 1)
      assert.equal(legacyReads, 1)
      store.request(2)
      await until(() => coreCalls === 2, 'the facts path never retried')
      await until(() => store.getSnapshot().detail?.head?.counts !== undefined, 'the facts payload never replaced the fallback')
      assert.equal(legacyReads, 1, 'the legacy route was not latched')
      store.release()
    })

    test('a plain core failure is transient and retries facts', async () => {
      let coreCalls = 0
      let legacyReads = 0
      const store = legacyStoreOf(
        async () => {
          coreCalls++
          if (coreCalls === 1) throw new Error('offline')
          return core(1)
        },
        async () => {
          legacyReads++
          return emptyDetail(1)
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the fallback never landed')
      store.request(2)
      await until(() => coreCalls === 2, 'the facts path never retried')
      await until(() => store.getSnapshot().detail?.head?.counts !== undefined, 'the facts payload never replaced the fallback')
      assert.equal(legacyReads, 1)
      store.release()
    })

    test('a null core read that the legacy route can serve does not latch facts', async () => {
      let coreCalls = 0
      let legacyReads = 0
      const store = legacyStoreOf(
        async () => {
          coreCalls++
          if (coreCalls === 1) return null
          return core(1)
        },
        async () => {
          legacyReads++
          return emptyDetail(1)
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the legacy fallback never landed')
      assert.equal(coreCalls, 1)
      assert.equal(legacyReads, 1)
      store.request(2)
      await until(() => coreCalls === 2, 'the facts path never retried')
      await until(() => store.getSnapshot().detail?.head?.counts !== undefined, 'the facts payload never replaced the fallback')
      assert.equal(legacyReads, 1)
      store.release()
    })

    test('a missing facts route latches the legacy detail route', async () => {
      const legacyDetail = emptyDetail(1)
      let coreCalls = 0
      let legacyReads = 0
      const store = legacyStoreOf(
        async () => {
          coreCalls++
          throw new RouteError('missing', 404)
        },
        async () => {
          legacyReads++
          return legacyDetail
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the legacy detail never landed')
      assert.equal(coreCalls, 1)
      assert.equal(legacyReads, 1)
      store.request(2)
      await until(() => legacyReads === 2, 'the latched legacy route never served the next read')
      assert.equal(coreCalls, 1, 'a missing facts route is not retried')
      store.release()
    })

    test('a legacy-shaped core response latches the legacy route without a second read', async () => {
      let coreCalls = 0
      let legacyReads = 0
      const store = legacyStoreOf(
        async () => {
          coreCalls++
          return emptyDetail(1)
        },
        async () => {
          legacyReads++
          return emptyDetail(1)
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the legacy-shaped core never landed')
      assert.equal(coreCalls, 1)
      assert.equal(legacyReads, 0, 'the legacy route was not called for the same read')
      store.request(2)
      await until(() => legacyReads === 1, 'the latched legacy route never served the next read')
      assert.equal(coreCalls, 1, 'a legacy-shaped facts route is not retried')
      store.release()
    })

    test('a missing facts route without a legacy fetcher fails cleanly', async () => {
      const store = storeOf(async () => {
        throw new RouteError('missing', 404)
      })
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.getSnapshot().failed, 'the missing route never settled')
      assert.equal(store.getSnapshot().detail, null)
      store.release()
    })

    test('fails when the core read is empty and no legacy fetcher exists', async () => {
      const store = storeOf(async () => null)
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.getSnapshot().failed, 'the empty read never settled')
      assert.equal(store.getSnapshot().detail, null)
    })

    test('keeps the ledger on a part failure and retries it', async () => {
      let fail = true
      const store = storeOf(
        async () => core(1),
        async () => {
          if (fail) throw new Error('part offline')
          return {rev: 1, parts: {nodes: {nodes: [{seq: 1, cat: 'user', tokens: 1}], archive: [], droppedNodes: 0}}}
        },
      )
      store.subscribe(() => {})
      store.request(1)
      await until(() => store.hasPayload, 'the core never landed')
      store.ensurePart('nodes')
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(store.getSnapshot().detail?.nodes.length, 0, 'the failed part changed nothing')
      fail = false
      store.ensurePart('nodes')
      await until(() => store.getSnapshot().detail?.nodes.length === 1, 'the retried part never merged')
    })

    test('an empty session id falls back to the legacy store factory', () => {
      assert.ok(detailStoreOf(''))
      resetTimelineDetailStores()
    })

    test('facts bytes count the merged collections', () => {
      const detail: ContextTimelineDetail = {rev: 1, requests: [{seq: 1, time: T0, total: 1} as never], events: [], nodes: [], droppedNodes: 0, archive: [], fileOps: [], commands: [], spans: []}
      assert.equal(detailBytesOf(detail), WIRE_BYTES.base + WIRE_BYTES.request)
    })
  })

  describe('makeFactsFetchers over HTTP', () => {
    test('posts core and part requests with the expected bodies and decodes both shapes', async () => {
      const requests: {url: string; body: Record<string, unknown>}[] = []
      vi.stubGlobal('fetch', async (input: unknown, init?: {body?: string}) => {
        const url = String(input)
        const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>
        requests.push({url, body})
        if (body.parts !== undefined && Array.isArray(body.parts) && (body.parts as string[]).includes('head'))
          return {ok: true, status: 200, json: async () => factsResponse(5, {head: head(5), series: series(5)})}
        if (body.part !== undefined) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              value: {rev: 5, live: true, part: body.part, rows: [], first: 0, last: -1, total: 0, atStart: true, atEnd: true, ...(body.beforeSeq === undefined ? {} : {beforeSeq: body.beforeSeq})},
            }),
          }
        }
        return {ok: true, status: 200, json: async () => factsResponse(5, {nodes: {nodes: [], archive: [], droppedNodes: 0}})}
      })
      const fetchers = makeFactsFetchers('s1')
      assert.ok(fetchers !== undefined)
      assert.equal(makeFactsFetchers(''), undefined)
      const core = await fetchers.core()
      assert.ok(core !== null && 'parts' in core)
      assert.equal(requests[0]?.url, 'api/dsh-context/facts')
      assert.deepEqual(requests[0]?.body, {sessionId: 's1', parts: ['head', 'series', 'systemArchive']})
      const part = await fetchers.part('nodes', {nodesTail: 10})
      assert.equal(part !== null, true)
      assert.deepEqual(requests[1]?.body, {sessionId: 's1', parts: ['nodes'], window: {nodesTail: 10}})
      const history = await fetchers.history?.('requests', {beforeSeq: 5}, 100)
      assert.equal(history?.total, 0)
      assert.deepEqual(requests[2]?.body, {sessionId: 's1', part: 'requests', beforeSeq: 5, limit: 100})
      await fetchers.history?.('events')
      assert.deepEqual(requests[3]?.body, {sessionId: 's1', part: 'events'})
      await fetchers.history?.('nodes', {beforeIndex: 5})
      assert.deepEqual(requests[4]?.body, {sessionId: 's1', part: 'nodes', beforeIndex: 5})
      await fetchers.history?.('files', undefined, 200, 42)
      assert.deepEqual(requests[5]?.body, {sessionId: 's1', part: 'files', limit: 200, knownTotal: 42})
    })
  })
})

describe('invalidation', () => {
  describe('invalidation seam', () => {
    test('events deliver kind plus only the provided scope fields', () => {
      const seen: InvalidationEvent[] = []
      const off = subscribeInvalidations(event => {
        seen.push(event)
      })
      try {
        invalidate('overview')
        invalidate('sessions', {revision: 4})
        invalidate('heads', {sessionId: 's1'})
        invalidate('pricing', {sessionId: 's1', revision: 2})
        assert.deepEqual(seen, [{kind: 'overview'}, {kind: 'sessions', revision: 4}, {kind: 'heads', sessionId: 's1'}, {kind: 'pricing', sessionId: 's1', revision: 2}])
      } finally {
        off()
        resetInvalidations()
      }
    })

    test('unsubscribe and reset stop delivery, including listeners changed mid-dispatch', () => {
      const seen: string[] = []
      const second = (event: InvalidationEvent): void => {
        seen.push(`second:${event.kind}`)
      }
      const offFirst = subscribeInvalidations(() => {
        seen.push('first')
        offFirst()
        offSecond()
      })
      const offSecond = subscribeInvalidations(second)
      try {
        invalidate('fleet')
        assert.deepEqual(seen, ['first', 'second:fleet'])
        invalidate('fleet')
        assert.deepEqual(seen, ['first', 'second:fleet'])
        subscribeInvalidations(event => {
          seen.push(`third:${event.kind}`)
        })
        resetInvalidations()
        invalidate('overview')
        assert.deepEqual(seen, ['first', 'second:fleet'])
      } finally {
        offFirst()
        offSecond()
        resetInvalidations()
      }
    })

    test('a listener added during dispatch runs from the next event only', () => {
      const seen: string[] = []
      const off = subscribeInvalidations(() => {
        seen.push('outer')
        subscribeInvalidations(() => {
          seen.push('inner')
        })
      })
      try {
        invalidate('fleet')
        assert.deepEqual(seen, ['outer'])
        invalidate('fleet')
        assert.deepEqual(seen, ['outer', 'outer', 'inner'])
      } finally {
        off()
        resetInvalidations()
      }
    })
  })
})
