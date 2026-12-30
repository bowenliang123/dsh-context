import {useEffect, useId, useMemo, useState, type ReactElement, type ReactNode} from 'react'
import {parsePtcSdk, ptcSdkBlockText, ptcSdkSectionText, ptcSdkToolsModelOf, toolGuidanceSectionName, type PtcSdkActive, type PtcSdkSectionRef, type PtcSdkTool} from '../../shared/ptcSdk'
import {UNKNOWN_TOOL_SOURCE, type HeaderEpochContent, type HeaderRecord, type HeaderTool} from '../../shared/types'
import {fmt} from '../format'
import type {Translate} from '../i18n'
import type {DefaultToolSort} from '../settings'
import type {ToolSourcesFetcher} from './browserProps'
import type {CatToolsModel} from './browserRows'
import {rowsBlock} from './browserRowsBlock'
import {RowToolbar, TextSection, ToolSchema} from './browserToolCard'
import {fetchMissNote, useFetchOnMiss} from './fetchOnMiss'
import type {RichKit} from './richText'
import {Section} from './section'
import type {SurfaceWindow} from './useRowWindow'

type ToolSchemaLabels = {desc: string; title: string; empty: string; show: string; hide: string}
type HeaderFetcher = ((seq: number) => Promise<HeaderEpochContent | null>) | undefined

export type ElemRowFn = (
  key: string,
  tag: ReactNode | null,
  preview: string,
  tokens: number,
  time: number | undefined,
  body: ReactNode,
  err?: boolean,
  trailing?: ReactNode,
  stamp?: {turn: number; step: number; pending: boolean} | null,
  opts?: {open?: boolean; onHover?: (over: boolean) => void; tabIndex?: number; rowRef?: (el: HTMLElement | null) => void},
) => ReactElement

export interface ToolsCategoryBodyProps {
  header: HeaderRecord | null
  headersMissing: boolean
  headerContent: ReadonlyMap<number, HeaderEpochContent>
  headerNote: ReactNode
  innerNote: ReactNode
  rich: RichKit
  lineLabel: (n: number) => string
  t: Translate
  topModel: CatToolsModel | null
  toolSort: DefaultToolSort
  setToolSort: (k: DefaultToolSort) => void
  rowQuery: string
  setRowQuery: (v: string) => void
  catScope: SurfaceWindow
  setCatRowsEl: (el: HTMLDivElement | null) => void
  stampFor: (seq: number) => {turn: number; step: number; pending: boolean} | null
  elemRow: ElemRowFn
  toolHitsOf: (tool: HeaderTool) => number
  sdkActive: PtcSdkActive
  fetchHeader: HeaderFetcher
  sessionScope: string | undefined
  toolTally?: Record<string, number>
  fetchToolSources?: ToolSourcesFetcher
}

const NO_TOOL_ROWS: ReadonlyMap<string, {name: string; description?: string; schema?: unknown}> = new Map()
const TALLY_KEY_MAX_CHARS = 120

function toolPluginTagOf(plugin: string | undefined, t: Translate): ReactNode {
  if (plugin === undefined) return null
  return (
    <span className="lc-br-tag lc-br-tool-plugin" title={plugin === UNKNOWN_TOOL_SOURCE ? t('tool.unknownTitle') : `${plugin} · ${t('tool.plugin')}`}>
      {plugin === UNKNOWN_TOOL_SOURCE ? t('tool.unknown') : plugin}
    </span>
  )
}

export function ToolsCatCount(props: {t: Translate; count: number; innerCount: number}): ReactElement {
  const {t, count, innerCount} = props
  return (
    <span className={`lc-br-cat-count${innerCount > 0 ? ' lc-br-cat-count-multi' : ''}`}>
      {innerCount > 0 ? (
        <>
          <span className="lc-br-cat-count-part">{t('browser.items', {n: count})}</span> <span className="lc-br-cat-count-part">{`(${t('browser.items', {n: innerCount})})`}</span>
        </>
      ) : (
        t('browser.items', {n: count})
      )}
    </span>
  )
}
function tallyHitsOf(tally: Record<string, number> | undefined, name: string): number {
  const key = name.length > TALLY_KEY_MAX_CHARS ? name.slice(0, TALLY_KEY_MAX_CHARS) : name
  if (tally === undefined || !Object.hasOwn(tally, key)) return 0
  return tally[key] ?? 0
}

function topToolBodyOf(
  content: HeaderEpochContent | undefined,
  contentByName: ReadonlyMap<string, {name: string; description?: string; schema?: unknown}>,
  tool: HeaderTool,
  headerNote: ReactNode,
  rich: RichKit,
  lineLabel: (n: number) => string,
  labels: ToolSchemaLabels,
  t: Translate,
): ReactNode {
  if (content === undefined) return <div className="lc-br-note">{headerNote}</div>
  const row = contentByName.get(tool.name)
  if (row === undefined) return <div className="lc-br-note">{t('browser.notInLog')}</div>
  return <ToolSchema description={row.description} schema={row.schema} rich={rich} lines={lineLabel} labels={labels} />
}

interface PtcSdkToolCardProps {
  tool: PtcSdkTool
  hits: number
  rich: RichKit
  lineLabel: (n: number) => string
  labels: ToolSchemaLabels
  t: Translate
  toolSections: ReadonlyMap<string, PtcSdkSectionRef>
  fetchHeader: HeaderFetcher
  sessionScope: string | undefined
}

function PtcSdkToolCard(props: PtcSdkToolCardProps) {
  const {tool, hits, rich, lineLabel, labels, t, toolSections, fetchHeader, sessionScope} = props
  const [open, setOpen] = useState(false)
  const [tsOpen, setTsOpen] = useState(false)
  const bodyId = useId()
  const guideSection = toolGuidanceSectionName(tool.name)
  const guidanceRef = toolSections.get(guideSection)
  const guideFetch = useFetchOnMiss(open && guidanceRef !== undefined ? guidanceRef.sysSeq : null, fetchHeader, 'dsh-context: inner tool guidance fetch failed', sessionScope)
  const guideText = guidanceRef !== undefined ? ptcSdkBlockText(guideFetch.values.get(guidanceRef.sysSeq), guidanceRef.contentIndex) : undefined
  return (
    <div className={`lc-br-elem${open ? ' lc-br-elem-on' : ''}`}>
      <button
        type="button"
        className="lc-br-elem-row hover:bg-(--dsw-alias-interactive-bg-hover)"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => {
          setOpen(o => !o)
        }}
      >
        <span className={`lc-br-chev${open ? ' lc-br-chev-on' : ''}`} />
        <span className="lc-br-preview" title={tool.binding}>
          {tool.name}
        </span>
        {toolPluginTagOf(tool.plugin, t)}
        <span className="lc-br-hits" title={t('tool.innerHitsTip')}>{`×${fmt(hits)}`}</span>
        <span className="lc-br-tokens" title={t('tool.innerRowTokenTip')}>{`≈${fmt(tool.tokens)}`}</span>
      </button>
      {open ? (
        <div id={bodyId} className="lc-br-content">
          {tool.description !== undefined ? <TextSection label={labels.desc} text={tool.description} rich={rich} lines={lineLabel} /> : null}
          {tool.params !== null ? (
            tool.params.length > 0 ? (
              <Section label={labels.title} count={tool.params.length}>
                {tool.params.map(p => (
                  <div key={p.name} className="lc-ts-param-row">
                    <span className="lc-ts-param-name" title={p.name}>
                      {p.name}
                    </span>
                    <span className="lc-ts-param-type" title={p.typeText}>
                      {p.typeText}
                    </span>
                    <span className={p.optional ? 'lc-ts-param-req-off' : 'lc-ts-param-req'}>{p.optional ? '·' : '✓'}</span>
                    {p.doc !== undefined ? <span className="lc-ts-param-desc">{p.doc}</span> : null}
                  </div>
                ))}
              </Section>
            ) : (
              <div className="lc-ts-params-empty">{labels.empty}</div>
            )
          ) : (
            <pre className="lc-ts-desc-body lc-br-dim">{tool.signature}</pre>
          )}
          {tool.params !== null ? (
            <div className="lc-ts-json lc-ptc-ts-box">
              <button
                type="button"
                className="lc-ts-json-toggle hover:text-(--dsw-alias-label-primary) hover:underline"
                aria-expanded={tsOpen}
                onClick={() => {
                  setTsOpen(o => !o)
                }}
              >
                {`${tsOpen ? '▾ ' : '▸ '}${t(tsOpen ? 'tool.tsHide' : 'tool.tsShow')}`}
              </button>
              {tsOpen ? <pre className="lc-ts-desc-body lc-br-dim">{tool.signature}</pre> : null}
            </div>
          ) : null}
          {tool.outputType !== undefined ? (
            <Section label={t('tool.returns')}>
              <div className="lc-ptc-ret">{tool.outputType}</div>
            </Section>
          ) : null}
          {guideText !== undefined && guideText !== '' ? <TextSection label={`${t('tool.guidance')} · ${guideSection}`} text={guideText} rich={rich} lines={lineLabel} /> : null}
          {guidanceRef !== undefined && guideText === undefined ? (
            <div className="lc-br-note">{fetchMissNote(t, fetchHeader, guideFetch.state, guideFetch.retry, 'browser.headerMetaOnly')}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function SortGroup(props: {value: string; onPick: (k: DefaultToolSort) => void; t: Translate}): ReactElement {
  return (
    <span className="lc-gran" role="group" title={props.t('tool.sortTip')}>
      {(['size', 'count', 'name'] as const).map(k => (
        <button
          key={k}
          type="button"
          className={`lc-gran-btn${props.value === k ? ' lc-gran-on' : ''}`}
          aria-pressed={props.value === k}
          onClick={() => {
            props.onPick(k)
          }}
        >
          {props.t(`tool.sort.${k}`)}
        </button>
      ))}
    </span>
  )
}

interface InnerSdkPanelProps {
  sdkText: string | undefined
  sdkTools: PtcSdkTool[]
  innerNote: ReactNode
  toolTally?: Record<string, number>
  initialSort: DefaultToolSort
  rich: RichKit
  lineLabel: (n: number) => string
  labels: ToolSchemaLabels
  t: Translate
  toolSections: ReadonlyMap<string, PtcSdkSectionRef>
  fetchHeader: HeaderFetcher
  sessionScope: string | undefined
  fetchToolSources?: ToolSourcesFetcher
}

function InnerSdkPanel(props: InnerSdkPanelProps): ReactElement {
  const {sdkText, sdkTools, innerNote, toolTally, initialSort, rich, lineLabel, labels, t, toolSections, fetchHeader, sessionScope, fetchToolSources} = props
  const [innerQuery, setInnerQuery] = useState('')
  const [innerSort, setInnerSort] = useState<DefaultToolSort>(() => initialSort)
  const [sources, setSources] = useState<ReadonlyMap<string, string> | null>(null)
  useEffect(() => {
    if (fetchToolSources === undefined || sdkTools.length === 0) {
      setSources(null)
      return
    }
    let alive = true
    setSources(null)
    void fetchToolSources(sdkTools.map(tool => tool.name)).then(next => {
      if (alive) setSources(next)
    })
    return () => {
      alive = false
    }
  }, [fetchToolSources, sdkTools])
  const sourcedTools = useMemo(
    () =>
      sources === null
        ? sdkTools
        : sdkTools.map(tool => {
            const plugin = sources.get(tool.name)
            return plugin === undefined ? tool : {...tool, plugin}
          }),
    [sdkTools, sources],
  )
  const innerModel = useMemo(() => ptcSdkToolsModelOf(sourcedTools, innerQuery, innerSort, name => tallyHitsOf(toolTally, name)), [innerQuery, innerSort, sourcedTools, toolTally])
  if (sdkText === undefined) return <div className="lc-br-note">{innerNote}</div>
  if (sdkTools.length === 0) return <TextSection label={t('tool.innerRawSdk')} text={sdkText} rich={rich} lines={lineLabel} />
  return (
    <div>
      <RowToolbar value={innerQuery} placeholder={t('tool.innerSearch')} clearLabel={t('field.clear')} count={innerModel.shown.length} tokens={innerModel.shownTokens} onChange={setInnerQuery}>
        <SortGroup value={innerSort} onPick={setInnerSort} t={t} />
      </RowToolbar>
      {innerModel.shown.length === 0 ? (
        <div className="lc-br-note">{t('tool.noMatch')}</div>
      ) : (
        <div className="lc-br-rows lc-ptc-inner-rows">
          {innerModel.shown.map(tool => (
            <PtcSdkToolCard
              key={tool.name}
              tool={tool}
              hits={tallyHitsOf(toolTally, tool.name)}
              rich={rich}
              lineLabel={lineLabel}
              labels={labels}
              t={t}
              toolSections={toolSections}
              fetchHeader={fetchHeader}
              sessionScope={sessionScope}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function ToolsCategoryBody(props: ToolsCategoryBodyProps): ReactElement {
  const {
    header,
    headersMissing,
    headerContent,
    headerNote,
    innerNote,
    rich,
    lineLabel,
    t,
    topModel,
    toolSort,
    setToolSort,
    rowQuery,
    setRowQuery,
    catScope,
    setCatRowsEl,
    stampFor,
    elemRow,
    toolHitsOf,
    toolTally,
    sdkActive,
    fetchHeader,
    sessionScope,
    fetchToolSources,
  } = props
  const sdkText = useMemo(() => ptcSdkSectionText(headerContent, sdkActive.sdk), [headerContent, sdkActive])
  const sdkTools = useMemo(() => (sdkText === undefined || sdkText === '' ? [] : parsePtcSdk(sdkText)), [sdkText])
  const hasInnerSdk = sdkActive.sdk?.contentIndex !== undefined && (sdkText === undefined || sdkText !== '')
  const preferInnerDefault = hasInnerSdk && (header === null || (header.tools.length === 1 && header.tools[0].name === 'run_code'))
  const [subMode, setSubMode] = useState<'top' | 'inner'>(() => (preferInnerDefault ? 'inner' : 'top'))
  const labels: ToolSchemaLabels = {desc: t('tool.desc'), title: t('tool.params'), empty: t('tool.paramsEmpty'), show: t('tool.jsonToggle'), hide: t('tool.jsonHide')}
  const modeBar = hasInnerSdk ? (
    <div className="lc-ptc-tools-bar">
      <span className="lc-gran" role="group" aria-label={t('tool.viewSwitchTip')} title={t('tool.viewSwitchTip')}>
        <button
          type="button"
          className={`lc-gran-btn${subMode === 'top' ? ' lc-gran-on' : ''}`}
          aria-pressed={subMode === 'top'}
          onClick={() => {
            setSubMode('top')
          }}
        >
          {t('tool.topLevel')}
          <span className="lc-kind-n">{fmt(header !== null ? header.tools.length : 0)}</span>
        </button>
        <button
          type="button"
          className={`lc-gran-btn${subMode === 'inner' ? ' lc-gran-on' : ''}`}
          aria-pressed={subMode === 'inner'}
          onClick={() => {
            setSubMode('inner')
          }}
        >
          {t('browser.ptcInner')}
          <span className="lc-kind-n">{sdkText === undefined ? '…' : fmt(sdkTools.length)}</span>
        </button>
      </span>
    </div>
  ) : null

  const effectiveMode = modeBar === null ? 'top' : subMode
  const innerPanel = (
    <InnerSdkPanel
      key={header !== null ? header.seq : 'inner'}
      sdkText={sdkText}
      sdkTools={sdkTools}
      innerNote={innerNote}
      toolTally={toolTally}
      initialSort={toolSort}
      rich={rich}
      lineLabel={lineLabel}
      labels={labels}
      t={t}
      toolSections={sdkActive.toolSections}
      fetchHeader={fetchHeader}
      sessionScope={sessionScope}
      fetchToolSources={fetchToolSources}
    />
  )

  if (header === null) {
    const emptyNote = <div className="lc-br-note">{t(headersMissing ? 'browser.noHeader' : 'browser.noEpoch')}</div>
    return modeBar === null ? (
      emptyNote
    ) : (
      <div>
        {modeBar}
        {effectiveMode === 'top' ? emptyNote : innerPanel}
      </div>
    )
  }

  const content = headerContent.get(header.seq)
  const epochStamp = stampFor(header.seq)
  const model = topModel
  const contentByName = model !== null ? model.contentByName : NO_TOOL_ROWS
  const toolctl = (
    <RowToolbar value={rowQuery} placeholder={t('tool.search')} clearLabel={t('field.clear')} count={model?.shown.length ?? 0} tokens={model?.shownTokens ?? 0} onChange={setRowQuery}>
      <SortGroup value={toolSort} onPick={setToolSort} t={t} />
    </RowToolbar>
  )
  const topBody =
    model === null || model.shown.length === 0 ? (
      <div>
        {toolctl}
        <div className="lc-br-note">{t('tool.noMatch')}</div>
      </div>
    ) : (
      <div>
        {toolctl}
        {rowsBlock(
          model.shown.map(tool => `tool:${tool.name}`),
          catScope.onKeyDown,
          setCatRowsEl,
          catScope,
          (key, index) => {
            const tool = model.shown[index]
            const trailing = (
              <>
                {toolPluginTagOf(tool.plugin, t)}
                <span className="lc-br-hits" title={t('tool.hitsTip')}>{`×${fmt(toolHitsOf(tool))}`}</span>
              </>
            )
            return elemRow(key, null, tool.name, tool.tokens, undefined, topToolBodyOf(content, contentByName, tool, headerNote, rich, lineLabel, labels, t), false, trailing, epochStamp, {
              tabIndex: catScope.tabIndexFor(key),
              rowRef: catScope.measure(key),
            })
          },
        )}
      </div>
    )

  return modeBar === null ? (
    topBody
  ) : (
    <div>
      {modeBar}
      {effectiveMode === 'top' ? topBody : innerPanel}
    </div>
  )
}
