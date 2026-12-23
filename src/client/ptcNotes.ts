import type { Translate } from './i18n'

export interface PtcNotes {
  program?: string
  warning?: string
}

export function ptcNotesOf(t: Translate, fmt: (n: number) => string, ptcRuns: number | undefined, ptcInnerCalls: number | undefined, incomplete: boolean): PtcNotes {
  const runs = ptcRuns ?? 0
  const result: PtcNotes = {}
  if (runs > 0) result.program = t('stats.ptcPrograms', { runs: fmt(runs), calls: fmt(ptcInnerCalls ?? 0) })
  if (incomplete) result.warning = t('stats.ptcIncomplete')
  return result
}
