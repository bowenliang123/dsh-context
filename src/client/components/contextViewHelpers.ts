import type { ContextEventRecord, TimelineCounts } from '../../shared/types'
import { revealInScrollParent } from '../revealScroll'

export const NO_COUNTS: TimelineCounts = { turns: 0, steps: 0, injects: 0, compactions: 0, prunes: 0, skills: 0, events: 0, modelSwitches: 0 }
export const BOUNDARY_EVENT_KINDS: ReadonlySet<ContextEventRecord['kind']> = new Set([
  'compaction',
  'prune',
  'agent',
  'goal-create',
  'goal-complete',
  'todo-add',
  'todo-done',
  'ask',
  'team-task-create',
  'team-task-complete',
  'cua',
  'timeline-task-done',
  'timeline-task-blocked',
  'timeline-task-add',
  'timeline-tree-create',
])
export function revealCard(root: HTMLElement | null, selector: string): void {
  /* v8 ignore start */
  const card = root?.querySelector(selector) ?? null
  if (card !== null) revealInScrollParent(card)
  /* v8 ignore stop */
}

export function revealBrowserIfOffscreen(root: HTMLElement | null): void {
  /* v8 ignore start */
  if (root === null) return
  const browser = root.querySelector('.lc-col-browser')
  if (browser === null) return
  const br = browser.getBoundingClientRect()
  if (br.bottom <= 0 || br.top >= window.innerHeight) revealInScrollParent(browser)
  /* v8 ignore stop */
}

export function browserCapOf(cards: readonly { top: number; bottom: number }[]): number | null {
  const first = cards.at(0)
  const last = cards.at(-1)
  if (first === undefined || last === undefined) return null
  const span = last.bottom - first.top
  return Number.isFinite(span) && span > 0 ? Math.ceil(span) : null
}
