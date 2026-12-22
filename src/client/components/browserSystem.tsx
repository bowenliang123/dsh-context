import { MarkdownText, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  createElement,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
  type SetStateAction,
} from 'react'
import { changedPromptOf, effectivePromptOf, effectiveTextOf, type EffectiveSection, type PromptChange } from '../../shared/effectivePrompt'
import { estimateSystemContent } from '../../shared/estimate'
import { charParts, textDiff, type DiffOp } from '../../shared/promptDiff'
import type { HeaderEpochContent, SystemPromptNode } from '../../shared/types'
import type { Translate } from '../i18n'
import { IconCheck, IconChevronDown, IconChevronUp, IconCopy } from '../primitives'
import { TextSection, RowToolbar } from './browserToolCard'
import { MARKDOWN_SEARCH_SKIP, clampActive, stepMatch, useMarkSession, type RichKit } from './richText'

interface SystemStamp {
  turn: number
  step: number
  pending: boolean
}

type SystemElemRow = (
  key: string,
  tag: ReactNode | null,
  preview: string,
  tokens: number,
  time: number | undefined,
  body: ReactNode,
  err?: boolean,
  trailing?: ReactNode,
  stamp?: SystemStamp | null,
  opts?: { open?: boolean; onHover?: (over: boolean) => void; tabIndex?: number; rowRef?: (el: HTMLElement | null) => void },
) => ReactElement

export function makeSystemText(kit: { t: Translate; catLabel: (key: string) => string; rich: RichKit; lines: (n: number) => string }): {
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
      {rows.map((sys, index) =>
        elemRow(
          keyOf(sys),
          <>
            {chip}
            {sys.seq === currentSeq ? <span className="lc-br-tag">{t('browser.systemCurrent')}</span> : null}
          </>,
          previewOf(sys, index),
          sys.tokens,
          undefined,
          bodyOf(sys),
          false,
          null,
          stampOf(sys.seq),
        ),
      )}
    </div>
  )
}

function promptTokens(texts: readonly string[]): number {
  return estimateSystemContent(texts.map(text => ({ type: 'text', text })))
}

function segmentText(segment: BlameSegment): string {
  if (segment.kind === 'markdown') {
    return segment.oldText === segment.newText ? segment.newText : [segment.oldText, segment.newText].filter(text => text !== '').join('\n\n')
  }
  return segment.ops.map(row => row.op.text).join('\n')
}

function visibleTextOf(block: EffectiveSection, format: 'raw' | 'md'): string {
  if (block.previous === undefined || block.previous.text === block.text) return block.text
  const rows = blameRows(textDiff(block.previous.text, block.text))
  if (format === 'raw') return rows.map(row => row.op.text).join('\n')
  return blameSegments(rows).map(segmentText).join('\n')
}

const CHANGE_LABELS: Record<PromptChange, string> = {
  added: 'browser.change.added',
  updated: 'browser.change.updated',
  cleared: 'browser.change.cleared',
  reordered: 'browser.change.reordered',
  removed: 'browser.change.removed',
  unchanged: 'browser.change.unchanged',
}

const LINE_LINK_PATTERN = /!?\[[^\]]*\]\(|<\/?[A-Za-z]/

const SEARCH_SKIP = `.lc-sys-block-head, .lc-sys-badge, .lc-sys-reset, .lc-sys-line-sign, .lc-sys-sr-only, .lc-br-note, ${MARKDOWN_SEARCH_SKIP}`

const NO_SYSTEMS: readonly SystemPromptNode[] = []

function changeLabel(t: Translate, block: EffectiveSection): string {
  return t(CHANGE_LABELS[block.change])
}

function diffStats(ops: readonly DiffOp[]): { added: number; deleted: number } {
  return { added: ops.filter(op => op.type === 'ins').length, deleted: ops.filter(op => op.type === 'del').length }
}

function SectionTitle({ block, ops, t }: { block: EffectiveSection; ops: readonly DiffOp[] | undefined; t: Translate }): ReactElement {
  const stats = ops === undefined ? undefined : diffStats(ops)
  return (
    <footer className="lc-sys-block-head">
      <span className="lc-sys-block-name">{block.opaque === true ? t('browser.systemOpaque') : block.name}</span>
      <span className="lc-sys-block-seq">{ops === undefined || block.previous?.seq === block.seq ? `#${block.seq}` : `#${block.previous?.seq} → #${block.seq}`}</span>
      {stats === undefined ? null : (
        <span className="lc-sys-block-stats">
          +{stats.added} −{stats.deleted}
        </span>
      )}
      <span className="lc-sys-block-change">{changeLabel(t, block)}</span>
    </footer>
  )
}

function ResetBanner({ block, t }: { block: { seq: number; complete?: boolean; rebuilt?: boolean } | undefined; t: Translate }): ReactElement | null {
  if (block === undefined) return null
  const kind = block.rebuilt === true ? t('browser.systemRebuild') : t('browser.systemReset')
  return (
    <div className="lc-sys-reset">
      #{block.seq} · {kind}
      {block.complete === true ? ' + COMPLETE' : ''}
    </div>
  )
}

function markedText(before: string, after: string, side: 'old' | 'new'): ReactNode {
  const parts = charParts(before, after)
  const middle = side === 'old' ? <del>{parts.beforeMid}</del> : <ins>{parts.afterMid}</ins>
  return (
    <>
      {parts.prefix}
      {middle}
      {parts.suffix}
    </>
  )
}

function inlineNodes(text: string): ReactNode {
  return text.split(/(`[^`\n]*`|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return <code key={index}>{part.slice(1, -1)}</code>
    if (part.startsWith('**') && part.endsWith('**') && part.length > 3) return <strong key={index}>{part.slice(2, -2)}</strong>
    return part
  })
}

function markedRichText(before: string, after: string, side: 'old' | 'new'): ReactNode {
  const parts = charParts(before, after)
  const ticks = (parts.prefix.match(/`/g) ?? []).length
  const bold = (parts.prefix.match(/\*\*/g) ?? []).length
  if (ticks % 2 !== 0 || bold % 2 !== 0) return markedText(before, after, side)
  const middle = side === 'old' ? parts.beforeMid : parts.afterMid
  return (
    <>
      {inlineNodes(parts.prefix)}
      {side === 'old' ? <del>{inlineNodes(middle)}</del> : <ins>{inlineNodes(middle)}</ins>}
      {inlineNodes(parts.suffix)}
    </>
  )
}

function markdownLabels(t: Translate): { code: { copyLabel: string; copiedLabel: string }; footnotes: string } {
  return { code: { copyLabel: t('rich.md.copy'), copiedLabel: t('rich.md.copied') }, footnotes: t('rich.md.footnotes') }
}

type MarkdownLabels = ReturnType<typeof markdownLabels>

function BlameLineText({ op, other, format, labels }: { op: DiffOp; other: DiffOp | undefined; format: 'raw' | 'md'; labels: MarkdownLabels }): ReactNode {
  if (op.text === '') return <span className="lc-sys-blank" aria-hidden="true" />
  const paired = other !== undefined && ((op.type === 'del' && other.type === 'ins') || (op.type === 'ins' && other.type === 'del'))
  if (format === 'raw') return paired ? markedText(op.type === 'del' ? op.text : other.text, op.type === 'ins' ? op.text : other.text, op.type === 'del' ? 'old' : 'new') : op.text
  const counterpart = paired ? other.text : ''
  if (!paired || LINE_LINK_PATTERN.test(op.text) || LINE_LINK_PATTERN.test(counterpart)) return <MarkdownText text={op.text} labels={labels} />
  const before = op.type === 'del' ? op.text : other.text
  const after = op.type === 'ins' ? op.text : other.text
  const side = op.type === 'del' ? 'old' : 'new'
  const heading = /^(#{1,6})\s+(.+)$/.exec(op.text)
  if (heading !== null) {
    const otherHeading = /^(#{1,6})\s+(.+)$/.exec(other.text)
    return createElement(`h${heading[1].length}`, null, markedRichText(op.type === 'del' ? heading[2] : (otherHeading?.[2] ?? ''), op.type === 'ins' ? heading[2] : (otherHeading?.[2] ?? ''), side))
  }
  return markedRichText(before, after, side)
}

type BlameRow = { op: DiffOp; other?: DiffOp }

function blameRows(ops: readonly DiffOp[]): BlameRow[] {
  const rows: BlameRow[] = []
  let index = 0
  while (index < ops.length) {
    if (ops[index].type === 'same') {
      rows.push({ op: ops[index] })
      index += 1
      continue
    }
    const type = ops[index].type
    const run: DiffOp[] = []
    while (index < ops.length && ops[index].type === type) {
      run.push(ops[index])
      index += 1
    }
    if (type === 'ins') {
      rows.push(...run.map(op => ({ op })))
      continue
    }
    const inserted: DiffOp[] = []
    while (index < ops.length && ops[index].type === 'ins') {
      inserted.push(ops[index])
      index += 1
    }
    const count = Math.max(run.length, inserted.length)
    for (let offset = 0; offset < count; offset += 1) {
      if (offset < run.length) rows.push({ op: run[offset], other: inserted[offset] })
      if (offset < inserted.length) rows.push({ op: inserted[offset], other: run[offset] })
    }
  }
  return rows
}

type BlameSegment = { kind: 'ops'; ops: BlameRow[] } | { kind: 'markdown'; oldText: string; newText: string }

function markdownGroupEnd(rows: readonly BlameRow[], start: number): number {
  const text = rows[start].op.text.trimStart()
  if (text.startsWith('```')) {
    let end = start + 1
    while (end < rows.length) {
      const closed = rows[end].op.text.trimStart().startsWith('```')
      end += 1
      if (closed) break
    }
    return end
  }
  const table = text.startsWith('|')
  const list = /^(?:[-+]|\d+\.)\s+/.test(text)
  const quote = text.startsWith('>')
  if (!table && !list && !quote) return start
  let end = start + 1
  while (end < rows.length) {
    const next = rows[end].op.text.trimStart()
    if ((table && !next.startsWith('|')) || (list && !/^(?:[-+]|\d+\.)\s+/.test(next)) || (quote && !next.startsWith('>'))) break
    end += 1
  }
  return end
}

function blameSegments(rows: readonly BlameRow[]): BlameSegment[] {
  const segments: BlameSegment[] = []
  let ordinary: BlameRow[] = []
  const flush = (): void => {
    if (ordinary.length > 0) segments.push({ kind: 'ops', ops: ordinary })
    ordinary = []
  }
  let index = 0
  while (index < rows.length) {
    const end = markdownGroupEnd(rows, index)
    if (end === index) {
      ordinary.push(rows[index])
      index += 1
      continue
    }
    flush()
    const group = rows.slice(index, end)
    segments.push({
      kind: 'markdown',
      oldText: group
        .filter(row => row.op.type !== 'ins')
        .map(row => row.op.text)
        .join('\n'),
      newText: group
        .filter(row => row.op.type !== 'del')
        .map(row => row.op.text)
        .join('\n'),
    })
    index = end
  }
  flush()
  return segments
}

function lineSign(type: 'same' | 'del' | 'ins'): string {
  return type === 'del' ? '−' : type === 'ins' ? '+' : ''
}

function lineLabel(type: 'same' | 'del' | 'ins', t: Translate): string {
  return t(type === 'del' ? 'browser.diff.deleted' : type === 'ins' ? 'browser.diff.added' : 'browser.diff.unchanged')
}

function BlameRowView({ type, children, t }: { type: 'same' | 'del' | 'ins'; children: ReactNode; t: Translate }): ReactElement {
  return (
    <div className={`lc-sys-line lc-sys-${type}`}>
      <span className="lc-sys-sr-only">{lineLabel(type, t)}: </span>
      <span className="lc-sys-line-sign" aria-hidden="true">
        {lineSign(type)}
      </span>
      <div className="lc-sys-line-text">{children}</div>
    </div>
  )
}

function BlameMarkdown({ oldText, newText, t, labels }: { oldText: string; newText: string; t: Translate; labels: ReturnType<typeof markdownLabels> }): ReactElement {
  const side = (type: 'same' | 'del' | 'ins', text: string): ReactElement => (
    <BlameRowView type={type} t={t}>
      <MarkdownText text={text} labels={labels} />
    </BlameRowView>
  )
  if (oldText === newText) return side('same', newText)
  return (
    <>
      {oldText === '' ? null : side('del', oldText)}
      {newText === '' ? null : side('ins', newText)}
    </>
  )
}

function BlameDiff({ ops, format, t, labels }: { ops: readonly DiffOp[]; format: 'raw' | 'md'; t: Translate; labels: MarkdownLabels }): ReactElement {
  const blame = useMemo(() => {
    const rows = blameRows(ops)
    return { rows, segments: blameSegments(rows) }
  }, [ops])
  if (format === 'raw') {
    return (
      <div className="lc-sys-diff">
        {blame.rows.map(({ op, other }, index) => (
          <BlameRowView key={index} type={op.type} t={t}>
            <BlameLineText op={op} other={other} format={format} labels={labels} />
          </BlameRowView>
        ))}
      </div>
    )
  }
  return (
    <div className="lc-sys-diff">
      {blame.segments.map((segment, index) =>
        segment.kind === 'markdown' ? (
          <BlameMarkdown key={index} oldText={segment.oldText} newText={segment.newText} t={t} labels={labels} />
        ) : (
          segment.ops.map(({ op, other }, rowIndex) => (
            <BlameRowView key={`${index}:${rowIndex}`} type={op.type} t={t}>
              <BlameLineText op={op} other={other} format={format} labels={labels} />
            </BlameRowView>
          ))
        ),
      )}
    </div>
  )
}

function accentOf(block: EffectiveSection): string {
  const accents: Record<string, string> = {
    'harness:identity': 'var(--color-violet-500)',
    'deployment:persona-prefix': 'var(--color-blue-500)',
    'timeline:planning': 'var(--color-teal-500)',
    'tool:read': 'var(--color-amber-500)',
    'tool:write': 'var(--color-pink-500)',
    'tool:edit': 'var(--color-pink-500)',
    'tool:apply_patch': 'var(--color-violet-500)',
    'tool:glob': 'var(--color-teal-500)',
    'tool:grep': 'var(--color-teal-500)',
    'tool:jobs': 'var(--color-slate-400)',
    'tool:web_search': 'var(--color-blue-500)',
    'tool:web_fetch': 'var(--color-blue-500)',
    'tool:goal': 'var(--color-violet-500)',
    'tool:schedule': 'var(--color-amber-500)',
    'tool:workflow': 'var(--color-pink-500)',
    'tool:subagent': 'var(--color-teal-500)',
  }
  return accents[block.name] ?? 'var(--dsw-alias-label-secondary)'
}

function BlockBody({ block, ops, format, t, labels }: { block: EffectiveSection; ops: readonly DiffOp[] | undefined; format: 'raw' | 'md'; t: Translate; labels: MarkdownLabels }): ReactElement {
  if (ops !== undefined) return <BlameDiff ops={ops} format={format} t={t} labels={labels} />
  if (format === 'md') {
    return (
      <div className="lc-ts-desc-md lc-sys-markdown">
        <MarkdownText text={block.text} labels={labels} />
      </div>
    )
  }
  return <pre className="lc-ts-desc-body lc-sys-text">{block.text === '' ? t('browser.systemEmpty') : block.text}</pre>
}

function DocumentBlock({
  block,
  format,
  t,
  labels,
  flat = false,
  removed = false,
  index,
}: {
  block: EffectiveSection
  format: 'raw' | 'md'
  t: Translate
  labels: MarkdownLabels
  flat?: boolean
  removed?: boolean
  index?: number
}): ReactElement {
  const ops = useMemo(() => (block.previous !== undefined && block.previous.text !== block.text ? textDiff(block.previous.text, block.text) : undefined), [block.previous, block.text])
  const style = { '--lc-sys-accent': accentOf(block) } as CSSProperties
  return (
    <section
      className={`lc-sys-block${flat ? ' lc-sys-flat' : ''}${ops === undefined ? '' : ' lc-sys-changed'}${removed ? ' lc-sys-removed' : ''}`}
      data-search={removed ? (block.previous?.text ?? '') : block.text}
      style={style}
    >
      {flat || index === undefined ? null : (
        <span className="lc-sys-badge" aria-hidden="true">
          {String(index + 1).padStart(2, '0')}
        </span>
      )}
      {block.notice === undefined ? null : <div className="lc-sys-notice">{block.notice}</div>}
      <BlockBody block={block} ops={ops} format={format} t={t} labels={labels} />
      {flat ? null : <SectionTitle block={block} ops={ops} t={t} />}
    </section>
  )
}

function SystemDocument(props: {
  prompt: NonNullable<ReturnType<typeof effectivePromptOf>>
  deltaPrompt: NonNullable<ReturnType<typeof effectivePromptOf>>
  flatText: string
  delta: boolean
  t: Translate
  query: string
  setQuery: Dispatch<SetStateAction<string>>
  format: 'raw' | 'md'
  setFormat: Dispatch<SetStateAction<'raw' | 'md'>>
  layout: 'blocks' | 'flat'
  setLayout: Dispatch<SetStateAction<'blocks' | 'flat'>>
  active: number
  setActive: Dispatch<SetStateAction<number>>
  resetSystem?: SystemPromptNode
}): ReactElement {
  const { prompt, deltaPrompt, flatText, delta, t, query, setQuery, format, setFormat, layout, setLayout, active, setActive, resetSystem } = props
  const blockPrompt = delta ? deltaPrompt : prompt
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [matchCount, setMatchCount] = useState(0)
  const [matchCapped, setMatchCapped] = useState(false)
  const alive = useRef(true)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
    }
  }, [])
  const bodyRef = useRef<HTMLDivElement>(null)
  const labels = useMemo(() => markdownLabels(t), [t, t('rich.md.copy'), t('rich.md.copied'), t('rich.md.footnotes')])
  const restoreGate = useMarkSession({
    rootRef: bodyRef,
    needle: query.trim(),
    active,
    skip: SEARCH_SKIP,
    deps: [format, prompt, deltaPrompt, layout, delta],
    onFound: (count, capped) => {
      setMatchCount(prev => (prev === count ? prev : count))
      setMatchCapped(prev => (prev === capped ? prev : capped))
      setActive(current => {
        const next = clampActive(current, count)
        return current === next ? current : next
      })
    },
    restoreOnCleanup: false,
  })
  const q = query.trim().toLowerCase()
  const blocks = useMemo(
    () => blockPrompt.blocks.filter(block => block.text.toLowerCase().includes(q) || (block.notice ?? '').toLowerCase().includes(q) || (block.previous?.text ?? '').toLowerCase().includes(q)),
    [blockPrompt.blocks, q],
  )
  const removed = useMemo(() => blockPrompt.removed.filter(block => (block.previous?.text ?? '').toLowerCase().includes(q) || (block.notice ?? '').toLowerCase().includes(q)), [blockPrompt.removed, q])
  const flatBlock = useMemo<EffectiveSection>(() => ({ name: 'system', order: 0, text: flatText, seq: prompt.blocks.at(-1)?.seq ?? 0, change: 'unchanged' }), [flatText, prompt.blocks])
  const ordinals = useMemo(
    () =>
      new Map([
        ...prompt.blocks.map((block, index) => [`${block.name}:${block.seq}`, index] as const),
        ...prompt.removed.map((block, index) => [`${block.name}:${block.seq}`, prompt.blocks.length + index] as const),
      ]),
    [prompt],
  )
  const flatBlocks = useMemo(() => [flatBlock], [flatBlock])
  const visibleBlocks = useMemo(() => (layout === 'flat' ? flatBlocks : blocks), [layout, flatBlocks, blocks])
  const visibleRemoved = useMemo(() => (layout === 'flat' || !delta ? [] : removed), [layout, delta, removed])
  const visibleNotices = useMemo(() => (layout === 'flat' ? [] : blockPrompt.notices.filter(notice => notice.text.toLowerCase().includes(q))), [blockPrompt.notices, q, layout])
  const changedCount = blockPrompt.blocks.length + blockPrompt.removed.length
  const lifecycleBlock = layout === 'blocks' ? resetSystem : undefined
  const visibleTexts = useMemo(
    () =>
      [
        ...visibleNotices.map(notice => notice.text),
        ...visibleBlocks.flatMap(block => [block.notice ?? '', visibleTextOf(block, format)]),
        ...visibleRemoved.flatMap(block => [block.notice ?? '', visibleTextOf(block, format)]),
      ].filter(text => text !== ''),
    [visibleNotices, visibleBlocks, visibleRemoved, format],
  )
  const copy = (): void => {
    void writeClipboard(visibleTexts.join('\n\n')).then(ok => {
      if (!alive.current) return
      setCopyState(ok ? 'copied' : 'failed')
      if (copyTimer.current !== null) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => {
        setCopyState('idle')
      }, 1200)
    })
  }
  const updateQuery = (value: string): void => {
    setQuery(value)
    setActive(0)
    if (value.trim() === '') {
      setMatchCount(0)
      setMatchCapped(false)
    }
  }
  const step = (delta: number): void => {
    if (matchCount === 0) return
    setActive(current => stepMatch(current, matchCount, delta))
  }
  const onSearchKey = (ev: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (ev.key !== 'Enter') return
    ev.preventDefault()
    step(ev.shiftKey ? -1 : 1)
  }
  const shownActive = Math.min(active, Math.max(matchCount - 1, 0))
  const findNav =
    query.trim() === '' ? undefined : (
      <span className="lc-sys-find-nav">
        <span className="lc-find-count" role="status" aria-live="polite">{`${matchCount > 0 ? shownActive + 1 : 0}/${matchCount}${matchCapped ? '+' : ''}`}</span>
        <button
          type="button"
          className="lc-find-btn"
          title={t('rich.findPrev')}
          aria-label={t('rich.findPrev')}
          disabled={matchCount === 0}
          onClick={() => {
            step(-1)
          }}
        >
          <IconChevronUp size={12} />
        </button>
        <button
          type="button"
          className="lc-find-btn"
          title={t('rich.findNext')}
          aria-label={t('rich.findNext')}
          disabled={matchCount === 0}
          onClick={() => {
            step(1)
          }}
        >
          <IconChevronDown size={12} />
        </button>
      </span>
    )
  const copyLabel = copyState === 'copied' ? t('browser.systemCopied') : copyState === 'failed' ? t('rich.json.copyFailed') : t('browser.systemCopy')
  const copyButton = (
    <>
      <button
        type="button"
        className={`lc-rich-copy${copyState === 'copied' ? ' lc-rich-copy-on' : ''}${copyState === 'failed' ? ' lc-rich-copy-failed' : ''}`}
        title={copyLabel}
        aria-label={copyLabel}
        onClick={copy}
      >
        {copyState === 'copied' ? <IconCheck size={13} /> : <IconCopy size={13} />}
      </button>
      <span className="lc-sys-sr-only" role="status" aria-live="polite">
        {copyState === 'idle' ? '' : copyLabel}
      </span>
    </>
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
          <span className="lc-gran" role="group" aria-label={t('browser.systemLayout')}>
            <button
              type="button"
              aria-label={t('browser.systemBlocks')}
              aria-pressed={layout === 'blocks'}
              className={`lc-gran-btn${layout === 'blocks' ? ' lc-gran-on' : ''}`}
              onClick={() => {
                setLayout('blocks')
              }}
            >
              {t('browser.systemBlocks')}
            </button>
            <button
              type="button"
              aria-label={t('browser.systemFlat')}
              aria-pressed={layout === 'flat'}
              className={`lc-gran-btn${layout === 'flat' ? ' lc-gran-on' : ''}`}
              onClick={() => {
                setLayout('flat')
              }}
            >
              {t('browser.systemFlat')}
            </button>
          </span>
          <span className="lc-gran" role="group" aria-label={t('browser.systemFormat')}>
            <button
              type="button"
              aria-pressed={format === 'raw'}
              className={`lc-gran-btn${format === 'raw' ? ' lc-gran-on' : ''}`}
              onClick={() => {
                setFormat('raw')
              }}
            >
              {t('browser.systemRaw')}
            </button>
            <button
              type="button"
              aria-pressed={format === 'md'}
              className={`lc-gran-btn${format === 'md' ? ' lc-gran-on' : ''}`}
              onClick={() => {
                setFormat('md')
              }}
            >
              {t('browser.systemMarkdown')}
            </button>
          </span>
        </RowToolbar>
      </div>
      <div className={`lc-sys-document-body${format === 'md' ? ' lc-sys-md' : ''}`} ref={bodyRef}>
        {restoreGate}
        <ResetBanner block={lifecycleBlock} t={t} />
        {visibleNotices.map(notice => (
          <div className="lc-sys-notice" key={`${notice.seq}:${notice.text}`}>
            {notice.text}
          </div>
        ))}
        {visibleBlocks.length === 0 && visibleRemoved.length === 0 && visibleNotices.length === 0 ? (
          <div className="lc-br-note">{query !== '' ? t('browser.systemNoMatch') : delta && layout === 'blocks' ? t('browser.systemDeltaEmpty') : t('browser.systemEmpty')}</div>
        ) : null}
        {visibleBlocks.map(block => (
          <DocumentBlock key={`${block.name}:${block.seq}`} block={block} format={format} t={t} labels={labels} flat={layout === 'flat'} index={ordinals.get(`${block.name}:${block.seq}`)} />
        ))}
        {visibleRemoved.map(block => (
          <DocumentBlock key={`${block.name}:${block.seq}`} block={block} format={format} t={t} labels={labels} removed index={ordinals.get(`${block.name}:${block.seq}`)} />
        ))}
      </div>
    </div>
  )
}

interface SystemRowsProps {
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
}

function SystemRows(props: SystemRowsProps): ReactElement {
  const { rows, promptRows = rows, currentSeq, removedSystems = NO_SYSTEMS, delta = false, contents, note, chip, elemRow, keyOf, stampOf, previewOf, bodyOf, t } = props
  const [query, setQuery] = useState('')
  const [format, setFormat] = useState<'raw' | 'md'>('md')
  const [layout, setLayout] = useState<'blocks' | 'flat'>('blocks')
  const [active, setActive] = useState(0)
  const resetRows = rows.filter(row => row.reset === true)
  const resetSystem = resetRows.length > 0 ? resetRows[resetRows.length - 1] : undefined
  const doc = useMemo(() => {
    if (![...promptRows, ...removedSystems].every(system => contents.has(system.seq))) return null
    const prompt = effectivePromptOf(promptRows, contents, removedSystems)
    if (prompt === null) return null
    return { prompt, deltaPrompt: changedPromptOf(prompt, rows, removedSystems), flatText: effectiveTextOf(prompt) }
  }, [contents, promptRows, removedSystems, rows])
  if (doc !== null) {
    return (
      <SystemDocument
        prompt={doc.prompt}
        deltaPrompt={doc.deltaPrompt}
        flatText={doc.flatText}
        delta={delta}
        t={t}
        query={query}
        setQuery={setQuery}
        format={format}
        setFormat={setFormat}
        layout={layout}
        setLayout={setLayout}
        active={active}
        setActive={setActive}
        resetSystem={resetSystem}
      />
    )
  }
  if (rows.length === 0) return <div className="lc-br-note">{note}</div>
  return systemMessageRowsElement({ rows, currentSeq, note, chip, elemRow, keyOf, stampOf, previewOf, bodyOf, t })
}

export function systemRowsElement(props: SystemRowsProps): ReactElement {
  return <SystemRows {...props} />
}
