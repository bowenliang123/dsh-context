import type {CompactReservePolicy} from '../src/shared/types'

export const RESERVE_POLICY_CURRENT: CompactReservePolicy = {
  thresholdRatio: 0.9,
  headroomTokens: 32_768,
  deductOutput: false,
  retainGuardTailOnly: true,
  retainTail: false,
  maxTokens: 65_536,
  minSummaryTokens: 16_384,
  summaryProviderSet: false,
  retainRatio: 0.16,
  autoEnabled: true,
}

export const RESERVE_POLICY_LEGACY: CompactReservePolicy = {...RESERVE_POLICY_CURRENT, thresholdRatio: 0.8, headroomTokens: 65_536, deductOutput: true, retainGuardTailOnly: false}
