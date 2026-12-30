import type {Context} from '@deepseek-ai/cordis'
import {meetsBaseline} from '../shared/version'
import {createContextActivityDefinition} from './activity'
import {watchAttachmentChannel} from './attachment'
import {createToolAttribution} from './attribution'
import {watchActivityBackfill} from './backfill'
import {watchBalanceChannel} from './balance'
import {createCatalogService} from './catalog'
import {makeColdReadGate} from './coldRead'
import {createColdTimelineStates} from './coldTimeline'
import {watchCommandPageChannel} from './commandPages'
import {Config, historyBounds, RECENT_SHADOW_BYTES, recentBounds, resolveBounds} from './config'
import {createCostSource} from './cost'
import {watchDeltaChannel} from './delta'
import {watchDetailChannel, createDetailGate, type DetailChannelGate} from './detail'
import {DetailShadow} from './detailShadow'
import {watchFactsChannel} from './facts'
import {createFallbackActivityDefinition, createFallbackHeadersDefinition, createFallbackTimelineDefinition} from './fallback'
import {watchFleetChannel} from './fleet'
import {watchFleetSeriesChannel} from './fleetSeries'
import {startFoldWorkerChannel} from './foldWorker'
import {createContextHeadersDefinition} from './headers'
import {watchHeadsChannel} from './headsRoute'
import {watchHistoryChannel} from './history'
import {watchOverviewRoute} from './overview'
import {createOverviewCache} from './overviewCache'
import {observeOf, type ObserveSession} from './postRoute'
import {watchPromptInjection} from './promptInjection'
import {watchRecomChannel} from './recoms'
import {createReserveSource} from './reservePolicy'
import {watchSkillCatalog} from './skills'
import {watchSnapshotRoute} from './snapshotRoute'
import {watchStepIdentity} from './stepIdentity'
import {createContextTimelineDefinition} from './timeline'
import {watchToolSourcesRoute} from './toolSourcesRoute'
import {detectHarnessVersion} from './version'
import {watchVersionChannel} from './versionRoute'
import {watchDetailPresence} from './watchRoute'

export const name = 'dsh-context'

const OVERVIEW_WARM_DELAY_MS = 100

export const inject = ['sessionProjections']

export {Config} from './config'
export function apply(ctx: Context, config: Config): void {
  const coldReads = makeColdReadGate()
  const catalog = createCatalogService()
  const pricing = createCostSource(catalog)
  const harnessVersion = detectHarnessVersion(ctx)
  ctx.effect(
    () => () => {
      catalog.dispose()
    },
    'dsh-context: catalog cache',
  )
  watchVersionChannel(ctx, catalog)
  watchBalanceChannel(ctx, harnessVersion ?? '0.0.0')
  watchRecomChannel(ctx, {warm: true})
  watchSkillCatalog(ctx)
  watchFleetChannel(ctx, coldReads)
  watchAttachmentChannel(ctx, coldReads)
  if (harnessVersion !== undefined && !meetsBaseline(harnessVersion)) {
    ctx.sessionProjections.register(createFallbackTimelineDefinition(harnessVersion) as never)
    ctx.sessionProjections.register(createFallbackHeadersDefinition() as never)
    ctx.sessionProjections.register(createFallbackActivityDefinition() as never)
    return
  }
  const attribution = createToolAttribution(ctx, harnessVersion)
  watchToolSourcesRoute(ctx, attribution)
  watchStepIdentity(ctx)
  const gate = createDetailGate(ctx)
  const bounds = resolveBounds(config)
  const observe = (): ObserveSession | undefined => observeOf(ctx)
  const shadow = new DetailShadow(ctx, historyBounds(bounds), coldReads, observe)
  const recentShadow = new DetailShadow(ctx, recentBounds(bounds), coldReads, observe, undefined, RECENT_SHADOW_BYTES)
  watchDetailPresence(ctx, {detail: shadow, recent: recentShadow})
  const reserve = createReserveSource(ctx)
  watchDetailChannel(ctx, bounds, coldReads, gate, shadow, pricing, {reserve})
  const deltaGate: DetailChannelGate = {...gate, live: false}
  const ownerOf = attribution.ownerOf.bind(attribution)
  const coldStates = createColdTimelineStates(ctx, bounds, {coldReads, resolve: ownerOf})
  watchDeltaChannel(ctx, bounds, coldReads, deltaGate, shadow, ownerOf, coldStates)
  const detailStateOf = shadow.stateOf.bind(shadow)
  const recentStateOf = recentShadow.stateOf.bind(recentShadow)
  watchFactsChannel(ctx, bounds, {gates: gate, coldStates, detailState: detailStateOf, recentState: recentStateOf, cost: pricing, reserve})
  watchHistoryChannel(ctx, bounds, {coldReads, detailState: detailStateOf})
  watchFleetSeriesChannel(ctx, bounds, {coldReads})
  watchCommandPageChannel(ctx, resolveBounds(config), coldReads)
  const cache = createOverviewCache({
    config,
    onWriteError: (shard, error) => {
      ctx.logger.warn(`dsh-context: overview cache shard ${shard} write failed (${String(error)}); records remain in memory until a later flush`)
    },
  })
  watchHeadsChannel(ctx, {bounds, coldReads, cost: pricing, reserve, cache})
  gate.retain('contextTimeline', ctx.sessionProjections.register(createContextTimelineDefinition(config, () => gate.live, pricing, reserve)))
  gate.retain('contextHeaders', ctx.sessionProjections.register(createContextHeadersDefinition(name => attribution.ownerOf(name))))
  gate.retain('contextActivity', ctx.sessionProjections.register(createContextActivityDefinition()))
  let overview: ReturnType<typeof watchOverviewRoute> | null = null
  let warmTimer: ReturnType<typeof setTimeout> | null = null
  ctx.effect(
    () => () => {
      if (warmTimer !== null) clearTimeout(warmTimer)
      warmTimer = null
    },
    'dsh-context: overview warm schedule',
  )
  const backfill = watchActivityBackfill(ctx, coldReads, undefined, {
    ownCache: cache,
    config,
    autoStart: true,
    onStart: () => {
      catalog.ensure()
    },
    onChange: () => {
      if (warmTimer !== null) return
      warmTimer = setTimeout(() => {
        warmTimer = null
        void overview?.warm()
      }, OVERVIEW_WARM_DELAY_MS)
      ;(warmTimer as {unref?: () => void}).unref?.()
    },
  })
  watchSnapshotRoute(ctx, backfill, cache, pricing)
  overview = watchOverviewRoute(ctx, pricing, backfill, {cache})
  watchPromptInjection(ctx, config)
}

export {startFoldWorkerChannel}

export type {Category, ContextEventRecord, RequestRecord, Snapshot, ContextTimeline, SurfaceNode} from '../shared/types'
export type {ActivityDay, ContextActivity, ContextHeaders, HeaderRecord, HeaderTool, ContextTimelineDetail, TimelineCounts, TimelineLast} from '../shared/types'
export type {PlatformBalance, PlatformBalanceEntry, SkillInfo} from '../shared/types'
export type {ActivityState} from './activity'
export type {TimelineState} from './foldState'
export type {HeadersState} from './headers'
