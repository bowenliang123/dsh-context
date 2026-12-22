import { JsonTree, MarkdownText, writeClipboard, type JsonTreeLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type ReactElement, type RefObject } from 'react'
import { IconCheck, IconChevronDown, IconChevronUp, IconClose, IconCopy, IconSearch } from '../primitives'
import { scrollIntoViewIfPossible } from '../revealScroll'
import type { ViewKit } from '../viewkit'
import { ClearableInput, isBareEscape } from './clearableInput'

export type RichMode = 'raw' | 'md' | 'json'

interface MarkdownChrome {
  code: { copyLabel: string; copiedLabel: string }
  footnotes: string
}

const Markdown = MarkdownText as (props: { text: string; labels?: MarkdownChrome }) => ReactElement

export function jsonOf(text: string): object | unknown[] | null {
  const s = text.trim()
  if (!s.startsWith('{') && !s.startsWith('[')) return null
  try {
    return JSON.parse(s) as object
  } catch {
    return null
  }
}

const JSON_EXPAND_MAX = 100

export interface RichView {
  tools: ReactElement
  body: ReactElement
}

export interface RichKit {
  RichText: (props: { text: string; mode: RichMode }) => ReactElement
  RichSwitch: (props: { mode: RichMode; json?: boolean; onPick: (mode: RichMode) => void }) => ReactElement
  RichCopy: (props: { text: string }) => ReactElement
  useRichMode: (text: string, allowJson?: boolean) => [RichMode, (mode: RichMode) => void, boolean]
  useRichFind: (text: string, mode: RichMode) => RichFind
  useRichView: (text: string, allowJson?: boolean) => RichView
}

export interface RichFind {
  button: ReactElement
  bar: ReactElement | null
  bodyKey: string
  bodyRef: RefObject<HTMLDivElement>
}

const FIND_DEBOUNCE_MS = 150
const FIND_MAX_MATCHES = 500

export const NO_RESTORE = (): void => {}
export const MARKDOWN_SEARCH_SKIP = '[data-code-block-banner], .sr-only'

interface FindMarks {
  count: number
  capped: boolean
  restore: (changed?: ReadonlySet<Node>) => void
}

function textNodesOf(root: HTMLElement, skip?: string): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node as Text
    if (skip !== undefined && text.parentElement?.closest(skip) !== null) continue
    nodes.push(text)
  }
  return nodes
}

export function markMatches(root: HTMLElement, query: string, active: number, skip?: string, scroll = true): FindMarks {
  const needle = query.toLowerCase()
  if (needle === '') return { count: 0, capped: false, restore: NO_RESTORE }
  const nodes = textNodesOf(root, skip)
  const starts: number[] = []
  const ends: number[] = []
  let text = ''
  for (const node of nodes) {
    starts.push(text.length)
    text += node.data
    ends.push(text.length)
  }
  let lower = ''
  const lowerStarts: number[] = []
  const lowerEnds: number[] = []
  let offset = 0
  for (const char of text) {
    const folded = char.toLowerCase()
    for (let index = 0; index < folded.length; index += 1) {
      lowerStarts.push(offset)
      lowerEnds.push(offset + char.length)
    }
    lower += folded
    offset += char.length
  }
  const ranges: { from: number; to: number }[] = []
  for (let at = lower.indexOf(needle); at !== -1 && ranges.length <= FIND_MAX_MATCHES; at = lower.indexOf(needle, at + needle.length))
    ranges.push({ from: lowerStarts[at], to: lowerEnds[at + needle.length - 1] })
  const capped = ranges.length > FIND_MAX_MATCHES
  if (capped) ranges.pop()
  const full = new Map<Text, string>()
  const expected = new Map<Text, string>()
  const created: Node[] = []
  const groups: HTMLElement[][] = []
  for (let index = ranges.length - 1; index >= 0; index--) {
    const { from, to } = ranges[index]
    const group: HTMLElement[] = []
    for (const [at, node] of nodes.entries()) {
      if (ends[at] <= from || starts[at] >= to) continue
      const localFrom = Math.max(from, starts[at]) - starts[at]
      const localTo = Math.min(to, ends[at]) - starts[at]
      if (!full.has(node)) full.set(node, node.data)
      const piece = node.splitText(localFrom)
      const tail = piece.splitText(localTo - localFrom)
      const mark = document.createElement('mark')
      mark.className = 'lc-find-mark'
      piece.before(mark)
      mark.appendChild(piece)
      created.push(mark, tail)
      group.push(mark)
    }
    groups[index] = group
  }
  for (const node of full.keys()) expected.set(node, node.data)
  const on = Math.min(active, ranges.length - 1)
  if (on >= 0) {
    const group = groups[on]
    for (const mark of group) mark.classList.add('lc-find-mark-on')
    if (scroll) scrollIntoViewIfPossible(group[0], { block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }
  return {
    count: ranges.length,
    capped,
    restore: changed => {
      for (const [node, data] of full) {
        if (changed?.has(node) === true) continue
        if (!node.isConnected || expected.get(node) !== node.data) continue
        node.data = data
      }
      for (const c of created) c.parentNode?.removeChild(c)
    },
  }
}

export function clampActive(active: number, count: number): number {
  return count === 0 ? 0 : Math.min(active, count - 1)
}

export function stepMatch(active: number, count: number, delta: number): number {
  return count === 0 ? 0 : (clampActive(active, count) + delta + count) % count
}

function RestoreMarksGate({ restoreRef, deps }: { restoreRef: MutableRefObject<() => void>; deps: readonly unknown[] }): null {
  useLayoutEffect(
    () => () => {
      const restore = restoreRef.current
      restoreRef.current = NO_RESTORE
      restore()
    },
    deps,
  )
  return null
}

export interface MarkSessionOptions {
  rootRef: RefObject<HTMLElement>
  needle: string
  active: number
  skip?: string
  deps: readonly unknown[]
  onFound: (count: number, capped: boolean) => void
  restoreOnCleanup: boolean
}

export function useMarkSession(options: MarkSessionOptions): ReactElement {
  const { rootRef, needle, active, skip, deps, onFound, restoreOnCleanup } = options
  const restoreRef = useRef<() => void>(NO_RESTORE)
  const onFoundRef = useRef(onFound)
  onFoundRef.current = onFound
  const effectDeps = [...deps, rootRef, needle, active, skip, restoreOnCleanup]
  useLayoutEffect(() => {
    if (needle === '') {
      restoreRef.current = NO_RESTORE
      onFoundRef.current(0, false)
      return
    }
    const root = rootRef.current
    /* v8 ignore next 1 */
    if (root === null) return
    let current = markMatches(root, needle, active, skip, true)
    restoreRef.current = current.restore
    onFoundRef.current(current.count, current.capped)
    const observer = new MutationObserver(records => {
      const changed = new Set<Node>(records.map(record => record.target))
      const old = current
      restoreRef.current = NO_RESTORE
      old.restore(changed)
      current = markMatches(root, needle, active, skip, false)
      restoreRef.current = current.restore
      onFoundRef.current(current.count, current.capped)
      observer.takeRecords()
    })
    observer.observe(root, { subtree: true, childList: true, characterData: true })
    return () => {
      observer.disconnect()
      if (restoreOnCleanup) {
        const restore = restoreRef.current
        restoreRef.current = NO_RESTORE
        restore()
      }
    }
  }, effectDeps)
  return <RestoreMarksGate restoreRef={restoreRef} deps={effectDeps} />
}

export function makeRichText(kit: ViewKit): RichKit {
  const { t } = kit

  function useRichMode(text: string, allowJson = true): [RichMode, (mode: RichMode) => void, boolean] {
    const json = useMemo(() => allowJson && jsonOf(text) !== null, [allowJson, text])
    const [pick, setPick] = useState<RichMode | null>(null)
    const mode: RichMode = pick === 'raw' ? 'raw' : pick === 'json' && json ? 'json' : json ? 'json' : 'md'
    return [mode, setPick, json]
  }

  function RichSwitch(props: { mode: RichMode; json?: boolean; onPick: (mode: RichMode) => void }): ReactElement {
    const seg = (m: RichMode, label: string, tip: string) => (
      <button
        type="button"
        className={`lc-gran-btn${props.mode === m ? ' lc-gran-on' : ''}`}
        aria-pressed={props.mode === m}
        title={tip}
        onClick={() => {
          props.onPick(m)
        }}
      >
        {label}
      </button>
    )
    return (
      <span className="lc-gran">
        {seg('raw', t('rich.raw'), t('rich.toRaw'))}
        {props.json === true ? seg('json', t('rich.json'), t('rich.toJson')) : seg('md', t('rich.md'), t('rich.toMd'))}
      </span>
    )
  }

  function RawText(props: { text: string }): ReactElement {
    const lines = useMemo(() => {
      const parts = props.text.split('\n')
      return parts.length > 1 && parts[parts.length - 1] === '' ? parts.slice(0, -1) : parts
    }, [props.text])
    return (
      <pre className="lc-ts-desc-body lc-ts-lines">
        {lines.map((line, index) => (
          <span key={index} className="lc-ts-line">
            {line}
          </span>
        ))}
      </pre>
    )
  }

  function RichCopy(props: { text: string }): ReactElement {
    const [copied, setCopied] = useState(false)
    const timer = useRef(0)
    const alive = useRef(true)
    useEffect(() => {
      alive.current = true
      return () => {
        alive.current = false
        window.clearTimeout(timer.current)
      }
    }, [])
    const onCopy = useCallback(() => {
      if (copied) return
      void writeClipboard(props.text).then(ok => {
        if (!ok || !alive.current) return
        setCopied(true)
        timer.current = window.setTimeout(() => {
          setCopied(false)
        }, 1200)
      })
    }, [copied, props.text])
    const label = copied ? t('rich.copied') : t('rich.copy')
    return (
      <button type="button" className={`lc-rich-copy${copied ? ' lc-rich-copy-on' : ''}`} title={label} aria-label={label} onClick={onCopy}>
        {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
      </button>
    )
  }

  function JsonBody(props: { data: object | unknown[]; labels: JsonTreeLabels }): ReactElement {
    const ref = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
      const root = ref.current
      /* v8 ignore next 2 */
      if (root === null) return
      const previous = document.activeElement as HTMLElement | null
      let clicked = 0
      for (const el of root.querySelectorAll('[role=tree] > [role=treeitem] > [data-json-expander]')) {
        if (clicked >= JSON_EXPAND_MAX) break
        if (el.getAttribute('aria-expanded') !== 'false') continue
        ;(el as HTMLElement).click()
        clicked += 1
      }
      /* v8 ignore next 1 */
      if (clicked > 0) previous?.focus({ preventScroll: true })
    }, [props.data])
    return (
      <div ref={ref} className="lc-ts-desc-json">
        <JsonTree data={props.data} label={t('rich.json.label')} labels={props.labels} />
      </div>
    )
  }

  function RichText(props: { text: string; mode: RichMode }): ReactElement {
    const mdLabels = useMemo<MarkdownChrome>(() => ({ code: { copyLabel: t('rich.md.copy'), copiedLabel: t('rich.md.copied') }, footnotes: t('rich.md.footnotes') }), [t])
    const jsonLabels = useMemo<JsonTreeLabels>(
      () => ({
        copyValue: t('rich.json.copyValue'),
        copyJson: t('rich.json.copyJson'),
        copyPath: t('rich.json.copyPath'),
        copyPrettyJson: t('rich.json.copyPrettyJson'),
        copyCompactJson: t('rich.json.copyCompactJson'),
        copied: t('rich.json.copied'),
        copyFailed: t('rich.json.copyFailed'),
        collapseNode: t('rich.json.collapse'),
        expandNode: t('rich.json.expand'),
        copyButtonTitle: action => t('rich.json.copyOptions', { action }),
      }),
      [t],
    )
    const json = useMemo(() => (props.mode === 'json' ? jsonOf(props.text) : null), [props.text, props.mode])
    if (props.mode === 'json' && json !== null) return <JsonBody data={json} labels={jsonLabels} />
    if (props.mode !== 'raw')
      return (
        <div className="lc-ts-desc-md">
          <Markdown text={props.text} labels={mdLabels} />
        </div>
      )
    return <RawText text={props.text} />
  }

  function useRichFind(text: string, mode: RichMode): RichFind {
    const [open, setOpen] = useState(false)
    const [query, setQuery] = useState('')
    const [needle, setNeedle] = useState('')
    const [active, setActive] = useState(0)
    const [count, setCount] = useState(0)
    const [capped, setCapped] = useState(false)
    const bodyRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
      if (!open || query === '') {
        setNeedle('')
        return
      }
      const id = window.setTimeout(() => {
        setNeedle(query)
        setActive(0)
      }, FIND_DEBOUNCE_MS)
      return () => {
        window.clearTimeout(id)
      }
    }, [open, query])

    useEffect(() => {
      if (open) inputRef.current?.focus()
    }, [open])

    const onFound = useCallback((nextCount: number, nextCapped: boolean): void => {
      setCount(prev => (prev === nextCount ? prev : nextCount))
      setCapped(prev => (prev === nextCapped ? prev : nextCapped))
      setActive(current => {
        const next = clampActive(current, nextCount)
        return current === next ? current : next
      })
    }, [])
    useMarkSession({ rootRef: bodyRef, needle: open ? needle : '', active, skip: MARKDOWN_SEARCH_SKIP, deps: [text, mode], onFound, restoreOnCleanup: true })

    const step = useCallback(
      (delta: number) => {
        setActive(a => stepMatch(a, count, delta))
      },
      [count],
    )
    const onKey = useCallback(
      (ev: ReactKeyboardEvent<HTMLInputElement>) => {
        if (ev.key === 'Enter') {
          ev.preventDefault()
          step(ev.shiftKey ? -1 : 1)
        } else if (isBareEscape(ev) && ev.currentTarget.value === '') {
          ev.preventDefault()
          setOpen(false)
        }
      },
      [step],
    )

    const findLabel = t('rich.find')
    const iconBtn = (label: string, glyph: ReactElement, onClick: () => void, disabled = false) => (
      <button type="button" className="lc-find-btn" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
        {glyph}
      </button>
    )
    const button = (
      <button
        type="button"
        className={`lc-find-btn${open ? ' lc-find-btn-on' : ''}`}
        title={findLabel}
        aria-label={findLabel}
        onClick={() => {
          setOpen(o => !o)
        }}
      >
        <IconSearch size={13} />
      </button>
    )
    const bar = !open ? null : (
      <div className="lc-find">
        <ClearableInput inputRef={inputRef} className="lc-find-input" value={query} placeholder={t('rich.findPlaceholder')} clearLabel={t('field.clear')} onChange={setQuery} onKeyDown={onKey} />
        {needle !== '' ? <span className="lc-find-count">{`${String(count > 0 ? active + 1 : 0)}/${String(count)}${capped ? '+' : ''}`}</span> : null}
        {iconBtn(
          t('rich.findPrev'),
          <IconChevronUp size={13} />,
          () => {
            step(-1)
          },
          count === 0,
        )}
        {iconBtn(
          t('rich.findNext'),
          <IconChevronDown size={13} />,
          () => {
            step(1)
          },
          count === 0,
        )}
        {iconBtn(t('rich.findClose'), <IconClose size={13} />, () => {
          setOpen(false)
        })}
      </div>
    )
    return { button, bar, bodyKey: `${mode}:${text}`, bodyRef }
  }

  function useRichView(text: string, allowJson = true): RichView {
    const [mode, setPick, json] = useRichMode(text, allowJson)
    const find = useRichFind(text, mode)
    const tools = (
      <>
        <RichSwitch mode={mode} json={json} onPick={setPick} />
        <RichCopy text={text} />
        {find.button}
      </>
    )
    const body = (
      <>
        {find.bar}
        <div key={find.bodyKey} ref={find.bodyRef}>
          <RichText text={text} mode={mode} />
        </div>
      </>
    )
    return { tools, body }
  }

  return { RichText, RichSwitch, RichCopy, useRichMode, useRichFind, useRichView }
}
