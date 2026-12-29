import {useCallback, useMemo, useRef, useState, type ReactElement} from 'react'
import {parseCallArgs} from '../callSummary'
import {fmt} from '../format'
import type {Translate} from '../i18n'
import {isProgramToolName, normalizeSubCalls, type CallSubCalls} from '../ptcSubCalls'
import type {AttachmentKit} from './attachments'
import {BlocksBody, ToolCallArgs, ToolCallCard, type DetailLabels} from './browserToolCard'
import {SubCallsBody} from './browserToolResult'
import {fetchMissNote, useFetchOnMiss} from './fetchOnMiss'
import type {RichKit} from './richText'

const NO_SUB_CALLS: readonly unknown[] = []

export interface CallInnerLoader {
  cutSeqFor: (anchorSeq: number) => number
  scope?: string
  fetch?: (callId: string, cutSeq: number) => Promise<CallSubCalls | null>
}

interface ProgramCallCardProps {
  name: string
  callId?: string
  anchorSeq?: number
  argsRaw: unknown
  inner?: CallSubCalls
  innerLoader?: CallInnerLoader
  rich: RichKit
  att: AttachmentKit
  labels: DetailLabels
  t: Translate
  workspace?: string
}

export function ProgramCallCard(props: ProgramCallCardProps): ReactElement {
  const {name, callId, anchorSeq = 0, argsRaw, inner, innerLoader, rich, att, labels, t, workspace} = props
  const args = useMemo(() => parseCallArgs(argsRaw), [argsRaw])
  const codeText = args !== null && typeof args.code === 'string' ? args.code : null
  const description = args !== null && typeof args.description === 'string' && args.description !== '' ? args.description : undefined
  const showCodePre = codeText !== null && codeText !== ''
  const extraJson = useMemo(() => {
    if (args === null) return null
    const rest = Object.fromEntries(Object.entries(args).filter(([k]) => !(k === 'code' && showCodePre) && !(k === 'description' && description !== undefined)))
    return Object.keys(rest).length > 0 ? JSON.stringify(rest) : null
  }, [args, description, showCodePre])
  const fallbackArgsRaw = typeof argsRaw === 'string' && argsRaw !== '' ? argsRaw : args !== null ? JSON.stringify(args) : null
  const cutSeq = innerLoader !== undefined ? innerLoader.cutSeqFor(anchorSeq) : 0
  const innerFetchFn = innerLoader?.fetch
  const canFetchInner = inner === undefined && callId !== undefined && innerFetchFn !== undefined && cutSeq > 0
  const hasInnerView = inner !== undefined || canFetchInner
  const [mode, setMode] = useState<'inner' | 'code' | null>(null)
  const fetchKey = inner === undefined && innerLoader?.fetch !== undefined && callId !== undefined && cutSeq > 0 ? anchorSeq : null
  const cutSeqRef = useRef(cutSeq)
  cutSeqRef.current = cutSeq
  const lazyFetch = useCallback(
    (): Promise<CallSubCalls | null> => (callId !== undefined && innerFetchFn !== undefined ? innerFetchFn(callId, cutSeqRef.current) : Promise.resolve(null)),
    [callId, innerFetchFn],
  )
  const lazy = useFetchOnMiss(fetchKey, lazyFetch, 'dsh-context: inner call lookup failed', innerLoader?.scope)
  const lazyEntry = fetchKey !== null ? lazy.values.get(fetchKey) : undefined
  const activeInner = inner ?? lazyEntry
  const subNodes = useMemo(() => normalizeSubCalls(activeInner !== undefined ? activeInner.subCalls : NO_SUB_CALLS, activeInner?.truncated === true), [activeInner])
  const autoMode = activeInner !== undefined && subNodes.total > 0 ? 'inner' : 'code'
  const effectiveMode = hasInnerView ? (mode ?? autoMode) : 'code'
  return (
    <div className="lc-ptc-view lc-program-call">
      <div className="lc-program-head">
        <span className="lc-program-name" title={name}>
          {name}
        </span>
        {description !== undefined ? (
          <span className="lc-program-desc" title={description}>
            {description}
          </span>
        ) : null}
      </div>
      {hasInnerView ? (
        <div className="lc-ptc-bar">
          <span className="lc-gran" role="group" title={t('browser.ptcCodeViewTip')} aria-label={t('browser.ptcCodeViewTip')}>
            <button
              type="button"
              className={`lc-gran-btn${effectiveMode === 'inner' ? ' lc-gran-on' : ''}`}
              aria-pressed={effectiveMode === 'inner'}
              onClick={() => {
                setMode('inner')
              }}
            >
              {t('browser.ptcInner')}
              <span className="lc-kind-n" title={subNodes.truncated ? t('browser.ptcTruncatedTip') : undefined}>
                {activeInner !== undefined ? `${fmt(subNodes.total)}${subNodes.truncated ? '+' : ''}` : lazy.state === 'absent' ? '—' : '…'}
              </span>
            </button>
            <button
              type="button"
              className={`lc-gran-btn${effectiveMode === 'code' ? ' lc-gran-on' : ''}`}
              aria-pressed={effectiveMode === 'code'}
              onClick={() => {
                setMode('code')
              }}
            >
              {t('browser.ptcCode')}
            </button>
          </span>
        </div>
      ) : null}
      {effectiveMode === 'inner' ? (
        activeInner !== undefined ? (
          <SubCallsBody nodes={subNodes.nodes} total={subNodes.total} rich={rich} att={att} labels={labels} t={t} workspace={workspace} />
        ) : lazy.state === 'failed' ? (
          <div className="lc-br-note">{fetchMissNote(t, innerFetchFn, lazy.state, lazy.retry, 'browser.headerMetaOnly')}</div>
        ) : lazy.state === 'absent' ? (
          <div className="lc-br-note">
            {t('browser.ptcInnerPending')}{' '}
            <button
              type="button"
              className="lc-br-retry"
              onClick={() => {
                lazy.retry()
              }}
            >
              {t('error.retry')}
            </button>
          </div>
        ) : (
          <div className="lc-br-note">{t('browser.loading')}</div>
        )
      ) : (
        <div className="lc-program-code-box">
          {showCodePre ? (
            <>
              <pre className="lc-ts-desc-body lc-program-code">{codeText}</pre>
              {extraJson !== null ? <ToolCallArgs argsRaw={extraJson} /> : null}
            </>
          ) : fallbackArgsRaw !== null ? (
            <ToolCallArgs argsRaw={fallbackArgsRaw} />
          ) : null}
        </div>
      )}
    </div>
  )
}

export function AssistantBlocksBody(props: {
  blocks: readonly unknown[]
  anchorSeq?: number
  rich: RichKit
  att: AttachmentKit
  labels: DetailLabels
  t: Translate
  workspace?: string
  innerByCall?: ReadonlyMap<string, CallSubCalls>
  innerLoader?: CallInnerLoader
}): ReactElement {
  const {rich, att, labels, t, workspace, innerByCall, innerLoader, anchorSeq = 0} = props
  const renderToolCall = useCallback(
    (callName: string, argsRaw: unknown, callId: string | undefined, key: string): ReactElement => {
      if (!isProgramToolName(callName)) return <ToolCallCard key={key} name={callName} argsRaw={argsRaw} />
      const entry = callId === undefined ? undefined : innerByCall?.get(callId)
      return (
        <ProgramCallCard
          key={key}
          name={callName}
          callId={callId}
          anchorSeq={anchorSeq}
          argsRaw={argsRaw}
          inner={entry}
          innerLoader={innerLoader}
          rich={rich}
          att={att}
          labels={labels}
          t={t}
          workspace={workspace}
        />
      )
    },
    [rich, att, labels, t, workspace, innerByCall, innerLoader, anchorSeq],
  )
  return <BlocksBody blocks={props.blocks} textLabel={labels.answer} rich={rich} att={att} labels={labels} renderToolCall={renderToolCall} />
}
