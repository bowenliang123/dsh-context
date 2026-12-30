import type {ReactNode} from 'react'
import type {SurfaceNode} from '../../shared/types'
import {fmt} from '../format'
import type {Translate} from '../i18n'
import {assistantSubTallyOf, type InnerSubTally} from '../ptcSubCalls'
import type {ConversationNodeLike} from '../seats'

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
      {err > 0 ? <span className="lc-br-tag lc-ptc-err-tag" title={t('browser.ptcRowErrTip', {n: fmt(err)})}>{`!${fmt(err)}`}</span> : null}
    </span>
  )
}

export function assistantSubRowTags(n: SurfaceNode, conv: ConversationNodeLike | undefined, tallies: ReadonlyMap<string, InnerSubTally>, t: Translate): ReactNode | null {
  const tally = assistantSubTallyOf(conv, tallies)
  return tally === null ? null : subRowTags({...n, cat: 'tool', tool: tally.tool, subTools: tally.subTools, subTotal: tally.subTotal, subErr: tally.subErr}, t)
}
