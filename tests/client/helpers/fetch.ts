import { vi } from 'vitest'

export interface FetchCall {
  url: string
  method: string | undefined
  raw: string | undefined
  body: Record<string, unknown>
  signal?: AbortSignal
}

export function isWatchUrl(input: unknown): boolean {
  return String(input).endsWith('api/dsh-context/watch')
}

type FetchHandler = (call: FetchCall, index: number) => unknown

interface JsonReply<T = unknown> {
  ok: boolean
  status: number
  json(): Promise<T>
}

export function jsonReply<T>(envelope: T, status = 200): JsonReply<T> {
  return { ok: status === 200, status, json: async () => envelope }
}

export function valueReply<T>(value: T): JsonReply<{ ok: true; value: T }> {
  return jsonReply({ ok: true, value })
}

export function failureReply(status: number, body: unknown = null): JsonReply {
  return { ok: false, status, json: async () => body }
}

export function stubFetch(handler: FetchHandler): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', async (input: unknown, init?: { body?: string; method?: string; signal?: AbortSignal }) => {
    const raw = init?.body
    const call: FetchCall = {
      url: String(input),
      method: init?.method,
      raw,
      body: raw === undefined ? {} : (JSON.parse(raw) as Record<string, unknown>),
      ...(init?.signal === undefined ? {} : { signal: init.signal }),
    }
    calls.push(call)
    return handler(call, calls.length - 1)
  })
  return calls
}
