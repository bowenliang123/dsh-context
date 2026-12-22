// @vitest-environment jsdom

import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { resetShadowWatches } from '../../../src/client/shadowWatch'
import { isWatchUrl, stubFetch, valueReply } from '../helpers/fetch'
import { TestClientCtx } from '../helpers/harness'
import { mount } from '../helpers/kit'
import { head, projectionsOf, request, section } from './contextPanelHarness'

interface FakeObserverRecord {
  cb: IntersectionObserverCallback
  targets: Element[]
  disconnected: number
  instance: IntersectionObserver
}

describe('ContextSection visibility gating', () => {
  afterEach(() => {
    resetShadowWatches()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function stubIo(): FakeObserverRecord[] {
    const records: FakeObserverRecord[] = []
    class FakeIO {
      constructor(cb: IntersectionObserverCallback) {
        const rec: FakeObserverRecord = { cb, targets: [], disconnected: 0, instance: this as unknown as IntersectionObserver }
        records.push(rec)
      }
      observe(el: Element): void {
        for (const rec of records) if (rec.instance === (this as unknown as IntersectionObserver)) rec.targets.push(el)
      }
      unobserve(): void {}
      disconnect(): void {
        for (const rec of records) if (rec.instance === (this as unknown as IntersectionObserver)) rec.disconnected++
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeIO)
    return records
  }

  function stubPanelFetch(): { watchCount: () => number; recentCount: () => number } {
    let watches = 0
    let recent = 0
    stubFetch(call => {
      if (isWatchUrl(call.url)) {
        watches++
        return valueReply(null)
      }
      if (Array.isArray(call.body.parts) && (call.body.parts as string[]).includes('recent')) {
        recent++
        return valueReply({ rev: 1, live: true, parts: { recent: { requests: [request(5)], events: [] } } })
      }
      return valueReply(null)
    })
    return { watchCount: () => watches, recentCount: () => recent }
  }

  test('pauses recent watch and recent reads while offscreen or hidden and resumes when visible', async () => {
    vi.useFakeTimers()
    const observers = stubIo()
    const counts = stubPanelFetch()
    const slim = head({ requests: [], last: { seq: 5, total: 1200 } })
    const Section = section(new TestClientCtx())
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slim) }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })

    const rec = observers.find(o => o.targets.some(el => el.getAttribute('data-lc-panel-context') !== null))
    assert.ok(rec !== undefined, 'the section root is observed for visibility')
    const sectionEl = m.container.querySelector('[data-lc-panel-context]') as Element
    assert.ok(rec.targets.includes(sectionEl))

    await act(async () => {
      rec.cb([{ isIntersecting: false } as IntersectionObserverEntry], rec.instance)
      await vi.advanceTimersByTimeAsync(0)
    })
    const watchesAtHide = counts.watchCount()
    const recentAtHide = counts.recentCount()
    assert.ok(watchesAtHide > 0 && recentAtHide > 0, 'initially visible section did read and watch')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    assert.equal(counts.watchCount(), watchesAtHide, 'hidden section stops 10s recent watch beats')
    assert.equal(counts.recentCount(), recentAtHide, 'hidden section stops recent facts reads')

    await act(async () => {
      rec.cb([{ isIntersecting: true } as IntersectionObserverEntry], rec.instance)
      await vi.advanceTimersByTimeAsync(0)
    })
    assert.ok(counts.watchCount() > watchesAtHide, 'becoming visible immediately re-beats recent watch')
    assert.ok(counts.recentCount() > recentAtHide, 'becoming visible reloads recent facts')

    await m.unmount()
    assert.ok(rec.disconnected > 0, 'unmount disconnects the visibility observer')
  })

  test('attaches the observer when root mounts after a null-data render and uses the latest batched entry', async () => {
    vi.useFakeTimers()
    const observers = stubIo()
    const counts = stubPanelFetch()
    const slim = head({ requests: [], last: { seq: 5, total: 1200 } })
    const Section = section(new TestClientCtx())
    const m = await mount(h(Section, { sessionId: 's1', useProjection: () => null }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    const findSectionObserver = (): FakeObserverRecord | undefined => observers.find(o => o.targets.some(el => el.getAttribute('data-lc-panel-context') !== null))
    assert.equal(findSectionObserver(), undefined, 'no root exists yet on a null projection')

    await m.update(h(Section, { sessionId: 's1', useProjection: projectionsOf(slim) }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    const rec = findSectionObserver()
    assert.ok(rec !== undefined, 'observer attaches once the section root renders later')

    await act(async () => {
      rec.cb([{ isIntersecting: false } as IntersectionObserverEntry], rec.instance)
      await vi.advanceTimersByTimeAsync(0)
    })
    const atHide = counts.watchCount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    assert.equal(counts.watchCount(), atHide, 'late-bound root stops watch beats when hidden')

    await act(async () => {
      rec.cb([{ isIntersecting: false } as IntersectionObserverEntry, { isIntersecting: true } as IntersectionObserverEntry], rec.instance)
      await vi.advanceTimersByTimeAsync(0)
    })
    const afterResumeBatch = counts.watchCount()
    assert.ok(afterResumeBatch > atHide, 'a [false, true] batch ending intersecting resumes watch immediately')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    assert.ok(counts.watchCount() > afterResumeBatch, 'resumed watch keeps beating')

    await act(async () => {
      rec.cb([{ isIntersecting: true } as IntersectionObserverEntry, { isIntersecting: false } as IntersectionObserverEntry], rec.instance)
      await vi.advanceTimersByTimeAsync(0)
    })
    const afterHideBatch = counts.watchCount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    assert.equal(counts.watchCount(), afterHideBatch, 'a [true, false] batch ending hidden pauses watch')
    await m.unmount()
  })

  test('keeps watching and reading recent facts when IntersectionObserver is unavailable', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('IntersectionObserver', undefined)
    const counts = stubPanelFetch()
    const slim = head({ requests: [], last: { seq: 5, total: 1200 } })
    const Section = section(new TestClientCtx())
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(slim) }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    assert.ok(counts.watchCount() > 0)
    assert.ok(counts.recentCount() > 0)
    await m.unmount()
  })
})
