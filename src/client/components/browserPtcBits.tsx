import type {ReactNode} from 'react'
import type {ContextTimeline, SurfaceNode} from '../../shared/types'
import {fmt} from '../format'
import type {Translate} from '../i18n'
import {ptcNotesOf} from '../ptcNotes'

export function subRowTags(n: SurfaceNode, t: Translate): ReactNode | null {
  if (n.cat !== 'tool' || !Array.isArray(n.subTools) || n.subTools.length === 0) return null
  const chips = n.subTools.slice(0, 3)
  const itemsSum = n.subTools.reduce((sum, item) => sum + item.count, 0)
  const total = n.subTotal ?? itemsSum
  const err = n.subErr ?? 0
  const restCalls = Math.max(0, total - itemsSum)
  const extra = restCalls > 0 ? `\n${t('browser.ptcOtherInner', {n: fmt(restCalls)})}` : ''
  const tip = `${t('browser.ptcRowTip', {tool: n.tool ?? 'run_code', total: fmt(total), err: fmt(err)})}\n${n.subTools.map(item => `${item.name} ×${fmt(item.count)}`).join('\n')}${extra}`
  return (
    <span className="lc-ptc-row-tags" title={tip}>
      {chips.map(item => (
        <span key={item.name} className="lc-br-tag lc-ptc-inner-tag">
          {item.count > 1 ? `${item.name} ×${String(item.count)}` : item.name}
        </span>
      ))}
      <span className="lc-br-tag lc-ptc-total-tag">{`×${fmt(total)}`}</span>
      {err > 0 ? <span className="lc-br-tag lc-ptc-err-tag" title={t('browser.ptcRowErrTip', {n: fmt(err)})}>{`!${fmt(err)}`}</span> : null}
    </span>
  )
}

export function BrowserPtcNote(props: {data: ContextTimeline; t: Translate}): ReactNode {
  const notes = ptcNotesOf(props.t, fmt, props.data.ptcRuns, props.data.ptcInnerCalls, props.data.ptcIncomplete === true)
  if (notes.program === undefined && notes.warning === undefined) return null
  return (
    <div className="lc-br-ptc-summary">
      <span className="lc-ptc-sum-scope">{props.t('browser.ptcSessionScope')}</span>
      {notes.program !== undefined ? <span className="lc-ptc-sum-chip">{notes.program}</span> : null}
      {notes.warning !== undefined ? <span className="lc-ptc-sum-warn">{notes.warning}</span> : null}
    </div>
  )
}
