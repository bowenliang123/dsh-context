import {useMemo, useState, type ReactElement, type ReactNode} from 'react'
import type {SurfaceNode} from '../../shared/types'
import {parseCallArgs, summaryInArgs} from '../callSummary'
import {fmt, fmtDuration} from '../format'
import type {Translate} from '../i18n'
import {isProgramToolName, normalizeSubCalls, type SubCallNode} from '../ptcSubCalls'
import type {ConversationNodeLike} from '../seats'
import type {AttachmentKit} from './attachments'
import {BlocksBody, tailStatusOfBlocks, ToolCallArgs, ToolCallCard, toolErrOf, type DetailLabels} from './browserToolCard'
import type {RichKit} from './richText'

const SUB_AUTO_OPEN = 6

interface SharedSubProps {
  rich: RichKit
  att: AttachmentKit
  labels: DetailLabels
  t: Translate
  workspace?: string
}

function subStatusOf(view: SubCallNode, labels: DetailLabels, t: Translate): ReactNode {
  if (view.interrupted) {
    return (
      <span className="lc-ptc-status lc-ptc-interrupted">
        <i />
        {t('browser.ptcInterrupted')}
      </span>
    )
  }
  const tail = tailStatusOfBlocks(view.content)
  return labels.callState(view.isError || tail.fail, tail.exit)
}

function SubCallItemView(props: SharedSubProps & {view: SubCallNode; defaultOpen: boolean}) {
  const {view, defaultOpen, rich, att, labels, t, workspace} = props
  const [open, setOpen] = useState(defaultOpen)
  const summary = summaryInArgs(parseCallArgs(view.argsRaw), workspace)
  const dur = view.startTime !== undefined && view.endTime !== undefined && view.endTime >= view.startTime ? view.endTime - view.startTime : undefined
  const errText = [view.error?.code === 'interrupted' ? undefined : view.error?.code, view.error?.reason].filter(part => typeof part === 'string' && part !== '').join(' · ')
  return (
    <div className="lc-ptc-sub">
      <button
        type="button"
        className="lc-ptc-sub-head"
        aria-expanded={open}
        onClick={() => {
          setOpen(prev => !prev)
        }}
      >
        <span className={`lc-br-chev${open ? ' lc-br-chev-on' : ''}`} />
        <span className="lc-ptc-sub-name" title={view.name}>
          {view.name}
        </span>
        {summary !== null ? (
          <span className="lc-ptc-sub-summary" title={summary}>
            {summary}
          </span>
        ) : null}
        {dur !== undefined ? <span className="lc-ts-card-meta">{fmtDuration(dur)}</span> : null}
        {subStatusOf(view, labels, t)}
      </button>
      {open ? (
        <div className="lc-ptc-sub-body">
          <div className="lc-ptc-sub-args">
            <ToolCallArgs argsRaw={view.argsRaw} />
          </div>
          {errText !== '' ? <div className="lc-ptc-errline">{errText}</div> : null}
          {view.content.length > 0 ? (
            <div className="lc-ptc-sub-result">
              <BlocksBody blocks={view.content} textLabel={labels.result} rich={rich} att={att} labels={labels} plain />
            </div>
          ) : null}
          {view.children.length > 0 ? (
            <div className="lc-ptc-sub-nested">
              <SubCallTree nodes={view.children} rich={rich} att={att} labels={labels} t={t} workspace={workspace} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function SubCallsBody(props: SharedSubProps & {nodes: readonly SubCallNode[]; total: number}): ReactElement {
  return props.total > 0 ? (
    <SubCallTree nodes={props.nodes} rich={props.rich} att={props.att} labels={props.labels} t={props.t} workspace={props.workspace} />
  ) : (
    <div className="lc-br-note">{props.t('browser.ptcNoInner')}</div>
  )
}

function SubCallTree(props: SharedSubProps & {nodes: readonly SubCallNode[]}) {
  return (
    <div className="lc-ptc-list">
      {props.nodes.map((view, index) => (
        <SubCallItemView
          key={`${String(index)}:${view.key}`}
          view={view}
          defaultOpen={index < SUB_AUTO_OPEN}
          rich={props.rich}
          att={props.att}
          labels={props.labels}
          t={props.t}
          workspace={props.workspace}
        />
      ))}
    </div>
  )
}

export function ToolResultContent(props: SharedSubProps & {node: SurfaceNode; conv: ConversationNodeLike}) {
  const {node, conv, rich, att, labels, t, workspace} = props
  const subCalls = Array.isArray(conv.subCalls) ? conv.subCalls : []
  const normalized = useMemo(() => normalizeSubCalls(subCalls, conv.subCallsTruncated === true), [subCalls, conv.subCallsTruncated])
  const isPtc = isProgramToolName(node.tool) || normalized.total > 0
  const [mode, setMode] = useState<'inner' | 'model'>(normalized.total > 0 ? 'inner' : 'model')
  const {err, exit} = toolErrOf(node, conv)
  const modelBody = (
    <>
      {conv.call != null ? <ToolCallCard arrow="←" name={conv.call.name} argsRaw={conv.call.argsRaw} status={labels.callState(err, exit)} /> : null}
      {Array.isArray(conv.content) ? <BlocksBody blocks={conv.content} textLabel={labels.result} rich={rich} att={att} labels={labels} /> : null}
    </>
  )
  if (!isPtc) return modelBody
  return (
    <div className="lc-ptc-view">
      <div className="lc-ptc-bar">
        <span className="lc-gran" role="group" title={t('browser.ptcViewTip')} aria-label={t('browser.ptcViewTip')}>
          <button
            type="button"
            className={`lc-gran-btn${mode === 'inner' ? ' lc-gran-on' : ''}`}
            aria-pressed={mode === 'inner'}
            onClick={() => {
              setMode('inner')
            }}
          >
            {t('browser.ptcInner')}
            <span className="lc-kind-n" title={normalized.truncated ? t('browser.ptcTruncatedTip') : undefined}>{`${fmt(normalized.total)}${normalized.truncated ? '+' : ''}`}</span>
          </button>
          <button
            type="button"
            className={`lc-gran-btn${mode === 'model' ? ' lc-gran-on' : ''}`}
            aria-pressed={mode === 'model'}
            onClick={() => {
              setMode('model')
            }}
          >
            {t('browser.ptcModel')}
          </button>
        </span>
      </div>
      {mode === 'inner' ? <SubCallsBody nodes={normalized.nodes} total={normalized.total} rich={rich} att={att} labels={labels} t={t} workspace={workspace} /> : modelBody}
    </div>
  )
}
