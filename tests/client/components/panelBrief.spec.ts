import { act, createElement as h, type ReactElement } from 'react'
import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import { makeKit, mount, query, text, until } from '../helpers/kit'
import { readPanelBriefs } from '../../../src/client/panelSeries'
import { briefTipRowsOf, usePanelBrief } from '../../../src/client/components/panelBrief'
import { CAT_COLOR } from '../../../src/client/categories'
import type { BriefRowFacts } from '../../../src/shared/brief'
import type { ConversationNodeLike } from '../../../src/client/seats'

vi.mock('../../../src/client/panelSeries', () => ({ readPanelBriefs: vi.fn() }))

const readBriefs = vi.mocked(readPanelBriefs)

afterEach(() => { vi.resetAllMocks() })

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function Harness(props: { sessionId: string; headSeq: number | null; wantedSeq: number | null }): ReactElement {
  const state = usePanelBrief(props.sessionId, props.headSeq, props.wantedSeq)
  return h('div', {},
    h('span', { className: 'brief-row' }, state.row === null ? 'none' : String(state.row.seq)),
    h('span', { className: 'brief-loading' }, state.loading ? 'loading' : 'idle'),
  )
}

const rowState = (container: HTMLElement): string => text(query(container, '.brief-row'))
const loadingState = (container: HTMLElement): string => text(query(container, '.brief-loading'))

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
    await act(async () => { pending.resolve([{ seq: 3, inputs: [] }]) })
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
    await act(async () => { pending.resolve([{ seq: 3, inputs: [] }]) })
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
    await act(async () => { pending.resolve([]) })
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
    await act(async () => { pending.resolve([{ seq: 3, inputs: [] }]) })
  })
})

describe('briefTipRowsOf', () => {
  const kit = makeKit('en')
  const conv: ConversationNodeLike = {
    kind: 'tool-result',
    seq: 2,
    call: { name: 'read', argsRaw: '{"file_path":"src/a.ts"}' },
  }

  test('maps the opener, category items, reply, and hidden count', () => {
    const lines = briefTipRowsOf({
      seq: 3,
      opener: { seq: 1, cat: 'user', text: 'Open the turn' },
      inputs: [
        { seq: 2, cat: 'tool', tag: 'read', err: true },
        { seq: 2, cat: 'inject', form: 'notice', text: 'Injected note' },
        { seq: 2, cat: 'skill', text: 'Skill text' },
        { seq: 2, cat: 'skill' },
        { seq: 9, cat: 'skill' },
      ],
      hiddenInputs: 2,
      response: { seq: 3, cat: 'assistant', tag: 'read › edit' },
    }, seq => seq === 2 ? conv : undefined, kit.t)
    assert.equal(lines.length, 6)
    assert.equal(lines[0].tag, kit.t('brief.turn'))
    assert.equal(lines[0].text, 'Open the turn')
    assert.equal(lines[0].color, CAT_COLOR.user)
    assert.equal(lines[1].text, 'src/a.ts')
    assert.equal(lines[1].tag, 'read')
    const injectTag = lines[2].tag
    assert.ok(injectTag !== undefined && injectTag !== '')
    assert.equal(lines[2].text, 'Injected note')
    assert.equal(lines[3].text, 'Skill text')
    assert.equal(lines[3].tag, undefined)
    assert.equal(lines[4].text, 'src/a.ts')
    assert.equal(lines[4].tag, undefined)
    assert.equal(lines[4].more, kit.t('brief.more', { n: 2 }))
    assert.equal(lines[5].tag, kit.t('brief.reply'))
    assert.equal(lines[5].text, 'read › edit')
    assert.equal(lines[5].color, CAT_COLOR.assistant)
  })

  test('drops empty opener, input, and reply parts', () => {
    const lines = briefTipRowsOf({
      seq: 3,
      opener: { seq: 1, cat: 'user', text: '' },
      inputs: [{ seq: 2, cat: 'tool', tag: '' }],
      response: { seq: 3, cat: 'assistant' },
    }, () => undefined, kit.t)
    assert.deepEqual(lines, [])
    const empty = briefTipRowsOf({ seq: 4, inputs: [] }, () => undefined, kit.t)
    assert.deepEqual(empty, [])
  })
})
