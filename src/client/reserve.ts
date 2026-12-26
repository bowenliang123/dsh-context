import type {CompactReservePolicy} from '../shared/types'

export const COMPACT_THRESHOLD_RATIO = 0.8

export const COMPACT_HEADROOM_TOKENS = 65_536

export interface ContextReserve {
  threshold: number
  headroom: number
  output: number
  aboveTrigger?: boolean
}

export function policyReserveGeometry(window: number | undefined, maxOutputTokens: number | undefined, policy: CompactReservePolicy): ContextReserve | undefined {
  if (policy.autoEnabled === false) return undefined
  if (window === undefined || !Number.isInteger(window) || window <= 0) return undefined
  const output = maxOutputTokens !== undefined && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : 0
  if (!Number.isInteger(output) || output < 0) return undefined
  let messageBudgetTokens = 0
  if (policy.deductOutput) {
    messageBudgetTokens = window - output
    if (messageBudgetTokens <= 0) return undefined
  }
  const pressureBudgetTokens = policy.deductOutput ? messageBudgetTokens - policy.headroomTokens : window - policy.headroomTokens
  if (pressureBudgetTokens <= 0) return undefined
  const thresholdTokens = Math.floor(Math.min(window * policy.thresholdRatio, pressureBudgetTokens))
  if (!policy.deductOutput && !policy.summaryProviderSet) {
    const room = window - thresholdTokens
    const summaryTokens = Math.min(policy.maxTokens, Math.floor(room - Math.min(32_768, room / 4)))
    if (summaryTokens < policy.minSummaryTokens) return undefined
  }
  if (policy.retainGuardTailOnly ? policy.retainTail : true) {
    let retainTokens: number
    if (policy.retainTokens === undefined) {
      const budget = window - output
      if (budget <= 0) return undefined
      retainTokens = Math.floor(budget * (policy.retainRatio ?? 0.16))
    } else {
      retainTokens = policy.retainTokens
    }
    if (retainTokens >= thresholdTokens) return undefined
  }
  return policy.deductOutput
    ? {threshold: thresholdTokens, headroom: policy.headroomTokens, output: Math.min(output, window)}
    : {threshold: thresholdTokens, headroom: window - thresholdTokens, output: 0, aboveTrigger: true}
}

export function reserveGeometry(window: number | undefined, maxOutputTokens: number | undefined, policy?: CompactReservePolicy): ContextReserve | undefined {
  if (policy !== undefined) return policyReserveGeometry(window, maxOutputTokens, policy)
  if (window === undefined || !Number.isFinite(window) || window <= 0) return undefined
  const output = Math.min(maxOutputTokens !== undefined && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0 ? maxOutputTokens : 0, window)
  const pressureBudget = window - output - COMPACT_HEADROOM_TOKENS
  if (pressureBudget <= 0) return undefined
  const threshold = Math.min(Math.floor(window * COMPACT_THRESHOLD_RATIO), pressureBudget)
  return {threshold, headroom: COMPACT_HEADROOM_TOKENS, output}
}
