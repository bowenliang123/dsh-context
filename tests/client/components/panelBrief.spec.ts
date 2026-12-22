// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h, type ReactElement } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { CAT_COLOR } from '../../../src/client/categories'
import { briefTipRowsOf, usePanelBrief } from '../../../src/client/components/panelBrief'
import { readPanelBriefs } from '../../../src/client/panelSeries'
import type { ConversationNodeLike } from '../../../src/client/seats'
import type { BriefNodeFacts, BriefRowFacts } from '../../../src/shared/brief'
import { makeKit, mount, textOfElement, until } from '../helpers/kit'

await vi.mock('../../../src/client/panelSeries', () => ({ readPanelBriefs: vi.fn() }))

const readBriefs = vi.mocked(readPanelBriefs)

afterEach(() => {
  vi.resetAllMocks()
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function Harness(props: { sessionId: string; headSeq: number | null; wantedSeq: number | null }): ReactElement {
  const state = usePanelBrief(props.sessionId, props.headSeq, props.wantedSeq)
  return h('div', {}, h('span', { className: 'brief-row' }, state.row === null ? 'none' : String(state.row.seq)), h('span', { className: 'brief-loading' }, state.loading ? 'loading' : 'idle'))
}

const rowState = (container: HTMLElement): string => textOfElement(container, '.brief-row')
const loadingState = (container: HTMLElement): string => textOfElement(container, '.brief-loading')

describe('usePanelBrief', () => {
  test('does nothing before a step is wanted or without a Session or head', async () => {
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: null }))
    assert.equal(rowState(m.container), 'none')
    await m.update(h(Harness, { sessionId: '', headSeq: 5, wantedSeq: 3 }))
    await m.update(h(Harness, { sessionId: 's1', headSeq: null, wantedSeq: 3 }))
    assert.equal(readBriefs.mock.calls.length, 0)
    assert.equal(loadingState(m.container), 'idle')
    await m.unmount()
  })

  test('fetches once on hover, shows loading, and reuses the fetched rows', async () => {
    const pending = deferred<BriefRowFacts[] | null>()
    readBriefs.mockReturnValueOnce(pending.promise)
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    assert.equal(loadingState(m.container), 'loading')
    assert.equal(rowState(m.container), 'none')
    await act(async () => {
      pending.resolve([{ seq: 3, inputs: [] }])
    })
    assert.equal(rowState(m.container), '3')
    assert.equal(loadingState(m.container), 'idle')
    const calls = readBriefs.mock.calls.length
    await m.update(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    await m.update(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 4 }))
    assert.equal(readBriefs.mock.calls.length, calls)
    assert.equal(rowState(m.container), 'none')
    await m.unmount()
  })

  test('a pending read survives a move to another step', async () => {
    const pending = deferred<BriefRowFacts[] | null>()
    readBriefs.mockReturnValueOnce(pending.promise)
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    assert.equal(loadingState(m.container), 'loading')
    await m.update(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 4 }))
    assert.equal(loadingState(m.container), 'loading')
    await act(async () => {
      pending.resolve([{ seq: 3, inputs: [] }])
    })
    assert.equal(loadingState(m.container), 'idle')
    assert.equal(rowState(m.container), 'none')
    await m.update(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    assert.equal(rowState(m.container), '3')
    assert.equal(readBriefs.mock.calls.length, 1)
    await m.unmount()
  })

  test('a leave aborts the pending read and a re-entry fetches again', async () => {
    const pending = deferred<BriefRowFacts[] | null>()
    readBriefs.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([{ seq: 3, inputs: [] }])
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    assert.equal(loadingState(m.container), 'loading')
    await m.update(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: null }))
    assert.equal(loadingState(m.container), 'idle')
    await m.update(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    await until(() => rowState(m.container) === '3', 'the re-entry never refetched')
    assert.equal(loadingState(m.container), 'idle')
    assert.equal(readBriefs.mock.calls.length, 2)
    await act(async () => {
      pending.resolve([])
    })
    await m.unmount()
  })

  test('retries a transient null read for the same head', async () => {
    readBriefs.mockResolvedValueOnce(null).mockResolvedValueOnce([{ seq: 3, inputs: [] }])
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    await until(() => rowState(m.container) === '3', 'the retry never landed')
    assert.equal(loadingState(m.container), 'idle')
    assert.equal(readBriefs.mock.calls.length, 2)
    await m.unmount()
  })

  test('fetches again when the head or Session moves and settles a null read', async () => {
    readBriefs.mockResolvedValue([])
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    await until(() => loadingState(m.container) === 'idle', 'the first read never settled')
    assert.equal(readBriefs.mock.calls.length, 1)
    await m.update(h(Harness, { sessionId: 's1', headSeq: 6, wantedSeq: 5 }))
    await until(() => readBriefs.mock.calls.length === 2, 'the moved head never refetched')
    await until(() => loadingState(m.container) === 'idle', 'the moved head never settled')
    await m.update(h(Harness, { sessionId: 's2', headSeq: 6, wantedSeq: 5 }))
    await until(() => readBriefs.mock.calls.length === 3, 'the moved Session never refetched')
    await until(() => loadingState(m.container) === 'idle', 'the moved Session never settled')
    assert.equal(rowState(m.container), 'none')
    readBriefs.mockResolvedValueOnce(null)
    await m.update(h(Harness, { sessionId: 's2', headSeq: 7, wantedSeq: 6 }))
    await until(() => loadingState(m.container) === 'idle', 'the null read never settled')
    assert.equal(rowState(m.container), 'none')
    await m.unmount()
  })

  test('a failed read settles without a row and does not retry the same head', async () => {
    readBriefs.mockRejectedValue(new Error('offline'))
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    await until(() => loadingState(m.container) === 'idle', 'the failure never settled')
    assert.equal(rowState(m.container), 'none')
    const calls = readBriefs.mock.calls.length
    assert.equal(calls, 3)
    await m.update(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 4 }))
    assert.equal(readBriefs.mock.calls.length, calls)
    await m.unmount()
  })

  test('unmounting aborts a pending read without a late render', async () => {
    const pending = deferred<BriefRowFacts[] | null>()
    readBriefs.mockReturnValueOnce(pending.promise)
    const m = await mount(h(Harness, { sessionId: 's1', headSeq: 5, wantedSeq: 3 }))
    assert.equal(loadingState(m.container), 'loading')
    await m.unmount()
    await act(async () => {
      pending.resolve([{ seq: 3, inputs: [] }])
    })
  })
})

describe('briefTipRowsOf', () => {
  const kit = makeKit('en')
  const conv: ConversationNodeLike = { kind: 'tool-result', seq: 2, call: { name: 'read', argsRaw: '{"file_path":"src/a.ts"}' } }
  const rowOf = (response: BriefRowFacts['response'], inputs: BriefNodeFacts[] = [], extra: Partial<BriefRowFacts> = {}): BriefRowFacts => ({
    seq: 3,
    inputs,
    ...extra,
    ...(response === undefined ? {} : { response }),
  })

  test('maps the opener, category items, calls fallback, and hidden count', () => {
    const lines = briefTipRowsOf(
      rowOf(
        { seq: 3, cat: 'assistant', tag: 'read › edit' },
        [
          { seq: 2, cat: 'tool', tag: 'read', err: true },
          { seq: 2, cat: 'inject', form: 'notice', text: 'Injected note' },
          { seq: 2, cat: 'skill', tag: 'skill', text: 'ponytail-gain' },
          { seq: 2, cat: 'skill' },
          { seq: 9, cat: 'skill' },
        ],
        { opener: { seq: 1, cat: 'user', text: 'Open the turn' }, hiddenInputs: 2 },
      ),
      seq => (seq === 2 ? conv : undefined),
      kit.t,
    )
    assert.equal(lines.length, 6)
    assert.equal(lines[0].tag, kit.t('brief.turn'))
    assert.equal(lines[0].text, 'Open the turn')
    assert.equal(lines[0].color, CAT_COLOR.user)
    assert.equal(lines[1].text, 'src/a.ts')
    assert.equal(lines[1].tag, 'read')
    const injectTag = lines[2].tag
    assert.ok(injectTag !== undefined && injectTag !== '')
    assert.equal(lines[2].text, 'Injected note')
    assert.equal(lines[3].text, 'ponytail-gain')
    assert.equal(lines[3].tag, 'skill')
    assert.equal(lines[4].text, 'src/a.ts')
    assert.equal(lines[4].tag, undefined)
    assert.equal(lines[4].more, kit.t('brief.more', { n: 2 }))
    assert.equal(lines[5].tag, kit.t('brief.call'))
    assert.equal(lines[5].text, 'read › edit')
    assert.equal(lines[5].color, CAT_COLOR.assistant)
    assert.equal(lines[5].wrap, true)
  })

  test('splits the response into thinking, reply, and calls from the conversation node', () => {
    const assistant: ConversationNodeLike = {
      kind: 'assistant',
      seq: 3,
      blocks: [
        { kind: 'reasoning', text: '  Think\nabout the  patch ' },
        { kind: 'text', text: 'Applied the full paragraph' },
        { kind: 'tool-call', name: 'read', argsRaw: '{"file_path":"src/a.ts"}' },
        { kind: 'tool-call', name: 'apply_patch' },
        { kind: 'tool-call', argsRaw: '{}' },
        { kind: 'text', text: 42 },
        null,
        'junk',
      ],
    }
    const lines = briefTipRowsOf(rowOf({ seq: 3, cat: 'assistant', text: 'Applied it', tag: 'read › apply_patch' }), seq => (seq === 3 ? assistant : undefined), kit.t)
    assert.deepEqual(
      lines.map(line => line.tag),
      [kit.t('brief.think'), kit.t('brief.reply'), kit.t('brief.call')],
    )
    assert.deepEqual(
      lines.map(line => line.text),
      ['Think about the patch', 'Applied the full paragraph', 'read · src/a.ts › apply_patch'],
    )
    for (const line of lines) {
      assert.equal(line.color, CAT_COLOR.assistant)
      assert.equal(line.wrap, true)
    }
  })

  test('tool inputs and calls display workspace-rooted paths relative to the workspace', () => {
    const ws = 'C:\\Users\\Administrator\\dev\\dsh-context'
    const convs: Record<number, ConversationNodeLike> = {
      2: { kind: 'tool-result', seq: 2, call: { name: 'read', argsRaw: JSON.stringify({ file_path: `${ws}\\src\\a.ts` }) } },
      4: { kind: 'tool-result', seq: 4, call: { name: 'grep', argsRaw: JSON.stringify({ path: `${ws}\\.tmp\\run.jsonl` }) } },
      3: {
        kind: 'assistant',
        seq: 3,
        blocks: [
          { kind: 'tool-call', name: 'grep', argsRaw: JSON.stringify({ path: `${ws}\\.tmp\\run.jsonl` }) },
          { kind: 'tool-call', name: 'read', argsRaw: JSON.stringify({ file_path: `${ws}\\src\\a.ts` }) },
        ],
      },
    }
    const lines = briefTipRowsOf(
      rowOf({ seq: 3, cat: 'assistant', tag: 'grep › read' }, [
        { seq: 2, cat: 'tool', tag: 'read' },
        { seq: 4, cat: 'tool', tag: 'grep' },
      ]),
      seq => convs[seq],
      kit.t,
      ws,
    )
    assert.deepEqual(
      lines.map(line => line.tag),
      ['read', 'grep', kit.t('brief.call')],
    )
    assert.deepEqual(
      lines.map(line => line.text),
      ['src\\a.ts', '.tmp\\run.jsonl', 'grep · .tmp\\run.jsonl › read · src\\a.ts'],
    )
  })

  test('falls back to the facts reply and calls without a node and reads a blockless node body', () => {
    const facts = { seq: 3, cat: 'assistant' as const, text: 'Done', tag: 'read › edit' }
    const absent = briefTipRowsOf(rowOf(facts), () => {}, kit.t)
    assert.deepEqual(
      absent.map(line => line.tag),
      [kit.t('brief.reply'), kit.t('brief.call')],
    )
    assert.deepEqual(
      absent.map(line => line.text),
      ['Done', 'read › edit'],
    )
    const blockless: ConversationNodeLike = { kind: 'assistant', seq: 3, content: [{ type: 'text', text: 'legacy' }] }
    const legacy = briefTipRowsOf(rowOf({ seq: 3, cat: 'assistant', tag: 'write' }), () => blockless, kit.t)
    assert.deepEqual(
      legacy.map(line => line.tag),
      [kit.t('brief.reply'), kit.t('brief.call')],
    )
    assert.deepEqual(
      legacy.map(line => line.text),
      ['legacy', 'write'],
    )
  })

  test('clips the thinking preview and drops a blank one', () => {
    const assistant = (text: string): ConversationNodeLike => ({ kind: 'assistant', seq: 3, blocks: [{ kind: 'reasoning', text }] })
    const response = { seq: 3, cat: 'assistant' as const, tag: 'read' }
    const clipped = briefTipRowsOf(rowOf(response), () => assistant('x'.repeat(300)), kit.t)
    assert.equal(clipped[0].tag, kit.t('brief.think'))
    assert.equal(clipped[0].text, `${'x'.repeat(240)}…`)
    assert.equal(clipped[1].text, 'read')
    const trimmed = briefTipRowsOf(rowOf(response), () => assistant(`${'y'.repeat(239)} tail`), kit.t)
    assert.equal(trimmed[0].text, `${'y'.repeat(239)}…`)
    const emoji = briefTipRowsOf(rowOf(response), () => assistant(`${'x'.repeat(239)}😀 tail`), kit.t)
    assert.equal(emoji[0].text, `${'x'.repeat(239)}…`)
    const blank = briefTipRowsOf(rowOf(response), () => assistant(' \n '), kit.t)
    assert.deepEqual(
      blank.map(line => line.tag),
      [kit.t('brief.call')],
    )
  })

  test('drops empty opener, input, and reply parts', () => {
    const lines = briefTipRowsOf(rowOf({ seq: 3, cat: 'assistant' }, [{ seq: 2, cat: 'tool', tag: '' }], { opener: { seq: 1, cat: 'user', text: '' } }), () => {}, kit.t)
    assert.deepEqual(lines, [])
    const empty = briefTipRowsOf({ seq: 4, inputs: [] }, () => {}, kit.t)
    assert.deepEqual(empty, [])
  })
})
