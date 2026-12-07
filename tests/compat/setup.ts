import { afterEach, beforeEach, vi } from 'vitest'
import { DEFAULT_RECOM } from '../../src/shared/recoms'

const realFetch = globalThis.fetch

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/data/recoms.json')) {
      return new Response(JSON.stringify([DEFAULT_RECOM]), {
        headers: { 'content-type': 'application/json' },
      })
    }
    return realFetch(input, init)
  })
})

afterEach(() => { vi.unstubAllGlobals() })
