import {useEffect, useMemo, useState, useSyncExternalStore, type ReactElement} from 'react'
import {daysBackOf, shiftDayKey} from '../../shared/days'
import type {OverviewRange as HostRange, OverviewScope, OverviewSummary, BackfillSessionIssue, SkillInfo} from '../../shared/types'
import {RING_COLOR} from '../categories'
import {formatCost, toCurrency, type CostCurrency} from '../cost'
import {fmt} from '../format'
import {
  currentSessionOf,
  dayRangeWindow,
  UNGROUPED_KEY,
  type DayRange,
  type DayTotals,
  type OverviewCoverage,
  type OverviewRange,
  type OverviewSort,
  type TallyField,
  type TallyStat,
} from '../overview'
import {foldStateOf, retryBackfill, useOverviewDays, useOverviewPage, useOverviewProjects, useOverviewSummary, useOverviewTally, type PartState} from '../overviewSource'
import {IconGauge, IconSettings} from '../primitives'
import {openPluginSettings, openSessionVia, seatKeyOf, type ClientCtx} from '../services'
import type {ContextSettings} from '../settings'
import {readSkillCatalog} from '../skills'
import type {ViewKit} from '../viewkit'
import {makeBalanceCapsule} from './balanceCapsule'
import {StepPick} from './browserPick'
import {ClearableInput} from './clearableInput'
import {makeDateRange} from './dateRange'
import {Donut} from './donut'
import {makeErrorBoundary} from './errorBoundary'
import {makeHeatmap, todayKey, type HeatMetric} from './heatmap'
import {useHoverTip} from './hoverTip'
import {makeOverviewCard, type OverviewCardRow} from './overviewCard'
import {makeOverviewProjects} from './overviewProjects'
import {makeOverviewSkills} from './overviewSkills'
import {makeOverviewTally, type TallyCardKind} from './overviewTally'
import {makeOverviewTokens} from './overviewTokens'
import {makeOverviewUsage} from './overviewUsage'
import {useStatsCardLink} from './statsLink'
import {makeStatsTiming} from './statsTiming'
import {makeUpdatePill} from './updatePill'
import {useLazyMount} from './useLazyMount'

export interface OverviewPanelProps {
  useSessions?: unknown
  useWorkspaces?: unknown
}

const RANGES: readonly OverviewRange[] = ['today', '7d', '30d']
const SORTS: readonly OverviewSort[] = ['recent', 'tokens', 'context']
const COVERAGE: readonly OverviewCoverage[] = ['all', 'active', 'archived']
const METRICS: readonly HeatMetric[] = ['sessions', 'tokens']
const ALL_DAYS_SCOPE: OverviewScope = {}
const PICK_FILTER: Record<TallyField, {label: string; clear: string}> = {
  skills: {label: 'node.skillTag', clear: 'ov.list.skillClear'},
  tools: {label: 'ov.list.toolFilter', clear: 'ov.list.toolClear'},
  cmds: {label: 'ov.list.commandFilter', clear: 'ov.list.commandClear'},
}

function awaitingValueOf<T>(state: PartState<T>): boolean {
  return state.data === null && !state.error
}

const SESSION_SKELETON = Array.from({length: 12}, (_, index) => index)

export function makeOverviewPanel(ctx: ClientCtx, kit: ViewKit, settings: ContextSettings): (props: OverviewPanelProps) => ReactElement | null {
  const {t, fmtDuration} = kit
  const subscribeSettings = settings.store.subscribe.bind(settings.store)
  const Heatmap = makeHeatmap(kit)
  const OverviewCard = makeOverviewCard(kit)
  const BalanceCapsule = makeBalanceCapsule(kit, settings)
  const DateRange = makeDateRange(kit)
  const OverviewTokens = makeOverviewTokens(kit, Donut)
  const StatsTiming = makeStatsTiming(kit, Donut)
  const OverviewUsage = makeOverviewUsage(kit)
  const OverviewProjects = makeOverviewProjects(kit)
  const OverviewSkills = makeOverviewSkills(kit)
  const OverviewTally = makeOverviewTally(kit)
  const UpdatePill = makeUpdatePill(kit, ctx)
  const ErrorBoundary = makeErrorBoundary(t)

  function activeLocale(): string {
    const locale = ctx.locale
    return typeof locale.getLocale === 'function' ? locale.getLocale().active : 'en'
  }

  function activeCurrency(): CostCurrency {
    return activeLocale() === 'zh' ? 'cny' : 'usd'
  }

  function OverviewBody(props: OverviewPanelProps): ReactElement | null {
    const configuredRange = useSyncExternalStore(subscribeSettings, () => settings.defaultOverviewRange())
    const [picked, setPicked] = useState<OverviewRange | null>(null)
    const preset = picked ?? configuredRange
    const [custom, setCustom] = useState<DayRange | null>(null)
    const [coverage, setCoverage] = useState<OverviewCoverage>('all')
    const [day, setDay] = useState<string | null>(null)
    const [query, setQuery] = useState('')
    const [group, setGroup] = useState<string | null>(null)
    const [pick, setPick] = useState<{field: TallyField; name: string} | null>(null)
    const [sort, setSort] = useState<OverviewSort>('recent')
    const [metric, setMetric] = useState<HeatMetric>('tokens')
    const [page, setPage] = useState(0)
    const [retrying, setRetrying] = useState(false)
    const cardLink = useStatsCardLink()
    const {zoneProps, bubble} = useHoverTip()
    const [bodyRef, bodyMounted] = useLazyMount()

    const current = currentSessionOf(props)
    const currentId = current?.id
    const currentCwd = current?.cwd
    const [catalog, setCatalog] = useState<ReadonlyMap<string, SkillInfo> | null>(null)
    useEffect(() => {
      let alive = true
      setCatalog(null)
      void readSkillCatalog(currentCwd, currentId).then(next => {
        if (alive && next !== null) setCatalog(next)
      })
      return () => {
        alive = false
      }
    }, [currentCwd, currentId])

    useEffect(() => {
      setPage(0)
    }, [preset, custom, coverage, day, query, group, pick, sort])

    const currency = activeCurrency()
    const nowForCards = Date.now()
    const hostRange = useMemo<HostRange>(() => {
      const window = custom === null ? null : dayRangeWindow(custom)
      return window === null ? preset : {start: window.start, end: window.end}
    }, [custom, preset])
    const redBoxScope = useMemo<OverviewScope>(() => ({range: hostRange, ...(custom === null ? {} : {calendar: custom}), ...(day === null ? {} : {day})}), [hostRange, custom, day])
    const listScope = useMemo<OverviewScope>(
      () => ({...redBoxScope, coverage, ...(group === null ? {} : {group: group === UNGROUPED_KEY ? '__ungrouped__' : group}), ...(query.trim() === '' ? {} : {query: query.trim()})}),
      [redBoxScope, coverage, group, query],
    )
    const summaryState = useOverviewSummary(redBoxScope, true)
    const daysState = useOverviewDays(ALL_DAYS_SCOPE, true)
    const hostToday = daysState.data?.today ?? todayKey()
    const pageState = useOverviewPage({part: 'page', scope: listScope, sort, page, ...(pick === null ? {} : {pick})}, true)
    const skillsState = useOverviewTally({part: 'tally', tally: 'skills'}, bodyMounted)
    const toolsState = useOverviewTally({part: 'tally', tally: 'tools'}, bodyMounted)
    const cmdsState = useOverviewTally({part: 'tally', tally: 'cmds'}, bodyMounted)
    const projectsState = useOverviewProjects({part: 'projects'}, bodyMounted)
    const summary: OverviewSummary | null = summaryState.data?.summary ?? null
    const summaryFresh = summary !== null && !summaryState.stale
    const fallbackFrom = custom !== null ? custom.from : shiftDayKey(hostToday, -daysBackOf(preset))
    const fallbackTo = custom !== null ? custom.to : hostToday
    const spanFrom = (summaryFresh ? summary.window?.from : undefined) ?? fallbackFrom
    const spanTo = (summaryFresh ? summary.window?.to : undefined) ?? fallbackTo
    const span = spanFrom !== null ? {from: spanFrom, to: spanTo} : null
    const backfill = summaryState.coverage
    const fold = foldStateOf(backfill)
    const unreadable = backfill?.unreadable ?? 0
    const failedCount = backfill?.failed ?? 0
    const coveredCount = backfill?.covered ?? 0
    const totalSessions = backfill?.total ?? 0
    const retryable = fold === 'stalled' || (fold === 'idle' && unreadable > 0)
    const issues: BackfillSessionIssue[] = [...(backfill?.failedSessions ?? []), ...(backfill?.unreadableSessions ?? [])]
    const issueTotal = failedCount + unreadable
    const foldTip = [
      fold === 'idle' ? t('ov.fold.unreadableTip') : fold === 'stalled' ? t('ov.fold.stalledTip') : t('ov.fold.tip'),
      ...(retryable ? [t('ov.fold.retry')] : []),
      ...issues.map(entry => `${entry.id} — ${entry.reason}`),
      ...(issues.length > 0 && issues.length < issueTotal ? [t('ov.fold.more', {n: issues.length, total: issueTotal})] : []),
    ].join('\n')
    const foldLabel =
      fold === 'stalled'
        ? t('ov.fold.stalled', {n: fmt(failedCount)})
        : fold === 'idle'
          ? t('ov.fold.unreadable', {n: unreadable})
          : totalSessions === 0
            ? t('ov.fold.starting')
            : t('ov.fold.progress', {n: coveredCount, total: totalSessions})
    const retryFold = (): void => {
      setRetrying(true)
      void retryBackfill().finally(() => {
        setRetrying(false)
      })
    }
    const pageValue = pageState.data?.page ?? null
    const pageIndex = pageValue?.index ?? 0
    const pageCount = pageValue?.count ?? 1
    const listTotal = pageValue?.total ?? 0
    const scopeTotal = pageValue?.scopeTotal ?? 0
    const rows = useMemo<OverviewCardRow[]>(() => (pageValue?.items ?? []).map(row => ({...row, current: currentId === row.id})), [pageValue, currentId])
    const chips = useMemo(() => {
      const base = pageValue?.groups ?? []
      return group !== null && !base.some(chip => chip.key === group) ? [...base, {key: group, count: 0}] : base
    }, [pageValue, group])
    const teamTiming = summary?.timing ?? null
    const days = useMemo<Record<string, DayTotals>>(() => {
      const out: Record<string, DayTotals> = {}
      for (const entry of daysState.data?.days ?? []) {
        out[entry.key] = {tokens: entry.tokens, sessions: entry.sessions, cost: entry.costUsd === null ? null : toCurrency(entry.costUsd, currency)}
      }
      return out
    }, [daysState.data, currency])
    const tokenParts = useMemo(() => {
      const parts = summary?.tokenParts ?? null
      if (parts === null) return null
      let total = 0
      const shown: {key: string; color: string; value: number}[] = []
      for (const part of parts) {
        if (!(part.value > 0)) continue
        total += part.value
        shown.push({key: part.key, color: RING_COLOR[part.key] ?? 'var(--color-slate-400)', value: part.value})
      }
      return {parts: shown, total}
    }, [summary])
    const skillStats = useMemo(() => [...(skillsState.data?.tally.stats ?? [])], [skillsState.data])
    const toolStats = useMemo(() => [...(toolsState.data?.tally.stats ?? [])], [toolsState.data])
    const commandStats = useMemo(() => [...(cmdsState.data?.tally.stats ?? [])], [cmdsState.data])
    const projectStats = useMemo(() => [...(projectsState.data?.projects ?? [])], [projectsState.data])
    const series = summary?.series ?? null
    const tallyCards: readonly {kind: TallyCardKind; field: TallyField; stats: TallyStat[]}[] = [
      {kind: 'tool', field: 'tools', stats: toolStats},
      {kind: 'command', field: 'cmds', stats: commandStats},
    ]
    const summaryLoading = awaitingValueOf(summaryState)
    const daysLoading = awaitingValueOf(daysState)
    const pageLoading = awaitingValueOf(pageState)
    const busy = summaryState.pending || daysState.pending || pageState.pending
    const pickPreset = (range: OverviewRange): void => {
      setPicked(range)
      setCustom(null)
      setDay(null)
      const state = settings.store.getSnapshot()
      if (state.status === 'ready' && state.writable) settings.set('defaultOverviewRange', range)
    }
    const openOne = (id: string): void => {
      openSessionVia(ctx, id)
    }
    const sessionsLabel = t('ov.kpi.allSessions')
    const sessionsSub = summary === null ? '—' : t('ov.kpi.inclArchived', {n: summary.archivedScoped})

    return (
      <section className={`lc-ov-page${busy ? ' lc-ov-busy' : ''}`} aria-label={t('ov.title')} aria-busy={busy || undefined} {...zoneProps}>
        {bubble}
        <div className="lc-ov-pagescroll">
          <div className="lc-ov-pagecontent">
            <div className="lc-ov-pagehead" data-window-drag>
              <h1 className="lc-ov-pagetitle">{t('ov.title')}</h1>
              <button
                type="button"
                className="lc-ov-settings"
                title={t('plugin.settingsOpen')}
                onClick={() => {
                  openPluginSettings(ctx)
                }}
              >
                <IconSettings size={14} />
                {t('plugin.settings')}
              </button>
              <BalanceCapsule />
              <UpdatePill />
              {backfill !== null &&
                (fold !== 'idle' || unreadable > 0) &&
                (retryable ? (
                  <button
                    type="button"
                    className="lc-ov-folding lc-ov-folding-action"
                    title={foldTip}
                    aria-label={`${foldLabel}, ${t('ov.fold.retry')}`}
                    aria-busy={retrying || undefined}
                    disabled={retrying}
                    onClick={retryFold}
                  >
                    {foldLabel}
                  </button>
                ) : (
                  <span className="lc-ov-folding" title={foldTip}>
                    {foldLabel}
                  </span>
                ))}
              <div className="lc-ov-headctl">
                {day !== null && (
                  <button
                    type="button"
                    className="lc-ov-day-chip"
                    title={t('ov.list.dayClear')}
                    onClick={() => {
                      setDay(null)
                    }}
                  >
                    {t('ov.list.dayFilter', {day})} ×
                  </button>
                )}
                <DateRange
                  value={span}
                  picked={custom !== null}
                  onChange={next => {
                    setCustom(next)
                    setDay(null)
                  }}
                  today={hostToday}
                  locale={activeLocale()}
                />
                <div className="lc-gran lc-ov-range" role="group" aria-label={t('ov.range.label')}>
                  {RANGES.map(r => (
                    <button
                      key={r}
                      type="button"
                      className={`lc-gran-btn${custom === null && preset === r ? ' lc-gran-on' : ''}`}
                      aria-pressed={custom === null && preset === r}
                      onClick={() => {
                        pickPreset(r)
                      }}
                    >
                      {t(`ov.range.${r}`)}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {pageValue === null && pageState.error ? (
              <div className="lc-empty">{t('ov.unavailable')}</div>
            ) : (
              <>
                <div className="lc-ov-first">
                  <div className="lc-ov-kpis">
                    <div className="lc-stat lc-ov-kpi">
                      <span className="lc-stat-label">{sessionsLabel}</span>
                      <span className="lc-stat-value">{summary === null ? '—' : summary.sessions}</span>
                      <span className="lc-stat-sub">{sessionsSub}</span>
                    </div>
                    <div className="lc-stat lc-ov-kpi">
                      <span className="lc-stat-label">{t('ov.kpi.tokens')}</span>
                      <span className="lc-stat-value">{summary === null ? '—' : fmt(summary.tokens)}</span>
                      <span className="lc-stat-sub">
                        {t('stats.turns')} {summary === null ? '—' : fmt(summary.turns)}
                      </span>
                    </div>
                    <div className="lc-stat lc-ov-kpi">
                      <span className="lc-stat-label">{t('stats.cost')}</span>
                      <span className="lc-stat-value">{summary === null || summary.costUsd === null ? '—' : formatCost(toCurrency(summary.costUsd, currency), currency)}</span>
                      <span className="lc-stat-sub">{summary === null ? '—' : t('ov.kpi.pricedSub', {n: summary.costSessions, total: summary.usageSessions})}</span>
                    </div>
                    <div className="lc-stat lc-ov-kpi">
                      <span className="lc-stat-label">{t('stats.cacheHit')}</span>
                      <span className="lc-stat-value">{summary === null || summary.cacheHit === null ? '—' : `${summary.cacheHit}%`}</span>
                      <span className="lc-stat-sub">{summary === null ? '—' : t('ov.kpi.sessionsSub', {n: summary.usageSessions})}</span>
                    </div>
                    <div className="lc-stat lc-ov-kpi">
                      <span className="lc-stat-label">{t('stats.toolCalls')}</span>
                      <span className="lc-stat-value">{summary === null ? '—' : fmt(summary.windowTiming.toolCalls)}</span>
                      <span className="lc-stat-sub">{summary === null ? '—' : t('ov.kpi.toolSub', {dur: fmtDuration(summary.windowTiming.toolsMs)})}</span>
                    </div>
                    <div className="lc-stat lc-ov-kpi">
                      <span className="lc-stat-label">{t('timing.total')}</span>
                      <span className="lc-stat-value">{summary === null ? '—' : fmtDuration(summary.windowTiming.activeMs)}</span>
                      <span className="lc-stat-sub">{summary === null ? '—' : t('ov.kpi.wallSub', {n: fmt(summary.windowTiming.calls)})}</span>
                    </div>
                  </div>
                  <OverviewUsage series={series} currency={currency} pending={summaryLoading} />
                  <div className="lc-card lc-ov-heat-card">
                    <div className="lc-card-title">
                      <span className="lc-card-title-text">
                        <IconGauge size={14} />
                        {t('ov.heat.title')}
                      </span>
                      <span className="lc-heat-ctl">
                        <span className="lc-card-sub">{t('ov.heat.sub')}</span>
                        <div className="lc-gran" role="group" aria-label={t('ov.heat.metric')}>
                          {METRICS.map(m => (
                            <button
                              key={m}
                              type="button"
                              className={`lc-gran-btn${metric === m ? ' lc-gran-on' : ''}`}
                              aria-pressed={metric === m}
                              onClick={() => {
                                setMetric(m)
                              }}
                            >
                              {t(`ov.heat.metric.${m}`)}
                            </button>
                          ))}
                        </div>
                      </span>
                    </div>
                    <Heatmap days={days} metric={metric} selected={day} onSelect={setDay} today={hostToday} pending={daysLoading} />
                  </div>
                </div>
                <div className="lc-ov-stats">
                  <OverviewTokens tokens={tokenParts} pending={summaryLoading} linkKey={cardLink.tokenLink} onLink={cardLink.onTokenHover} />
                  <StatsTiming timing={teamTiming} linkKey={cardLink.timingLink} onLink={cardLink.onTimingHover} />
                </div>
                <div className="lc-ov-body" ref={bodyRef}>
                  {bodyMounted ? (
                    <>
                      <div className="lc-ov-tiles">
                        <OverviewProjects stats={projectStats} scope={t('ov.scope.lifetime')} selected={group} onSelect={setGroup} pending={awaitingValueOf(projectsState)} />
                        <OverviewSkills
                          stats={skillStats}
                          scope={t('ov.scope.lifetime')}
                          selected={pick !== null && pick.field === 'skills' ? pick.name : null}
                          onSelect={name => {
                            setPick(name === null ? null : {field: 'skills', name})
                          }}
                          catalog={catalog}
                          pending={awaitingValueOf(skillsState)}
                        />
                        {tallyCards.map(card => (
                          <OverviewTally
                            key={card.kind}
                            kind={card.kind}
                            stats={card.stats}
                            scope={t('ov.scope.lifetime')}
                            selected={pick !== null && pick.field === card.field ? pick.name : null}
                            onSelect={name => {
                              setPick(name === null ? null : {field: card.field, name})
                            }}
                            pending={card.kind === 'tool' ? awaitingValueOf(toolsState) : awaitingValueOf(cmdsState)}
                          />
                        ))}
                      </div>

                      <div className="lc-ov-list">
                        <div className="lc-ov-list-head">
                          <span className="lc-ov-list-title">{t('ov.list.title')}</span>
                          <span className="lc-ov-list-count">{listTotal}</span>
                          {pick !== null && (
                            <button
                              type="button"
                              className="lc-ov-day-chip"
                              title={t(PICK_FILTER[pick.field].clear)}
                              onClick={() => {
                                setPick(null)
                              }}
                            >
                              {t(PICK_FILTER[pick.field].label, {name: pick.name})} ×
                            </button>
                          )}
                          <ClearableInput className="lc-ov-search" type="search" value={query} placeholder={t('ov.list.search')} clearLabel={t('field.clear')} onChange={setQuery} />
                          <StepPick
                            value={coverage}
                            options={COVERAGE.map(c => ({value: c, label: t(`ov.cover.${c}`)}))}
                            ariaLabel={t('ov.cover.label')}
                            onChange={next => {
                              setCoverage(next as OverviewCoverage)
                            }}
                          />
                          <div className="lc-gran" role="group" aria-label={t('ov.list.sortLabel')}>
                            {SORTS.map(s => (
                              <button
                                key={s}
                                type="button"
                                className={`lc-gran-btn${sort === s ? ' lc-gran-on' : ''}`}
                                aria-pressed={sort === s}
                                onClick={() => {
                                  setSort(s)
                                }}
                              >
                                {t(`ov.list.sort.${s}`)}
                              </button>
                            ))}
                          </div>
                        </div>

                        {pageValue !== null && (
                          <div className="lc-ov-groups" role="group" aria-label={t('ov.group.label')}>
                            <button
                              type="button"
                              className={`lc-ov-chip${group === null ? ' lc-ov-chip-on' : ''}`}
                              onClick={() => {
                                setGroup(null)
                              }}
                            >
                              {t('ov.group.all')}
                              <span className="lc-ov-chip-n">{scopeTotal}</span>
                            </button>
                            {chips.map(c => (
                              <button
                                key={c.key}
                                type="button"
                                className={`lc-ov-chip${group === c.key ? ' lc-ov-chip-on' : ''}`}
                                onClick={() => {
                                  setGroup(group === c.key ? null : c.key)
                                }}
                              >
                                {c.key === UNGROUPED_KEY ? t('ov.group.ungrouped') : c.key}
                                <span className="lc-ov-chip-n">{c.count}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {pageLoading ? (
                          <div className="lc-ov-grid" aria-hidden="true">
                            {SESSION_SKELETON.map(i => (
                              <div key={i} className="lc-card lc-ov-skel-card" />
                            ))}
                          </div>
                        ) : rows.length === 0 ? (
                          <div className="lc-empty">{t((summary?.sessionsTotal ?? 0) === 0 ? 'ov.list.empty' : 'ov.list.noMatch')}</div>
                        ) : (
                          <>
                            <div className="lc-ov-grid">
                              {rows.map(row => (
                                <OverviewCard
                                  key={row.id}
                                  row={row}
                                  {...(row.group === undefined ? {} : {group: row.group})}
                                  costLabel={cardCostOf(row, currency)}
                                  now={nowForCards}
                                  onOpen={openOne}
                                />
                              ))}
                            </div>
                            {pageCount > 1 && (
                              <div className="lc-ov-pager" role="navigation" aria-label={t('ov.list.pager')}>
                                <button
                                  type="button"
                                  className="lc-ov-pager-btn"
                                  disabled={pageIndex === 0}
                                  aria-label={t('ov.list.prev')}
                                  onClick={() => {
                                    setPage(pageIndex - 1)
                                  }}
                                >
                                  ‹
                                </button>
                                <span className="lc-ov-pager-n">{t('ov.list.page', {n: pageIndex + 1, total: pageCount})}</span>
                                <button
                                  type="button"
                                  className="lc-ov-pager-btn"
                                  disabled={pageIndex === pageCount - 1}
                                  aria-label={t('ov.list.next')}
                                  onClick={() => {
                                    setPage(pageIndex + 1)
                                  }}
                                >
                                  ›
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="lc-ov-tiles">
                        <div className="lc-card lc-deferred-skeleton lc-ov-tile" aria-hidden="true" />
                        <div className="lc-card lc-deferred-skeleton lc-ov-tile" aria-hidden="true" />
                        <div className="lc-card lc-deferred-skeleton lc-ov-tile" aria-hidden="true" />
                        <div className="lc-card lc-deferred-skeleton lc-ov-tile" aria-hidden="true" />
                      </div>
                      <div className="lc-ov-grid" aria-hidden="true">
                        {SESSION_SKELETON.map(i => (
                          <div key={i} className="lc-card lc-ov-skel-card" />
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </section>
    )
  }

  return function OverviewPanel(props: OverviewPanelProps): ReactElement | null {
    return (
      <ErrorBoundary>
        <OverviewBody key={seatKeyOf(props)} {...props} />
      </ErrorBoundary>
    )
  }
}

function cardCostOf(row: OverviewCardRow, currency: CostCurrency): string {
  return row.costUsd === null ? '—' : formatCost(toCurrency(row.costUsd, currency), currency)
}
