// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {createElement as h} from 'react'
import {afterEach, describe, test, vi} from 'vitest'
import {SHADOW_WATCH_HEARTBEAT_MS, resetShadowWatches, useShadowWatch, watchShadowSession, type ShadowWatchKind} from '../../src/client/shadowWatch'
import {valueReply, stubFetch} from './helpers/fetch'
import {mount} from './helpers/kit'

const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0)
}

afterEach(() => {
  resetShadowWatches()
  document.dispatchEvent(new Event('visibilitychange'))
  Reflect.deleteProperty(document, 'visibilityState')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('shadow watch', () => {
  test('coalesces subscribers into one heartbeat and releases the session after the last one', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => valueReply(null))
    const releaseDetail = watchShadowSession('s1', 'detail')
    await flush()
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.url, 'api/dsh-context/watch')
    assert.deepEqual(calls[0]?.body, {sessionId: 's1', detail: true, recent: false})

    const releaseDetailAgain = watchShadowSession('s1', 'detail')
    await flush()
    assert.equal(calls.length, 1, 'a duplicate target shares the active lease')
    const releaseRecent = watchShadowSession('s1', 'recent')
    await flush()
    assert.equal(calls.length, 2, 'a newly added target gets an immediate coalesced beat')
    assert.deepEqual(calls[1]?.body, {sessionId: 's1', detail: true, recent: true})
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS)
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[2]?.body, {sessionId: 's1', detail: true, recent: true})

    releaseRecent()
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS)
    assert.equal(calls.length, 4)
    assert.deepEqual(calls[3]?.body, {sessionId: 's1', detail: true, recent: false})

    const releaseRecentAgain = watchShadowSession('s1', 'recent')
    await flush()
    assert.equal(calls.length, 5)
    releaseDetailAgain()
    releaseDetail()
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS)
    assert.equal(calls.length, 6)
    assert.deepEqual(calls[5]?.body, {sessionId: 's1', detail: false, recent: true})

    releaseRecentAgain()
    releaseRecentAgain()
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS * 2)
    assert.equal(calls.length, 6, 'the last release clears the timer')
  })

  test('empty sessions, stale cleanup handles, and reset clean up without beat traffic', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => valueReply(null))
    const noop = watchShadowSession('', 'detail')
    noop()
    const releaseStale = watchShadowSession('stale', 'detail')
    await flush()
    assert.equal(calls.length, 1)
    resetShadowWatches()
    releaseStale()
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS * 2)
    assert.equal(calls.length, 1)
    resetShadowWatches()
  })

  test('visibility hides and resumes the heartbeat, with duplicate transitions tolerated', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => valueReply(null))
    const visibility = {value: 'hidden'}
    Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => visibility.value})
    const release = watchShadowSession('s2', 'recent')
    await flush()
    assert.equal(calls.length, 0, 'a hidden consumer stays quiet')
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    assert.equal(calls.length, 0)

    visibility.value = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0]?.body, {sessionId: 's2', detail: false, recent: true})
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    assert.equal(calls.length, 2, 'a visible transition beats even when the timer already runs')

    visibility.value = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS * 2)
    assert.equal(calls.length, 2)

    visibility.value = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    assert.equal(calls.length, 3)
    visibility.value = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    release()
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS * 2)
    assert.equal(calls.length, 3)
  })

  test('the hook watches a string session and clears on empty or unmounted sessions', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => valueReply(null))
    function Watch(props: {id: string; kind: ShadowWatchKind}) {
      useShadowWatch(props.id, props.kind)
      return null
    }
    const m = await mount(h(Watch, {id: '', kind: 'detail'}))
    await flush()
    assert.equal(calls.length, 0)
    await m.update(h(Watch, {id: 'hook-s1', kind: 'detail'}))
    await flush()
    assert.equal(calls.length, 1)
    await m.update(h(Watch, {id: '', kind: 'detail'}))
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS * 2)
    assert.equal(calls.length, 1)
    await m.update(h(Watch, {id: 'hook-s2', kind: 'recent'}))
    await flush()
    assert.equal(calls.length, 2)
    await m.unmount()
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS * 2)
    assert.equal(calls.length, 2)
  })

  test('a remounted consumer beats immediately to renew an aged lease', async () => {
    vi.useFakeTimers()
    const calls = stubFetch(() => valueReply(null))
    const releaseFirst = watchShadowSession('aged', 'detail')
    await flush()
    assert.equal(calls.length, 1)
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS)
    assert.equal(calls.length, 2)
    releaseFirst()
    const releaseSecond = watchShadowSession('aged', 'detail')
    await flush()
    assert.equal(calls.length, 3, 're-entry renews before the next periodic beat')
    releaseSecond()
  })

  test('cancels every heartbeat response body across initial, interval, and visibility beats', async () => {
    vi.useFakeTimers()
    let cancelled = 0
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"ok":true,"value":null}'))
            },
            cancel() {
              cancelled += 1
            },
          }),
          {status: 200, headers: {'content-type': 'application/json'}},
        ),
    )
    const release = watchShadowSession('s-cancel', 'detail')
    await flush()
    assert.equal(cancelled, 1, 'initial beat cancels its body')
    await vi.advanceTimersByTimeAsync(SHADOW_WATCH_HEARTBEAT_MS)
    assert.equal(cancelled, 2, 'interval beat cancels its body')
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    assert.equal(cancelled, 3, 'visibility beat cancels its body')
    release()
  })
})
