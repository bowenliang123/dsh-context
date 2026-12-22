import { makeStatsContext, type SubagentStats } from '../../../src/client/components/statsContext'
import type { CostPriceFace, SessionCostRead, SessionCostUsage } from '../../../src/shared/types'
import { makeKit, queryAll, text } from '../helpers/kit'

const kitZh = makeKit('zh')

export const kit = makeKit()

const NO_SUB = (): SubagentStats => ({ usage: null, count: 0, costRead: null })

export const StatsContext = makeStatsContext(kit, NO_SUB)

export const StatsContextZh = makeStatsContext(kitZh, NO_SUB)

export const COST: SessionCostUsage = { 'deepseek-official': { 'deepseek-v4-flash': { peak: { uncached: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 } } } }

export const FACE_FLASH: CostPriceFace = { provider: 'deepseek', model: 'deepseek-v4-flash', rate: { hit: 0.003, miss: 0.15, write: 0.15, out: 0.6 }, via: 'direct', confidence: 'high' }

export const FACE_GLM: CostPriceFace = { provider: 'zhipuai', model: 'glm-5.3-flash', rate: { hit: 0.015, miss: 0.075, write: 0, out: 0.25 }, via: 'direct', confidence: 'high' }

export const OWN_READ: SessionCostRead = { usd: 0.3, ready: true, faces: [FACE_FLASH] }

export const SUB_READ: SessionCostRead = { usd: 0.15, ready: true, faces: [FACE_GLM] }

export const NO_FILES = { reads: 0, writes: 0, searches: 0, images: 0 }
export const NO_COUNTS = { turns: 0, steps: 0, injects: 0, compactions: 0, prunes: 0 }

export function visibleChipsOf(row: HTMLElement): HTMLElement[] {
  return queryAll(row, '.lc-ledger-chip').filter(el => el.closest('.lc-ledger-gauge') === null)
}

export function chipsOf(row: HTMLElement): string[] {
  return visibleChipsOf(row).map(el => (el.querySelector('.lc-ledger-chip-label')?.textContent ?? '') + (el.querySelector('b')?.textContent ?? ''))
}

export function costCellsOf(container: HTMLElement): string[] {
  return queryAll(container, '.lc-ledger-team .lc-strip-cell').map(el => (el.querySelector('i')?.textContent ?? '') + (el.querySelector('.lc-strip-pair')?.textContent ?? ''))
}

export function costTipOf(container: HTMLElement, scope: 'team' | 'own' | 'sub'): string {
  const index = scope === 'team' ? 0 : scope === 'own' ? 1 : 2
  return text(queryAll(container, '.lc-ledger-team .lc-stat-tip')[index])
}

export function stubLane(chipWidth: number, moreWidth: number, rowWidth: number, track?: (className: string) => void): () => void {
  const real = Reflect.get(Element.prototype, 'getBoundingClientRect')
  const rect = (w: number): DOMRect => ({ width: w, height: 0, top: 0, left: 0, right: w, bottom: 0, x: 0, y: 0, toJSON: () => ({}) })
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    if (track !== undefined) track(this.className)
    const isChip = this.classList.contains('lc-ledger-chip')
    const isRow = this.classList.contains('lc-ledger-chips')
    if (!isChip && !isRow) return real.call(this)
    if (isRow) return rect(rowWidth)
    return rect(this.classList.contains('lc-ledger-chip-more') ? moreWidth : chipWidth)
  }
  return () => {
    Element.prototype.getBoundingClientRect = real
  }
}
