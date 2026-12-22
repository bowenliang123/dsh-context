// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import type { FetchMissState } from '../../../src/client/components/fetchOnMiss'
import { useFetchManyOnMiss } from '../../../src/client/components/useFetchManyOnMiss'
import { click, mount, query, until } from '../helpers/kit'

interface Snapshot {
  values: Map<number, string>
  state: FetchMissState
  retry: () => void
}

interface HarnessProps {
  keys: number[]
  fetcher?: (key: number) => Promise<string | null>
  scope?: string
  on: (value: Snapshot) => void
}

function Harness(props: HarnessProps) {
  const value = useFetchManyOnMiss(props.keys, props.fetcher, 'test fetch failed', props.scope)
  props.on(value)
  return h('button', { type: 'button', onClick: value.retry }, 'retry')
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useFetchManyOnMiss', () => {
  test('keeps partial absence visible and retries only missing keys', async () => {
    let current: Snapshot | undefined
    const on = (value: Snapshot) => {
      current = value
    }
    const fetcher = vi
      .fn()
      .mockImplementationOnce(() => Promise.resolve(null))
      .mockImplementationOnce(() => Promise.resolve('two'))
      .mockImplementationOnce(() => Promise.resolve('one'))
    const m = await mount(h(Harness, { keys: [1, 2], fetcher, on }))
    await until(() => current?.values.size === 1, 'successful value is stored')
    assert.equal(current?.state, 'absent')
    await click(query(m.container, 'button'))
    await until(() => current?.values.size === 2, 'missing value is retried')
    assert.equal(current?.state, 'idle')
    assert.deepEqual(
      fetcher.mock.calls.map(call => call[0] as number),
      [1, 2, 1],
    )
    await m.unmount()
  })

  test('retries a failed key without refetching earlier successes', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let current: Snapshot | undefined
    const on = (value: Snapshot) => {
      current = value
    }
    const second = vi.fn().mockRejectedValueOnce(new Error('missing')).mockRejectedValueOnce(new Error('missing again')).mockResolvedValue('two')
    const fetcher = vi.fn((key: number) => (key === 1 ? Promise.resolve('one') : (second() as Promise<string>)))
    const m = await mount(h(Harness, { keys: [1, 2], fetcher, on }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    assert.equal(current?.values.size, 2)
    assert.equal(fetcher.mock.calls.filter(call => call[0] === 1).length, 1)
    assert.equal(fetcher.mock.calls.filter(call => call[0] === 2).length, 3)
    assert.equal(current?.state, 'idle')
    await m.unmount()
  })

  test('reports permanent failure and allows an explicit retry', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let current: Snapshot | undefined
    const on = (value: Snapshot) => {
      current = value
    }
    const fetcher = vi.fn(() => Promise.reject(new Error('offline')))
    const m = await mount(h(Harness, { keys: [1], fetcher, on }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000)
    })
    assert.equal(current?.state, 'failed')
    assert.equal(fetcher.mock.calls.length, 4)
    await click(query(m.container, 'button'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    assert.equal(fetcher.mock.calls.length, 5)
    await m.unmount()
  })

  test('cancels stale reads when the scope changes', async () => {
    let current: Snapshot | undefined
    const on = (value: Snapshot) => {
      current = value
    }
    const first = deferred<string>()
    const second = deferred<string>()
    const m = await mount(h(Harness, { keys: [1], fetcher: () => first.promise, scope: 'a', on }))
    await m.update(h(Harness, { keys: [1], fetcher: () => second.promise, scope: 'b', on }))
    first.resolve('stale')
    await act(async () => {})
    assert.equal(current?.values.has(1), false)
    second.resolve('current')
    await until(() => current?.values.get(1) === 'current', 'new scope value is stored')
    await m.unmount()
  })

  test('retains every required key while trimming older cached entries', async () => {
    let current: Snapshot | undefined
    const on = (value: Snapshot) => {
      current = value
    }
    const fetcher = vi.fn((key: number) => Promise.resolve(String(key)))
    const m = await mount(h(Harness, { keys: [], on }))
    assert.equal(current?.state, 'idle')
    const keys = Array.from({ length: 33 }, (_, index) => index + 1)
    await m.update(h(Harness, { keys, fetcher, on }))
    await until(() => current?.values.size === 33, 'all required values are retained')
    await m.update(h(Harness, { keys: [33, 34], fetcher, on }))
    await until(() => current?.values.has(34) === true, 'new key is loaded')
    assert.equal(current?.values.size, 32)
    assert.equal(current?.values.has(1), false)
    assert.equal(current?.values.has(33), true)
    assert.equal(current?.values.has(34), true)
    await m.update(h(Harness, { keys: [], fetcher, on }))
    assert.equal(current?.values.size, 32)
    assert.equal(current?.state, 'idle')
    await m.unmount()
  })

  test('expires retained prompt content and refreshes the active keys', async () => {
    vi.useFakeTimers()
    let current: Snapshot | undefined
    const on = (value: Snapshot) => {
      current = value
    }
    const fetcher = vi.fn((key: number) => Promise.resolve(String(key)))
    const m = await mount(h(Harness, { keys: [1], fetcher, on }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    assert.equal(fetcher.mock.calls.length, 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    assert.equal(fetcher.mock.calls.length, 2)
    assert.equal(current?.values.get(1), '1')
    await m.unmount()
  })
})
