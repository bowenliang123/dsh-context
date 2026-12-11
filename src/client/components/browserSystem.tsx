import {
  useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode,
} from 'react'
import { MarkdownText, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HeaderEpochContent, SystemPromptNode } from '../../shared/types'
import { changedPromptOf, effectivePromptOf, effectiveTextOf, type EffectiveSection, type PromptChange } from '../../shared/effectivePrompt'
import { charParts, textDiff } from '../../shared/promptDiff'
import { estimateSystemContent } from '../../shared/estimate'
import type { Translate } from '../i18n'
import { markMatches, type RichKit } from './richText'
import { TextSection, RowToolbar } from './browserToolCard'
import { IconCheck, IconChevronDown, IconChevronUp, IconCopy } from '../primitives'

interface SystemStamp {
  turn: number
  step: number
  pending: boolean
}

type SystemElemRow = (
  key: string, tag: ReactNode | null, preview: string,
  tokens: number, time: number | undefined, body: ReactNode,
  err?: boolean, trailing?: ReactNode, stamp?: SystemStamp | null,
  opts?: { open?: boolean; onHover?: (over: boolean) => void; tabIndex?: number; rowRef?: (el: HTMLElement | null) => void },
) => ReactElement

export function makeSystemText(kit: {
  t: Translate
  catLabel: (key: string) => string
  rich: RichKit
  lines: (n: number) => string
}): {
  previewOf: (content: ReadonlyMap<number, HeaderEpochContent>, sys: SystemPromptNode, index: number) => string
  bodyOf: (content: ReadonlyMap<number, HeaderEpochContent>, note: ReactNode, sys: SystemPromptNode) => ReactNode
} {
  const { t, catLabel, rich, lines } = kit
  return {
    previewOf(content, sys, index) {
      const text = content.get(sys.seq)?.system?.replace(/\s+/g, ' ').trim().slice(0, 80) ?? ''
      const label = t('browser.systemVersion', { n: index + 1 })
      return text === '' ? label : `${label} · ${text}`
    },
    bodyOf(content, note, sys) {
      const epoch = content.get(sys.seq)
      if (epoch === undefined) return <div className="lc-br-note">{note}</div>
      if (epoch.system === undefined) return <div className="lc-br-note">{t('browser.noSystem')}</div>
      return <TextSection label={catLabel('system')} text={epoch.system} rich={rich} lines={lines} />
    },
  }
}

function systemMessageRowsElement(props: {
  rows: readonly SystemPromptNode[]
  currentSeq: number | null
  note: ReactNode
  chip: ReactNode
  elemRow: SystemElemRow
  keyOf: (sys: SystemPromptNode) => string
  stampOf: (seq: number) => SystemStamp | null
  previewOf: (sys: SystemPromptNode, index: number) => string
  bodyOf: (sys: SystemPromptNode) => ReactNode
  t: Translate
}): ReactElement {
  const { rows, currentSeq, note, chip, elemRow, keyOf, stampOf, previewOf, bodyOf, t } = props
  return (
    <div>
      {note}
      {rows.map((sys, index) => elemRow(
        keyOf(sys),
        <>{chip}{sys.seq === currentSeq ? <span className="lc-br-tag">{t('browser.systemCurrent')}</span> : null}</>,
        previewOf(sys, index),
        sys.tokens,
        undefined,
        bodyOf(sys),
        false,
        null,
        stampOf(sys.seq),
      ))}
    </div>
  )
}

function promptTokens(texts: readonly string[]): number {
  return estimateSystemContent(texts.map(text => ({ type: 'text', text })))
}

const CHANGE_LABELS: Record<PromptChange, string> = {
  added: 'browser.change.added',
  updated: 'browser.change.updated',
  cleared: 'browser.change.cleared',
  reordered: 'browser.change.reordered',
  removed: 'browser.change.removed',
  unchanged: 'browser.change.unchanged',
}

const SEARCH_SKIP = '.lc-sys-block-head, .lc-sys-reset, .lc-sys-diff-label, .lc-sys-line-sign, .lc-br-note'

function changeLabel(t: Translate, block: EffectiveSection): string {
  return t(CHANGE_LABELS[block.change])
}

function SectionTitle({ block, t }: { block: EffectiveSection; t: Translate }): ReactElement {
  return (
    <div className="lc-sys-block-head">
      <span className="lc-sys-block-name">{block.opaque === true ? t('browser.systemOpaque') : block.name}</span>
      <span className="lc-sys-block-seq">#{block.seq} · {changeLabel(t, block)}</span>
    </div>
  )
}

function ResetBanner({ block, t }: { block: EffectiveSection | undefined; t: Translate }): ReactElement | null {
  if (block?.reset !== true) return null
  const kind = block.rebuilt === true ? t('browser.systemRebuild') : t('browser.systemReset')
  return <div className="lc-sys-reset">#{block.seq} · {kind}{block.complete === true ? ' + COMPLETE' : ''}</div>
}

function markedText(before: string, after: string, side: 'old' | 'new'): ReactNode {
  const parts = charParts(before, after)
  const middle = side === 'old' ? <del>{parts.beforeMid}</del> : <ins>{parts.afterMid}</ins>
  return <>{parts.prefix}{middle}{parts.suffix}</>
}

function DiffInline({ block, previous }: {
  block: EffectiveSection
  previous: NonNullable<EffectiveSection['previous']>
}): ReactElement {
  const ops = useMemo(() => textDiff(previous.text, block.text), [previous.text, block.text])
  return (
    <div className="lc-sys-diff">
      <div className="lc-sys-diff-label">#{previous.seq} → #{block.seq}</div>
      {ops.map((op, index) => {
        const other = op.type === 'del' ? ops[index + 1] : op.type === 'ins' ? ops[index - 1] : undefined
        const paired = other !== undefined && (op.type === 'del' && other.type === 'ins' || op.type === 'ins' && other.type === 'del')
        const prefix = op.type === 'del' ? '−' : op.type === 'ins' ? '+' : ' '
        return (
          <div className={`lc-sys-line lc-sys-${op.type}`} key={index}>
            <span className="lc-sys-line-sign">{prefix}</span>
            <span className="lc-sys-line-text">{paired
              ? op.type === 'del' ? markedText(op.text, other.text, 'old') : markedText(other.text, op.text, 'new')
              : op.text}</span>
          </div>
        )
      })}
    </div>
  )
}

function BlockBody({ block, format, t }: { block: EffectiveSection; format: 'raw' | 'md'; t: Translate }): ReactElement {
  if (block.previous !== undefined && block.previous.text !== block.text) return <DiffInline block={block} previous={block.previous} />
  if (format === 'md') {
    return (
      <div className="lc-ts-desc-md lc-sys-markdown">
        <MarkdownText text={block.text} labels={{ code: { copyLabel: t('rich.md.copy'), copiedLabel: t('rich.md.copied') }, footnotes: t('rich.md.footnotes') }} />
      </div>
    )
  }
  return <pre className="lc-ts-desc-body lc-sys-text">{block.text === '' ? t('browser.systemEmpty') : block.text}</pre>
}

function DocumentBlock({ block, format, t, flat = false }: {
  block: EffectiveSection
  format: 'raw' | 'md'
  t: Translate
  flat?: boolean
}): ReactElement {
  return (
    <section className={`lc-sys-block${flat ? ' lc-sys-flat' : ''}`} data-search={block.text}>
      {flat ? null : <SectionTitle block={block} t={t} />}
      <BlockBody block={block} format={format} t={t} />
      {block.notice === undefined ? null : <div className="lc-sys-notice">{block.notice}</div>}
    </section>
  )
}

function SystemDocument(props: {
  prompt: NonNullable<ReturnType<typeof effectivePromptOf>>
  deltaPrompt: NonNullable<ReturnType<typeof effectivePromptOf>>
  flatText: string
  delta: boolean
  t: Translate
}): ReactElement {
  const { prompt, deltaPrompt, flatText, delta, t } = props
  const blockPrompt = delta ? deltaPrompt : prompt
  const [query, setQuery] = useState('')
  const [format, setFormat] = useState<'raw' | 'md'>('md')
  const [layout, setLayout] = useState<'blocks' | 'flat'>('blocks')
  const [copied, setCopied] = useState(false)
  const [active, setActive] = useState(0)
  const [matchCount, setMatchCount] = useState(0)
  const [matchCapped, setMatchCapped] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (copyTimer.current !== null) clearTimeout(copyTimer.current) }, [])
  const bodyRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = bodyRef.current
    const needle = query.trim()
    /* v8 ignore next 1 */
    if (root === null) return
    if (needle === '') {
      setMatchCount(0)
      setMatchCapped(false)
      return
    }
    const found = markMatches(root, needle, active, SEARCH_SKIP)
    setMatchCount(found.count)
    setMatchCapped(found.capped)
    return () => { found.restore() }
  }, [query, format, prompt, deltaPrompt, active, layout])
  const q = query.trim().toLowerCase()
  const blocks = useMemo(() => blockPrompt.blocks.filter(block => block.text.toLowerCase().includes(q)
    || (block.notice ?? '').toLowerCase().includes(q)
    || (block.previous?.text ?? '').toLowerCase().includes(q)), [blockPrompt.blocks, q])
  const removed = useMemo(() => blockPrompt.removed.filter(block => (block.previous?.text ?? '').toLowerCase().includes(q)
    || (block.notice ?? '').toLowerCase().includes(q)), [blockPrompt.removed, q])
  const flatBlock: EffectiveSection = { name: 'system', order: 0, text: flatText, seq: prompt.blocks.at(-1)?.seq ?? 0, change: 'unchanged' }
  const visibleBlocks = layout === 'flat' ? [flatBlock] : blocks
  const visibleRemoved = layout === 'flat' || !delta ? [] : removed
  const visibleNotices = layout === 'flat' ? [] : blockPrompt.notices.filter(notice => notice.text.toLowerCase().includes(q))
  const changedCount = blockPrompt.blocks.length + blockPrompt.removed.length
  const visibleTexts = [
    ...visibleNotices.map(notice => notice.text),
    ...visibleBlocks.flatMap(block => [block.notice ?? '', block.text]),
    ...visibleRemoved.flatMap(block => [block.notice ?? '', block.previous?.text ?? '']),
  ].filter(text => text !== '')
  const copy = (): void => {
    void writeClipboard(visibleTexts.join('\n\n')).then((ok) => {
      if (!ok) return
      setCopied(true)
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => { setCopied(false) }, 1200)
    })
  }
  const updateQuery = (value: string): void => {
    setQuery(value)
    setActive(0)
  }
  const step = (delta: number): void => {
    if (matchCount === 0) return
    setActive(current => (current + delta + matchCount) % matchCount)
  }
  const onSearchKey = (ev: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (ev.key !== 'Enter') return
    ev.preventDefault()
    step(ev.shiftKey ? -1 : 1)
  }
  const shownActive = Math.min(active, Math.max(matchCount - 1, 0))
  const findNav = query.trim() === '' ? undefined : (
    <span className="lc-sys-find-nav">
      <span className="lc-find-count">{`${matchCount > 0 ? shownActive + 1 : 0}/${matchCount}${matchCapped ? '+' : ''}`}</span>
      <button type="button" className="lc-find-btn" title={t('rich.findPrev')} aria-label={t('rich.findPrev')} disabled={matchCount === 0} onClick={() => { step(-1) }}><IconChevronUp size={12} /></button>
      <button type="button" className="lc-find-btn" title={t('rich.findNext')} aria-label={t('rich.findNext')} disabled={matchCount === 0} onClick={() => { step(1) }}><IconChevronDown size={12} /></button>
    </span>
  )
  const copyButton = (
    <button
      type="button"
      className={`lc-rich-copy${copied ? ' lc-rich-copy-on' : ''}`}
      title={copied ? t('browser.systemCopied') : t('browser.systemCopy')}
      aria-label={copied ? t('browser.systemCopied') : t('browser.systemCopy')}
      onClick={copy}
    >{copied ? <IconCheck size={13} /> : <IconCopy size={13} />}</button>
  )
  return (
    <div className="lc-sys-document">
      <div className="lc-sys-document-head">
        <div>
          <strong>{delta && layout === 'blocks' ? t('browser.systemDelta') : t('browser.systemContinuous')}</strong>
          <span className="lc-sys-document-count">{delta && layout === 'blocks' ? t('browser.systemDeltaCount', { n: changedCount }) : t('browser.systemActiveCount', { n: prompt.total })}</span>
        </div>
        <RowToolbar
          value={query}
          placeholder={t('browser.systemSearch')}
          clearLabel={t('field.clear')}
          count={visibleBlocks.length}
          tokens={promptTokens(visibleTexts)}
          onChange={updateQuery}
          onKeyDown={onSearchKey}
          inputTrailing={findNav}
          trailing={copyButton}
        >
          <span className="lc-gran" role="group">
            <button type="button" aria-label={t('browser.systemBlocks')} aria-pressed={layout === 'blocks'} className={`lc-gran-btn${layout === 'blocks' ? ' lc-gran-on' : ''}`} onClick={() => { setLayout('blocks') }}>{t('browser.systemBlocks')}</button>
            <button type="button" aria-label={t('browser.systemFlat')} aria-pressed={layout === 'flat'} className={`lc-gran-btn${layout === 'flat' ? ' lc-gran-on' : ''}`} onClick={() => { setLayout('flat') }}>{t('browser.systemFlat')}</button>
          </span>
          <span className="lc-gran" role="group">
            <button type="button" aria-pressed={format === 'raw'} className={`lc-gran-btn${format === 'raw' ? ' lc-gran-on' : ''}`} onClick={() => { setFormat('raw') }}>{t('browser.systemRaw')}</button>
            <button type="button" aria-pressed={format === 'md'} className={`lc-gran-btn${format === 'md' ? ' lc-gran-on' : ''}`} onClick={() => { setFormat('md') }}>{t('browser.systemMarkdown')}</button>
          </span>
        </RowToolbar>
      </div>
      <div className={`lc-sys-document-body${format === 'md' ? ' lc-sys-md' : ''}`} ref={bodyRef}>
        <ResetBanner block={layout === 'blocks' ? visibleBlocks[0] ?? visibleRemoved[0] : undefined} t={t} />
        {visibleNotices.map(notice => <div className="lc-sys-notice" key={`${notice.seq}:${notice.text}`}>{notice.text}</div>)}
        {visibleBlocks.length === 0 && visibleRemoved.length === 0 && visibleNotices.length === 0
          ? <div className="lc-br-note">{query !== '' ? t('browser.systemNoMatch') : delta && layout === 'blocks' ? t('browser.systemDeltaEmpty') : t('browser.systemEmpty')}</div>
          : null}
        {visibleBlocks.map(block => <DocumentBlock key={`${block.name}:${block.seq}`} block={block} format={format} t={t} flat={layout === 'flat'} />)}
        {visibleRemoved.map(block => (
          <section className="lc-sys-block lc-sys-removed" key={`${block.name}:${block.seq}`} data-search={block.previous?.text ?? ''}>
            <SectionTitle block={block} t={t} />
            {block.notice === undefined ? null : <div className="lc-sys-notice">{block.notice}</div>}
            {block.previous?.text ? <pre className="lc-ts-desc-body lc-sys-text">{block.previous.text}</pre> : null}
          </section>
        ))}
      </div>
    </div>
  )
}

export function systemRowsElement(props: {
  rows: readonly SystemPromptNode[]
  promptRows?: readonly SystemPromptNode[]
  currentSeq: number | null
  removedSystems?: readonly SystemPromptNode[]
  delta?: boolean
  contents: ReadonlyMap<number, HeaderEpochContent>
  note: ReactNode
  chip: ReactNode
  elemRow: SystemElemRow
  keyOf: (sys: SystemPromptNode) => string
  stampOf: (seq: number) => SystemStamp | null
  previewOf: (sys: SystemPromptNode, index: number) => string
  bodyOf: (sys: SystemPromptNode) => ReactNode
  t: Translate
}): ReactElement {
  const {
    rows, promptRows = rows, currentSeq, removedSystems = [], delta = false, contents,
    note, chip, elemRow, keyOf, stampOf, previewOf, bodyOf, t,
  } = props
  const required = [...promptRows, ...removedSystems]
  const ready = required.every(system => contents.has(system.seq))
  const prompt = ready ? effectivePromptOf(promptRows, contents, removedSystems) : null
  if (prompt !== null) {
    const flatText = effectiveTextOf(prompt)
    return <SystemDocument
      prompt={prompt}
      deltaPrompt={changedPromptOf(prompt, rows, removedSystems)}
      flatText={flatText}
      delta={delta}
      t={t}
    />
  }
  if (rows.length === 0) return <div className="lc-br-note">{note}</div>
  return systemMessageRowsElement({ rows, currentSeq, note, chip, elemRow, keyOf, stampOf, previewOf, bodyOf, t })
}
