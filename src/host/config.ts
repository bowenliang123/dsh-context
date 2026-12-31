import z from '@deepseek-ai/schemastery'
import {RECENT_STEP_ROWS} from '../shared/panel'
import type {PluginSettings} from '../shared/types'

export const DEFAULT_BOUNDS = {
  maxRequestSteps: 1500,
  maxKeptTurns: 300,
  maxEvents: 400,
  maxNodes: 2000,
  maxArchiveNodes: 400,
  maxFileOps: 400,
  maxCommands: 400,
  maxSpans: 2_000,
  maxCommandChars: 4096,
}

export type FoldBounds = typeof DEFAULT_BOUNDS & {headOnly?: boolean}

export type Config = Partial<FoldBounds> & Partial<PluginSettings>

export const HISTORY_LIMIT = Number.MAX_SAFE_INTEGER

export {RECENT_STEP_ROWS}

export const RECENT_EVENT_ROWS = 2_048

export const RECENT_SHADOW_BYTES = 8 * 1024 * 1024

export const RECENT_SPAN_ROWS = 64

export function recentBounds(bounds: FoldBounds): FoldBounds {
  return {
    ...bounds,
    maxRequestSteps: Math.min(bounds.maxRequestSteps, RECENT_STEP_ROWS),
    maxEvents: Math.max(bounds.maxEvents, RECENT_EVENT_ROWS),
    maxFileOps: Math.min(bounds.maxFileOps, 1),
    maxCommands: Math.min(bounds.maxCommands, 1),
    maxSpans: Math.min(bounds.maxSpans, RECENT_SPAN_ROWS),
  }
}

export function historyBounds(bounds: FoldBounds): FoldBounds {
  return {
    ...bounds,
    maxRequestSteps: HISTORY_LIMIT,
    maxKeptTurns: HISTORY_LIMIT,
    maxEvents: HISTORY_LIMIT,
    maxNodes: HISTORY_LIMIT,
    maxArchiveNodes: HISTORY_LIMIT,
    maxFileOps: HISTORY_LIMIT,
    maxSpans: HISTORY_LIMIT,
  }
}

export function volatileField<S extends z>(field: S): S {
  const volatile = (field as unknown as {volatile?: () => S}).volatile
  return typeof volatile === 'function' ? volatile.call(field) : field
}

function count(defaultValue: number) {
  return z.number().min(1).step(1).default(defaultValue)
}

export const Config = z.object({
  maxRequestSteps: count(DEFAULT_BOUNDS.maxRequestSteps),
  maxKeptTurns: count(DEFAULT_BOUNDS.maxKeptTurns),
  maxEvents: count(DEFAULT_BOUNDS.maxEvents),
  maxNodes: count(DEFAULT_BOUNDS.maxNodes),
  maxArchiveNodes: count(DEFAULT_BOUNDS.maxArchiveNodes),
  maxFileOps: count(DEFAULT_BOUNDS.maxFileOps),
  maxCommands: count(DEFAULT_BOUNDS.maxCommands),
  maxSpans: count(DEFAULT_BOUNDS.maxSpans),
  maxCommandChars: count(DEFAULT_BOUNDS.maxCommandChars),
  defaultPlacement: volatileField(z.union(['all', 'tab', 'sidebar', 'hide']).default('all').loose()),
  defaultGranularity: volatileField(z.union(['step', 'turn']).default('step').loose()),
  defaultTimelineMode: volatileField(z.union(['total', 'delta']).default('total').loose()),
  defaultTimelineMetric: volatileField(z.union(['duration', 'tps', 'cache', 'none']).default('duration').loose()),
  defaultDeltaBase: volatileField(z.union(['step', 'turn']).default('step').loose()),
  defaultToolSort: volatileField(z.union(['size', 'count', 'name']).default('count').loose()),
  defaultFileSort: volatileField(z.union(['count', 'lines', 'latest', 'path', 'name']).default('lines').loose()),
  insightsEntry: volatileField(z.union(['show', 'hide']).default('show').loose()),
  overviewAutoSteps: volatileField(z.union(['100', '200', '300', 'off']).default('100').loose()),
  defaultOverviewRange: volatileField(z.union(['today', '7d', '30d']).default('30d').loose()),
  fleetTab: volatileField(z.union(['show', 'hide']).default('show').loose()),
  fleetAgentFilter: volatileField(z.union(['all', 'running']).default('all').loose()),
  sessionPanelCard: volatileField(z.union(['show', 'hide']).default('show').loose()),
  balanceSource: volatileField(z.union(['account', 'api']).default('account').loose()),
  promptPrefix: volatileField(z.string().default('').loose()),
  promptSuffix: volatileField(z.string().default('').loose()),
})

export function resolveBounds(config: Config | undefined): FoldBounds {
  const resolved = Config(config ?? {}) as FoldBounds & Record<string, unknown>
  return {
    maxRequestSteps: resolved.maxRequestSteps,
    maxKeptTurns: resolved.maxKeptTurns,
    maxEvents: resolved.maxEvents,
    maxNodes: resolved.maxNodes,
    maxArchiveNodes: resolved.maxArchiveNodes,
    maxFileOps: resolved.maxFileOps,
    maxCommands: resolved.maxCommands,
    maxSpans: resolved.maxSpans,
    maxCommandChars: resolved.maxCommandChars,
  }
}
