import type {Context} from '@deepseek-ai/cordis'
import type {CompactReservePolicy} from '../shared/types'

export interface ReserveSource {
  read(provider: unknown, model: unknown): CompactReservePolicy
}

interface Retention {
  retainRatio?: number
  retainTokens?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function posNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function posInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function nonNegInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function nonNegNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function overrideOf(cfg: Record<string, unknown>, provider: unknown, model: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(cfg.modelPolicies)) return undefined
  for (const entry of cfg.modelPolicies) {
    if (!isRecord(entry)) continue
    if (entry.provider === provider && entry.model === model) return entry
  }
  return undefined
}

function retentionOf(source: Record<string, unknown> | undefined, fallback: Retention): Retention {
  if (source === undefined) return fallback
  if (source.retainTokens !== undefined) {
    const retainTokens = nonNegInt(source.retainTokens)
    return retainTokens === undefined ? fallback : {retainTokens}
  }
  if (source.retainRatio !== undefined) {
    const retainRatio = nonNegNum(source.retainRatio)
    return retainRatio === undefined ? fallback : {retainRatio}
  }
  return fallback
}

function defaultsOf(deductOutput: boolean): Pick<CompactReservePolicy, 'thresholdRatio' | 'headroomTokens' | 'deductOutput' | 'maxTokens' | 'minSummaryTokens' | 'retainRatio'> {
  return {thresholdRatio: deductOutput ? 0.8 : 0.9, headroomTokens: deductOutput ? 65_536 : 32_768, deductOutput, maxTokens: 65_536, minSummaryTokens: 16_384, retainRatio: 0.16}
}

function policyOf(cfg: Record<string, unknown>, provider: unknown, model: unknown): CompactReservePolicy {
  const deductOutput = typeof cfg.retainTail !== 'boolean'
  const defaults = defaultsOf(deductOutput)
  const override = overrideOf(cfg, provider, model)
  const pick = (key: string): unknown => override?.[key] ?? cfg[key]
  const maxTokens = posInt(pick('maxTokens')) ?? defaults.maxTokens
  const summaryProvider = pick('summarizationProvider')
  return {
    thresholdRatio: posNum(pick('thresholdRatio')) ?? defaults.thresholdRatio,
    headroomTokens: nonNegInt(pick('headroomTokens')) ?? defaults.headroomTokens,
    deductOutput,
    retainGuardTailOnly: typeof cfg.retainTail === 'boolean',
    retainTail: pick('retainTail') === true,
    maxTokens,
    minSummaryTokens: posInt(pick('minSummaryTokens')) ?? Math.min(defaults.minSummaryTokens, maxTokens),
    summaryProviderSet: typeof summaryProvider === 'string' && summaryProvider.length > 0,
    autoEnabled: cfg.auto !== false,
    ...retentionOf(override, retentionOf(cfg, {retainRatio: defaults.retainRatio})),
  }
}

function engineConfigOf(engine: unknown): Record<string, unknown> | undefined {
  if (!isRecord(engine) || typeof engine.compactIfNeeded !== 'function') return undefined
  return isRecord(engine.config) ? engine.config : undefined
}

function configOf(ctx: Context): Record<string, unknown> | undefined {
  const directEngine: unknown = ctx.get('compaction')
  const direct = engineConfigOf(directEngine)
  if (direct !== undefined) return direct
  const reflect: unknown = ctx.reflect
  if (!isRecord(reflect) || !isRecord(reflect.store)) return undefined
  const store: object = reflect.store
  for (const key of Object.getOwnPropertySymbols(store)) {
    const impl: unknown = Reflect.get(store, key)
    if (!isRecord(impl) || impl.name !== 'compaction') continue
    try {
      const providerCtx: unknown = impl.ctx
      if (!isRecord(providerCtx) || typeof providerCtx.get !== 'function') continue
      const cfg = engineConfigOf((providerCtx.get as (name: string) => unknown).call(providerCtx, 'compaction'))
      if (cfg !== undefined) return cfg
    } catch {
      continue
    }
  }
  return undefined
}

export function createReserveSource(ctx: Context): ReserveSource {
  return {
    read(provider: unknown, model: unknown): CompactReservePolicy {
      try {
        return policyOf(configOf(ctx) ?? {}, provider, model)
      } catch {
        return policyOf({}, provider, model)
      }
    },
  }
}

export function withReservePolicy<T extends object>(reserve: ReserveSource | undefined, value: T): T & {reservePolicy?: CompactReservePolicy} {
  if (reserve === undefined) return value
  const target = value as {provider?: unknown; model?: unknown}
  return {...value, reservePolicy: reserve.read(target.provider, target.model)}
}

export function withDetailReservePolicy<T extends object>(reserve: ReserveSource | undefined, detail: T): T & {head?: object} {
  const head = (detail as {head?: unknown}).head
  if (reserve === undefined || head === null || typeof head !== 'object') return detail
  return {...detail, head: withReservePolicy(reserve, head)}
}
