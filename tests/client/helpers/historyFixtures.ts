import assert from 'node:assert/strict'
import {vi} from 'vitest'
import {DetailStore, type FactPart, type HistoryCursor, type HistoryFetcher} from '../../../src/client/timelineSource'
import type {ContextEventRecord, FileOpRecord, HistoryPage, HistoryPart, HistoryRow, RequestRecord, SurfaceNode} from '../../../src/shared/types'
import {head, T0} from './factsFixtures'

export async function untilCondition(fn: () => boolean, message: string): Promise<void> {
  const deadline = performance.now() + 8_000
  while (!fn()) {
    if (performance.now() >= deadline) assert.fail(message)
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}

export async function advanceUntil(fn: () => boolean, message: string): Promise<void> {
  for (let i = 0; i < 500 && !fn(); i++) await vi.advanceTimersByTimeAsync(100)
  assert.ok(fn(), message)
}

export function request(seq: number): RequestRecord {
  return {seq, time: T0 + seq, turn: 1, step: seq, system: 1, tools: 2, user: 3, inject: 0, assistant: 4, tool: 5, total: 15}
}

export function pageOf(part: HistoryPart, rows: HistoryRow[], rev = 1): HistoryPage {
  return {rev, live: true, part, rows, first: 0, last: rows.length - 1, total: rows.length, atStart: true, atEnd: true}
}

export function node(seq: number): SurfaceNode {
  return {seq, cat: 'user', tokens: seq}
}

export function fileOp(seq: number, path: string): FileOpRecord {
  return {seq, path, kind: 'read', tool: 'read', err: false, added: 0, removed: 0}
}

export function injectEvent(seq: number, over: Partial<ContextEventRecord> = {}): ContextEventRecord {
  return {seq, time: T0, kind: 'inject', form: 'context', ...over}
}

type HistorySource = HistoryRow[] | ((rev: number, cursor: HistoryCursor | undefined) => HistoryPage | HistoryRow[] | null | Promise<HistoryPage | HistoryRow[] | null>)

export function historyPagesOf(sources: Partial<Record<HistoryPart, HistorySource>>, revOf: () => number = () => 1): HistoryFetcher {
  return async (part, cursor) => {
    const rev = revOf()
    const source = sources[part]
    if (source === undefined) return pageOf(part, [], rev)
    if (Array.isArray(source)) return pageOf(part, source, rev)
    const result = await source(rev, cursor)
    if (result === null) return null
    return Array.isArray(result) ? pageOf(part, result, rev) : result
  }
}

interface HistoryStoreOptions {
  rev?: () => number
  core?: () => unknown
  part?: (part: FactPart, window: unknown) => unknown
  delay?: number
}

export function historyStoreOf(pages: HistoryFetcher, options: HistoryStoreOptions = {}): DetailStore {
  const revOf = options.rev ?? (() => 1)
  const coreRead =
    options.core ??
    (() => {
      const rev = revOf()
      return {rev, live: true, parts: {head: head(rev), series: [request(rev)]}}
    })
  return new DetailStore(
    {core: async () => coreRead() as never, part: async (part: FactPart, window: unknown) => (options.part === undefined ? null : await options.part(part, window)) as never, history: pages},
    options.delay ?? 0,
  )
}
