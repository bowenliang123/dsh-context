import { useEffect, useState } from 'react'
import { retentionOf } from '../retention'
import type { FetchMissState } from './fetchOnMiss'

interface MissStore<T> {
  scope: string
  fetcher: ((key: number) => Promise<T | null>) | undefined
  values: Map<number, T>
  state: FetchMissState
}

const RETRY_LIMIT = 3
const RETRY_MS = 1000

function trimValues<T>(values: Map<number, T>, required: readonly number[]): void {
  const keep = new Set(required)
  for (const key of values.keys()) {
    if (values.size <= retentionOf('contentMissValues').maxEntries) return
    if (!keep.has(key)) values.delete(key)
  }
}

export function useFetchManyOnMiss<T>(
  keys: readonly number[],
  fetcher: ((key: number) => Promise<T | null>) | undefined,
  warn: string,
  scope?: string,
): { values: Map<number, T>; state: FetchMissState; retry: () => void } {
  const scopeKey = scope ?? ''
  const signature = keys.join(',')
  const [store, setStore] = useState<MissStore<T>>(() => ({ scope: scopeKey, fetcher, values: new Map(), state: 'idle' }))
  if (store.scope !== scopeKey || store.fetcher !== fetcher) setStore({ scope: scopeKey, fetcher, values: new Map(), state: 'idle' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setStore(prev => {
      const values = new Map(prev.values)
      trimValues(values, keys)
      return values.size === prev.values.size ? prev : { ...prev, values }
    })
  }, [scopeKey, signature])
  useEffect(() => {
    const ttl = retentionOf('contentMissValues').ttlMs as number
    const timer = setTimeout(() => {
      setStore(prev => ({ ...prev, values: new Map(), state: 'idle' }))
      setAttempt(current => current + 1)
    }, ttl)
    return () => {
      clearTimeout(timer)
    }
  }, [scopeKey, signature, attempt])
  useEffect(() => {
    if (fetcher === undefined || keys.length === 0) return
    const missing = keys.filter(key => !store.values.has(key))

    if (missing.length === 0) return
    let live = true
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const completed = new Set<number>()
    const absent = new Set<number>()
    const read = async (): Promise<void> => {
      setStore(prev => ({ ...prev, state: 'loading' }))
      for (const key of missing) {
        if (completed.has(key)) continue
        try {
          const value = await fetcher(key)
          if (!live) return
          completed.add(key)
          if (value === null) {
            absent.add(key)
            setStore(prev => ({ ...prev, state: 'absent' }))
            continue
          }
          absent.delete(key)
          setStore(prev => {
            const values = new Map(prev.values)
            values.set(key, value)
            trimValues(values, keys)
            return { ...prev, values, state: absent.size > 0 ? 'absent' : 'idle' }
          })
        } catch (error: unknown) {
          if (!live) return
          console.warn(warn, error)
          failures++
          if (failures > RETRY_LIMIT) {
            setStore(prev => ({ ...prev, state: 'failed' }))
            return
          }
          timer = setTimeout(
            () => {
              void read()
            },
            RETRY_MS * 2 ** (failures - 1),
          )
          return
        }
      }
    }
    void read()
    return () => {
      live = false
      if (timer !== null) clearTimeout(timer)
    }
  }, [fetcher, scopeKey, signature, attempt])
  return {
    values: store.values,
    state: store.state,
    retry: () => {
      setStore(prev => ({ ...prev, state: 'loading' }))
      setAttempt(current => current + 1)
    },
  }
}
