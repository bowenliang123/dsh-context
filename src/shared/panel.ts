import {CATS} from './categories'
import type {PanelBlock, RequestRecord, SurfaceNode, SystemPromptNode} from './types'

export const PANEL_STEP_COUNT = 20

export const PANEL_SERIES_ROWS = PANEL_STEP_COUNT + 1

export const RECENT_STEP_ROWS = PANEL_SERIES_ROWS * 3

export const PANEL_PLOT_HEIGHT = 52

export const PANEL_BAR_EXPONENT = 0.5

export interface PanelWindow {
  readonly baseline: RequestRecord
  readonly shown: RequestRecord[]
}

export interface PanelBlockSource {
  nodes: readonly SurfaceNode[]
  archive: readonly SurfaceNode[]
  systems?: readonly SystemPromptNode[]
  systemArchive?: readonly SystemPromptNode[]
  headerSeqs?: readonly number[]
}

export function panelWindowOf(rows: readonly RequestRecord[]): PanelWindow | null {
  if (rows.length < 2) return null
  const start = Math.max(1, rows.length - PANEL_STEP_COUNT)
  return {baseline: rows[start - 1], shown: rows.slice(start)}
}

function toolsAnchorSeq(headerSeqs: readonly number[], prevSeq: number, curSeq: number): number {
  let seqAt = -1
  for (const seq of headerSeqs) if (seq > prevSeq && seq < curSeq && seq > seqAt) seqAt = seq
  return seqAt >= 0 ? seqAt : curSeq - 0.5
}

export function maxPanelBlocksOf(heightPx: number): number {
  return Math.max(1, Math.floor((heightPx - 1) / 1.5))
}

export function capPanelBlocks<T extends {key: string; color: string; value: number}>(blocks: readonly T[], maxBlocks: number): readonly T[] {
  if (maxBlocks < 1 || blocks.length <= maxBlocks) return blocks
  const total = blocks.reduce((sum, block) => sum + block.value, 0)
  const target = total / maxBlocks
  const groups: T[][] = []
  let current: T[] = []
  let currentValue = 0
  for (let i = 0; i < blocks.length; i++) {
    current.push(blocks[i])
    currentValue += blocks[i].value
    const remainingAfter = blocks.length - (i + 1)
    if (groups.length < maxBlocks - 1 && remainingAfter >= maxBlocks - (groups.length + 1) && currentValue >= target) {
      groups.push(current)
      current = []
      currentValue = 0
    }
  }
  if (current.length > 0) groups.push(current)
  return groups.map(group => {
    let best = group[0]
    let value = 0
    for (const item of group) {
      if (item.value > best.value) best = item
      value += item.value
    }
    return {...best, value}
  })
}

export function panelBlocksOf(rows: readonly RequestRecord[], source: PanelBlockSource): Record<number, PanelBlock[]> {
  const window = panelWindowOf(rows)
  if (window === null) return {}
  const sequence = [window.baseline, ...window.shown]
  const fromSeq = window.baseline.seq
  const toSeq = window.shown[window.shown.length - 1].seq
  const pool: SurfaceNode[] = []
  const collectNodes = (list: readonly SurfaceNode[]): void => {
    for (const node of list) if (node.seq >= fromSeq && node.seq < toSeq && node.tokens > 0) pool.push(node)
  }
  collectNodes(source.nodes)
  collectNodes(source.archive)
  pool.sort((a, b) => a.seq - b.seq)
  const sysPool: SystemPromptNode[] = []
  const collectSystems = (list: readonly SystemPromptNode[] | undefined): void => {
    for (const system of list ?? []) if (system.seq >= fromSeq && system.seq < toSeq && system.tokens > 0) sysPool.push(system)
  }
  collectSystems(source.systems)
  collectSystems(source.systemArchive)
  const headerSeqs = source.headerSeqs ?? []

  const out: Record<number, PanelBlock[]> = {}
  let cursor = 0
  for (let i = 1; i < sequence.length; i++) {
    const prev = sequence[i - 1]
    const cur = sequence[i]
    while (cursor < pool.length && pool[cursor].seq < prev.seq) cursor++
    const inStep: SurfaceNode[] = []
    for (let j = cursor; j < pool.length && pool[j].seq < cur.seq; j++) inStep.push(pool[j])
    const sysInStep = sysPool.filter(s => s.seq >= prev.seq && s.seq < cur.seq && (s.gone === undefined || s.gone > cur.seq))
    const timed: {block: PanelBlock; sortSeq: number; catIndex: number}[] = []
    for (const [catIndex, cat] of CATS.entries()) {
      const value = (cur[cat.key] || 0) - (prev[cat.key] || 0)
      if (value <= 0) continue
      const added: readonly {seq: number; tokens: number}[] =
        cat.key === 'system' ? sysInStep : cat.key === 'tools' ? [] : inStep.filter(node => node.cat === cat.key && (node.gone === undefined || node.gone > cur.seq))
      if (added.length > 0) {
        const rawSum = added.reduce((sum, node) => sum + node.tokens, 0)
        for (const node of added) timed.push({block: {key: cat.key, color: cat.color, value: (value * node.tokens) / rawSum}, sortSeq: node.seq, catIndex})
        continue
      }
      const sortSeq = cat.key === 'tools' ? toolsAnchorSeq(headerSeqs, prev.seq, cur.seq) : cur.seq - 0.5
      timed.push({block: {key: cat.key, color: cat.color, value}, sortSeq, catIndex})
    }
    timed.sort((a, b) => a.sortSeq - b.sortSeq || a.catIndex - b.catIndex)
    out[cur.seq] = timed.map(item => item.block)
  }
  return out
}
