import { useId, useRef, type MutableRefObject, type PointerEvent, type ReactElement } from 'react'
import type { SubagentListRow } from '../agentTree'
import { relativeTime } from '../format'
import { nameColorOf } from '../nameColor'
import { IconSkill } from '../primitives'
import { tallyEntriesOf } from '../tallySort'
import type { ViewKit } from '../viewkit'
import { shareOf } from './overviewTally'
import { PanelTip } from './tip'

export interface PanelTallyRow {
  name: string
  n: number
}

export interface PanelTally {
  rows: PanelTallyRow[]
  rest: number
  total: number
}

export function panelTallyOf(tally: Record<string, number> | undefined): PanelTally {
  const sorted = tallyEntriesOf(tally)
  return { rows: sorted.slice(0, 5).map(([name, n]) => ({ name, n })), rest: Math.max(0, sorted.length - 5), total: sorted.reduce((sum, [, n]) => sum + n, 0) }
}

interface TipBase {
  title: string
  total: string
  empty: string
}

export type PanelStatTip = TipBase &
  (
    | { kind: 'tally'; items: string; rows: PanelTallyRow[]; rest: number; calls?: boolean; program?: string; warning?: string }
    | { kind: 'skills'; names: string[] }
    | { kind: 'agents'; agents: SubagentListRow[] }
  )

export interface ContextPanelStatProps {
  label: string
  value: string
  separator: boolean
  topRef: MutableRefObject<HTMLElement | null>
  onOpen: () => void
  tip: PanelStatTip
  shown: boolean
  onPreview: () => void
  onHide: () => void
  onFocus: () => void
  onBlur: () => void
}

const LIST_ROWS = 5

function containPointer(event: PointerEvent<HTMLDivElement>): void {
  event.stopPropagation()
}

export function makeContextPanelStat(kit: ViewKit): (props: ContextPanelStatProps) => ReactElement {
  const { t, fmt } = kit
  function TipBody(props: { tip: PanelStatTip }): ReactElement {
    const { tip } = props
    const names = tip.kind === 'skills' ? tip.names.slice(-LIST_ROWS).reverse() : []
    const agents = tip.kind === 'agents' ? tip.agents.slice(0, LIST_ROWS) : []
    const rows = tip.kind === 'tally' ? tip.rows : []
    const max = rows.reduce((top, row) => Math.max(top, row.n), 0)
    const hidden = tip.kind === 'skills' ? Math.max(0, tip.names.length - names.length) : tip.kind === 'agents' ? Math.max(0, tip.agents.length - agents.length) : tip.rest
    const empty = rows.length + names.length + agents.length === 0
    return (
      <>
        <div className="lc-psec-stat-tip-head">
          <span>{tip.title}</span>
          {tip.kind === 'tally' ? (
            <span className="lc-psec-stat-tip-summary">
              <b>{tip.items}</b> <span>{t('panel.tip.items')}</span> <i>·</i> <b>{tip.total}</b> <span>{t(tip.calls === true ? 'panel.tip.calls' : 'panel.tip.runs')}</span>
            </span>
          ) : tip.kind === 'skills' ? (
            <span className="lc-psec-stat-tip-summary">
              <b>{tip.total}</b> <span>{t('panel.tip.items')}</span>
            </span>
          ) : (
            <span className="lc-psec-stat-tip-summary">
              <b>{tip.total}</b>
            </span>
          )}
        </div>
        {tip.kind === 'tally' && (tip.program !== undefined || tip.warning !== undefined) ? (
          <div className="lc-psec-stat-tip-notes">
            {tip.program !== undefined ? <span>{tip.program}</span> : null}
            {tip.warning !== undefined ? <span className="lc-psec-stat-tip-warn">{tip.warning}</span> : null}
          </div>
        ) : null}
        {empty ? <div className="lc-psec-stat-tip-empty">{tip.empty}</div> : null}
        {rows.length > 0 ? (
          <div className="lc-psec-rank-rows">
            {rows.map(row => {
              const color = nameColorOf(row.name)
              return (
                <div className="lc-psec-rank" key={row.name}>
                  <div className="lc-psec-rank-meta">
                    <span className="lc-psec-rank-name">
                      <i style={{ background: color }} />
                      {row.name}
                    </span>
                    <b>×{fmt(row.n)}</b>
                  </div>
                  <span className="lc-psec-rank-track" aria-hidden="true">
                    <i style={{ width: `${shareOf(row.n, max)}%`, background: color }} />
                  </span>
                </div>
              )
            })}
          </div>
        ) : null}
        {names.length > 0 ? (
          <div className="lc-psec-skill-rows">
            {names.map(name => (
              <div className="lc-psec-skill-row" key={name}>
                <IconSkill size={12} />
                <span>{name}</span>
              </div>
            ))}
          </div>
        ) : null}
        {agents.length > 0 ? (
          <div className="lc-psec-agent-rows">
            {agents.map(agent => (
              <div className="lc-psec-agent-row" key={agent.id}>
                <i className={agent.running ? 'lc-psec-agent-dot lc-psec-agent-dot-on' : 'lc-psec-agent-dot'} aria-hidden="true" />
                <span className="lc-psec-agent-name">{agent.label}</span>
                <span className={agent.running ? 'lc-psec-agent-state lc-psec-agent-state-on' : 'lc-psec-agent-state'}>
                  {agent.running ? t('agents.running') : `${t('fleet.pulse.idle')} · ${relativeTime(t, agent.updatedAt, Date.now())}`}
                </span>
              </div>
            ))}
          </div>
        ) : null}
        <div className="lc-psec-stat-tip-foot">
          <span>{hidden > 0 ? t('stats.toolsMore', { n: fmt(hidden) }) : ''}</span>
          <span>{t('panel.tip.open')}</span>
        </div>
      </>
    )
  }
  return function ContextPanelStat(props: ContextPanelStatProps): ReactElement {
    const anchorRef = useRef<HTMLButtonElement | null>(null)
    const tipRef = useRef<HTMLDivElement | null>(null)
    const id = useId()
    return (
      <span className="lc-psec-unit">
        <button
          ref={anchorRef}
          type="button"
          className="lc-psec-stat lc-psec-link"
          aria-describedby={props.shown ? id : undefined}
          onMouseEnter={props.onPreview}
          onMouseLeave={props.onHide}
          onFocus={props.onFocus}
          onBlur={props.onBlur}
          onClick={props.onOpen}
        >
          <b>{props.value}</b> {props.label}
          {props.tip.kind === 'tally' && props.tip.warning !== undefined ? (
            <i className="lc-psec-stat-warn" aria-hidden="true">
              !
            </i>
          ) : null}
        </button>
        <PanelTip
          content={{}}
          wrapRef={anchorRef}
          topRef={props.topRef}
          tipRef={tipRef}
          className="lc-tip lc-bar-tip lc-psec-stat-tip"
          shown={props.shown}
          leftPct={0}
          align="start"
          id={id}
          onMouseEnter={props.onPreview}
          onMouseLeave={props.onHide}
          onPointerDown={containPointer}
        >
          <TipBody tip={props.tip} />
        </PanelTip>
        {props.separator ? (
          <span className="lc-psec-sep" aria-hidden="true">
            ·
          </span>
        ) : null}
      </span>
    )
  }
}
