import type { Dispatch, ReactElement, SetStateAction } from 'react'
import type { Translate } from '../i18n'
import { METRIC_TEXT, TIMELINE_METRICS, metricOfChoice, type TimelineMetric } from '../timelineMetric'
import { StepPick } from './browserPick'
import { TimelineIcon } from './timelineIcon'

export interface TimelineHeaderProps {
  t: Translate
  dna: boolean
  adaptive: boolean
  overview: boolean
  granularity: 'step' | 'turn'
  timelineMode: 'total' | 'delta'
  metric: TimelineMetric | null
  setDna: Dispatch<SetStateAction<boolean>>
  setAdaptive: Dispatch<SetStateAction<boolean>>
  setOverview: Dispatch<SetStateAction<boolean>>
  setGranularity: Dispatch<SetStateAction<'step' | 'turn'>>
  switchTimelineMode: (mode: 'total' | 'delta') => void
  setMetric: Dispatch<SetStateAction<TimelineMetric | null>>
}

export function TimelineHeader(props: TimelineHeaderProps): ReactElement {
  const { t, dna, adaptive, overview, granularity, timelineMode, metric, setDna, setAdaptive, setOverview, setGranularity, switchTimelineMode, setMetric } = props
  return (
    <div className="lc-card-title">
      <span className="lc-card-title-text">
        <TimelineIcon />
        {t('timeline.title')}
      </span>
      <span className="lc-gran lc-timeline-mods" role="group">
        <button
          type="button"
          className={`lc-gran-btn${dna ? ' lc-gran-on' : ''}`}
          aria-pressed={dna}
          title={t('timeline.dnaTip')}
          onClick={() => {
            const on = !dna
            setDna(on)
            if (on) setOverview(false)
          }}
        >
          {t('timeline.dna')}
        </button>
        <button
          type="button"
          className={`lc-gran-btn${adaptive ? ' lc-gran-on' : ''}`}
          aria-pressed={adaptive}
          title={t('timeline.adaptiveHint')}
          onClick={() => {
            const on = !adaptive
            setAdaptive(on)
            if (on) setOverview(false)
          }}
        >
          {t('timeline.adaptive')}
        </button>
        <button
          type="button"
          className={`lc-gran-btn${overview ? ' lc-gran-on' : ''}`}
          aria-pressed={overview}
          title={t('timeline.overviewTip')}
          onClick={() => {
            const on = !overview
            setOverview(on)
            if (on) {
              setDna(false)
              setAdaptive(false)
            }
          }}
        >
          {t('timeline.overview')}
        </button>
      </span>
      <span className="lc-timeline-metric">
        <StepPick
          value={metric ?? 'none'}
          options={[
            ...TIMELINE_METRICS.map(id => ({ value: id, label: t(METRIC_TEXT[id].label), title: t(METRIC_TEXT[id].tip) })),
            { value: 'none', label: t('timeline.none'), title: t('timeline.noneTip'), ariaLabel: t('timeline.noneAria') },
          ]}
          ariaLabel={t('timeline.metric')}
          onChange={next => {
            setMetric(metricOfChoice(next))
          }}
        />
      </span>
      <div className="lc-timeline-ctl">
        <div className="lc-gran">
          <button
            className={`lc-gran-btn${granularity === 'step' ? ' lc-gran-on' : ''}`}
            aria-pressed={granularity === 'step'}
            onClick={() => {
              setGranularity('step')
            }}
          >
            {t('gran.step')}
          </button>
          <button
            className={`lc-gran-btn${granularity === 'turn' ? ' lc-gran-on' : ''}`}
            aria-pressed={granularity === 'turn'}
            onClick={() => {
              setGranularity('turn')
            }}
          >
            {t('gran.turn')}
          </button>
        </div>
        <div className="lc-gran" title={t('gran.modeHint')}>
          <button
            className={`lc-gran-btn${timelineMode === 'total' ? ' lc-gran-on' : ''}`}
            aria-pressed={timelineMode === 'total'}
            onClick={() => {
              switchTimelineMode('total')
            }}
          >
            {t('gran.total')}
          </button>
          <button
            className={`lc-gran-btn${timelineMode === 'delta' ? ' lc-gran-on' : ''}`}
            aria-pressed={timelineMode === 'delta'}
            onClick={() => {
              switchTimelineMode('delta')
            }}
          >
            {t('gran.delta')}
          </button>
        </div>
      </div>
    </div>
  )
}
