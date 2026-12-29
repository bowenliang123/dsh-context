import {addSafeCount, ownGet} from '../shared/decode'
import type {SurfaceNode, SurfaceSubTool} from '../shared/types'
import {TALLY_NAME_CHARS_MAX, TALLY_NAMES_MAX, type TimelineState} from './foldState'

export interface PendingSubTally {
  total: number
  err: number
  items: SurfaceSubTool[]
  names: string[]
}

const PENDING_SUB_ROOTS_MAX = 256
const SUB_ITEMS_MAX = 12

function compareSubItems(a: SurfaceSubTool, b: SurfaceSubTool): number {
  return b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

export function noteSubToolSettle(st: TimelineState, rootKey: string, name: string, isError: boolean): void {
  if (rootKey === '__proto__') return
  const key = name.length > TALLY_NAME_CHARS_MAX ? name.slice(0, TALLY_NAME_CHARS_MAX) : name
  const prev = ownGet(st.pendingSubTallies, rootKey)
  const prevItems = prev?.items ?? []
  const existing = prevItems.find(item => item.name === key)
  const nextItem: SurfaceSubTool = {name: key, count: addSafeCount(existing?.count ?? 0, 1)}
  const baseItems = existing !== undefined ? prevItems.filter(item => item.name !== key) : prevItems
  const items = [...baseItems, nextItem].sort(compareSubItems).slice(0, SUB_ITEMS_MAX)
  const prevNames = prev?.names ?? []
  const names = prevNames.includes(key) || prevNames.length >= TALLY_NAMES_MAX ? prevNames : [...prevNames, key]
  const next: PendingSubTally = {total: addSafeCount(prev?.total ?? 0, 1), err: addSafeCount(prev?.err ?? 0, isError ? 1 : 0), items, names}
  const entries = Object.entries(st.pendingSubTallies ?? {})
  const kept = prev === undefined && entries.length >= PENDING_SUB_ROOTS_MAX ? entries.slice(entries.length - (PENDING_SUB_ROOTS_MAX - 1)) : entries
  st.pendingSubTallies = Object.fromEntries([...kept, [rootKey, next]])
}

export function attachSubTalliesForResult(st: TimelineState, node: SurfaceNode, srcId: unknown, op: {start: number; end: number} | null, headOnly: boolean): void {
  if (headOnly) return
  const rootId = typeof srcId === 'string' && srcId !== '__proto__' ? srcId : undefined
  const pending = ownGet(st.pendingSubTallies, rootId)
  let source: {tools: readonly SurfaceSubTool[]; names: readonly string[]; total: number; err: number} | undefined
  if (pending !== undefined) {
    source = {tools: pending.items, names: pending.names, total: pending.total, err: pending.err}
  } else if (op !== null) {
    const prior = st.surface.find(n => n.seq >= op.start && n.seq <= op.end && n.subTotal !== undefined)
    if (prior !== undefined) source = {tools: prior.subTools ?? [], names: prior.subNames ?? [], total: prior.subTotal ?? 0, err: prior.subErr ?? 0}
  }
  if (source !== undefined) {
    node.subTools = source.tools.map(item => ({name: item.name, count: item.count}))
    if (source.names.length > 0) node.subNames = [...source.names]
    node.subTotal = source.total
    if (source.err > 0) node.subErr = source.err
  }
  if (pending !== undefined) {
    const rest = Object.entries(st.pendingSubTallies ?? {}).filter(([key]) => key !== rootId)
    if (rest.length > 0) st.pendingSubTallies = Object.fromEntries(rest)
    else delete st.pendingSubTallies
  }
}
