// @vitest-environment jsdom

import assert from 'node:assert/strict'
import { createElement as h, type ReactElement } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { useBrowserDelta, type BrowserDeltaInput, type BrowserDelta } from '../../src/client/components/useBrowserDelta'
import type { Assembled } from '../../src/shared/assemble'
import type { ContextDelta } from '../../src/shared/delta'
import { flush, mount } from './helpers/kit'

const LOCAL_VIEW = { live: true, header: null, system: null, systems: [], nodes: [], missingLive: 0, approximate: false } as unknown as Assembled
const PREV_VIEW = { live: false, header: null, system: null, systems: [], nodes: [], missingLive: 0, approximate: false } as unknown as Assembled

describe('useBrowserDelta transport lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('aborts superseded and unmounted remote delta reads while ignoring late settlements', async () => {
    const signals: (AbortSignal | undefined)[] = []
    const resolvers: ((value: ContextDelta | null) => void)[] = []
    const input: BrowserDeltaInput = {
      fetchDelta: (_seq, _baseSeq, signal) => {
        signals.push(signal)
        return new Promise<ContextDelta | null>(resolve => {
          resolvers.push(resolve)
        })
      },
      seq: null,
      baseSeq: 10,
      session: 's1',
      revision: 1,
      localView: LOCAL_VIEW,
      prevView: PREV_VIEW,
      localDiff: { marker: 'local' } as never,
    }
    const box: { latest: BrowserDelta | null } = { latest: null }
    function Probe(props: { revision: number }): ReactElement {
      box.latest = useBrowserDelta({ ...input, revision: props.revision })
      return h('span', null, box.latest.pending ? 'pending' : 'idle')
    }
    const m = await mount(h(Probe, { revision: 1 }))
    await flush()
    assert.equal(signals.length, 1)
    assert.equal(signals[0]?.aborted, false)
    assert.equal(box.latest?.diff, null, 'an unsettled remote read holds local fallback pending rather than flashing')

    await m.update(h(Probe, { revision: 2 }))
    await flush()
    assert.equal(signals.length, 2)
    assert.equal(signals[0]?.aborted, true, 'the superseded HTTP read is aborted, not left downloading')
    assert.equal(signals[1]?.aborted, false)

    resolvers[0]?.(null)
    await flush()
    assert.equal(box.latest?.pending, true, 'a late settlement from an aborted read never overwrites the current read')

    await m.unmount()
    assert.equal(signals[1]?.aborted, true, 'unmount aborts the active HTTP read')
  })

  test('null boundaries keep noFetch local fallback without calling fetchDelta', async () => {
    let calls = 0
    const localDiff = { marker: 'local-diff' } as never
    const fetchDelta = (): Promise<ContextDelta | null> => {
      calls++
      return Promise.resolve(null)
    }
    const box: { latest: BrowserDelta | null } = { latest: null }
    function Probe(): ReactElement {
      box.latest = useBrowserDelta({ fetchDelta, seq: null, baseSeq: null, session: 's1', revision: 3, localView: LOCAL_VIEW, prevView: PREV_VIEW, localDiff })
      return h('span')
    }
    const m = await mount(h(Probe))
    await flush()
    assert.equal(calls, 0)
    assert.equal(box.latest?.diff, localDiff)
    assert.equal(box.latest?.pending, false)
    await m.unmount()
  })
})
