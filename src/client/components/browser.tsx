import {useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode} from 'react'
import {parsePtcSdk, ptcSdkActiveOf, ptcSdkSectionText} from '../../shared/ptcSdk'
import type {Category, HeaderRecord, HeaderTool, RequestRecord, SkillInfo, SurfaceNode, SystemPromptNode} from '../../shared/types'
import {CATS, CAT_COLOR, partsOf} from '../categories'
import {dnaBaseLabel, dnaOf, type DnaItem} from '../dna'
import {IconBrowse} from '../primitives'
import {innerTalliesOf, subCallsIndexOf} from '../ptcSubCalls'
import {revealRowInCard} from '../revealScroll'
import {conversationBySeqOf} from '../services'
import type {ContextSettings, DefaultDeltaBase, DefaultToolSort} from '../settings'
import {isSkillCatalogNode, skillCatalogIndexOf, type CatalogDescriptionIndex} from '../skillView'
import type {ViewKit} from '../viewkit'
import {makeAttachmentSection} from './attachments'
import {
  DNA_MIN_BAND,
  baseRequestOf,
  countOf,
  findRowByKey,
  nodeEstimateSize,
  safeIdPart,
  stepPickMatchesOf,
  stepPickOptionsOf,
  stepStampOf,
  systemOrdinalOf,
  systemRowsOf,
  type StepPickOption,
} from './browserHelpers'
import {NodeContent, byCatOf, conversationLacksDetail, conversationMergeOf, msgKindsOf, type RowKind} from './browserNodes'
import {assistantSubRowTags, subRowTags} from './browserPtcBits'
import {ptcSkillModelOf, ptcSkillSeqsOf, ptcSkillTrailingOf} from './browserPtcSkills'
import {catNodesModelOf, catToolsModelOf, flatNodesModelOf, makeNodeRowOf, type NodeRow} from './browserRows'
import {rowsBlock} from './browserRowsBlock'
import {makeSkillDetails} from './browserSkill'
import {makeSystemText, systemRowsElement} from './browserSystem'
import {schemaTextOf, RowToolbar, type DetailLabels} from './browserToolCard'
import {ToolsCatCount, ToolsCategoryBody} from './browserToolsTab'
import {assembleCached} from './derivedCache'
import {makeDetailNote} from './detailNote'
import {fetchMissNote, useFetchOnMiss} from './fetchOnMiss'
import {makeNodeText} from './nodes'
import {makeRichText} from './richText'
import type {StackedBarProps} from './stackedBar'
import {turnStepsOf} from './timelineModel'
import {useFetchManyOnMiss} from './useFetchManyOnMiss'
import {useSurfaceWindow, type SurfaceWindow} from './useRowWindow'
export type {CatFocus} from './browserHelpers'
export {stepStampOf} from './browserHelpers'
import {incrementHas, incrementOf, type IncrementCat} from '../../shared/increment'
import type {MapBlock} from '../treemap'
import {StepPick} from './browserPick'
import type {ContextBrowserProps} from './browserProps'
import {MapIcon, makeBrowserTreemap} from './browserTreemap'
import {useBrowserDelta} from './useBrowserDelta'
import {useLinkedToggle} from './useLinkedToggle'
export type {ContextBrowserProps} from './browserProps'

const NO_CATALOG_INDEX: CatalogDescriptionIndex = new Map()

export function makeContextBrowser(kit: ViewKit, StackedBar: (props: StackedBarProps) => ReactElement, settings: ContextSettings): (props: ContextBrowserProps) => ReactElement {
  const {t, fmt, fmtTime, catLabel} = kit
  const DetailNote = makeDetailNote(kit)
  const BrowserTreemap = makeBrowserTreemap(kit)
  const nodeText = makeNodeText(kit)
  const rich = makeRichText(kit)
  const {SkillBody, SkillCatalogBody} = makeSkillDetails(kit, rich)
  const AttachmentSection = makeAttachmentSection(kit)
  const lineLabel = (n: number): string => t(n === 1 ? 'block.line' : 'block.lines', {n})
  const systemText = makeSystemText({t, catLabel, rich, lines: lineLabel})

  return function ContextBrowser(props: ContextBrowserProps): ReactElement {
    const {data, headers} = props
    const [sel, setSel] = useState<'live' | number>('live')
    const [openCat, setOpenCat] = useState<string | null>(null)
    const [openElem, setOpenElem] = useState<string | null>(null)
    const [rowQuery, setRowQuery] = useState('')
    const [rowKind, setRowKind] = useState<RowKind | null>(null)
    const [toolSort, setToolSort] = useState<DefaultToolSort>(() => settings.defaultToolSort())
    const [dna, setDna] = useLinkedToggle(props.dna, props.onDnaChange)
    const [delta, setDelta] = useLinkedToggle(props.delta, props.onDeltaChange)
    const [deltaBase, setDeltaBase] = useState<DefaultDeltaBase>(() => settings.defaultDeltaBase())
    const [dnaKey, setDnaKey] = useState<string | null>(null)
    const [rowDnaKey, setRowDnaKey] = useState<string | null>(null)
    const [mapOn, setMapOn] = useState(false)
    const onOpenCat = props.onOpenCat
    const setCat = (c: string | null): void => {
      setOpenCat(c)
      if (onOpenCat !== undefined) onOpenCat(c)
    }

    const convNodes = props.convNodes
    const workspace = props.workspace
    const convBySeq = useMemo(() => conversationBySeqOf(convNodes ?? []), [convNodes])
    const ptcSkillSeqs = useMemo(() => ptcSkillSeqsOf(data.nodes, data.archive), [data.nodes, data.archive])

    const openSeq = openElem?.startsWith('n') ? Number(openElem.slice(1)) : null
    const openConv = openSeq !== null ? convBySeq.get(openSeq) : undefined
    const fetchContent = props.fetchContent
    const sessionScope = props.session
    const miss = useFetchOnMiss(
      openSeq !== null && !ptcSkillSeqs.has(openSeq) && (openConv === undefined || conversationLacksDetail(openConv)) ? openSeq : null,
      fetchContent,
      'dsh-context: targeted history read failed',
      sessionScope,
    )
    const bySeq = useMemo(() => conversationMergeOf(convBySeq, miss.values), [convBySeq, miss.values])
    const innerByCall = useMemo(() => subCallsIndexOf(bySeq.values()), [bySeq])
    const innerTallies = useMemo(() => innerTalliesOf(innerByCall), [innerByCall])
    const nextAsstBySeq = useMemo(() => {
      const sorted = [...data.nodes].sort((a, b) => a.seq - b.seq)
      const maxSeq = sorted.length > 0 ? sorted[sorted.length - 1].seq : 0
      const map = new Map<number, number>()
      let nextAsst = maxSeq + 1
      for (let i = sorted.length - 1; i >= 0; i--) {
        map.set(sorted[i].seq, nextAsst)
        if (sorted[i].cat === 'assistant') nextAsst = sorted[i].seq
      }
      return {map, fallback: maxSeq > 0 ? maxSeq + 1 : 1}
    }, [data.nodes])
    const innerLoader = useMemo(
      () => ({cutSeqFor: (anchorSeq: number) => nextAsstBySeq.map.get(anchorSeq) ?? nextAsstBySeq.fallback, fetch: props.fetchCallInner, scope: props.session}),
      [nextAsstBySeq, props.fetchCallInner, props.session],
    )
    const pinSeq = props.pinSeq
    useEffect(() => {
      setSel(pinSeq ?? 'live')
      setCat(null)
      setOpenElem(null)
    }, [pinSeq, onOpenCat])
    const rootRef = useRef<HTMLDivElement | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const idBase = useId()
    const [focusRowKey, setFocusRowKey] = useState<string | null>(null)
    const [catRowsEl, setCatRowsEl] = useState<HTMLDivElement | null>(null)
    const nodeFocus = props.nodeFocus
    useEffect(() => {
      if (nodeFocus === null || nodeFocus === undefined) return
      if (delta) {
        const step = nodeFocus.step === 'live' ? null : nodeFocus.step
        const target = step === null ? null : (data.requests.find(r => r.seq === step) ?? null)
        const targetSeq = target !== null ? target.seq : null
        const base = baseRequestOf(data.requests, target, deltaBase)
        const baseView = base === null ? null : assembleCached(data, headers, base.seq)
        if (!incrementHas(incrementOf(assembleCached(data, headers, targetSeq), baseView), nodeFocus.key)) setDelta(false)
      }
      setSel(nodeFocus.step)
      setCat(nodeFocus.cat)
      setOpenElem(nodeFocus.key)
      setRowQuery('')
      setRowKind(null)
      setFocusRowKey(nodeFocus.key)
      if (props.onNodeFocusHandled !== undefined) props.onNodeFocusHandled()
    }, [nodeFocus, props.onNodeFocusHandled, onOpenCat, delta, data, headers, deltaBase])
    const catFocus = props.catFocus
    useEffect(() => {
      if (catFocus === null || catFocus === undefined) return
      if (dna) setDna(false)
      if (delta) setDelta(false)
      setSel(catFocus.step ?? 'live')
      setCat(catFocus.cat)
      setOpenElem(null)
      setRowQuery(catFocus.query ?? '')
      setRowKind(catFocus.kind ?? null)
      setFocusRowKey(null)
      if (props.onCatFocusHandled !== undefined) props.onCatFocusHandled()
    }, [catFocus, props.onCatFocusHandled, onOpenCat, dna, delta])
    useEffect(() => {
      if (focusRowKey === null) return
      let frame = 0
      let attempts = 8
      const tick = (): void => {
        if (rootRef.current === null) return
        const row = findRowByKey(rootRef.current, focusRowKey)
        if (row !== null) {
          revealRowInCard(rootRef.current, row)
          return
        }
        attempts -= 1
        if (attempts <= 0) return
        frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
      return () => {
        cancelAnimationFrame(frame)
      }
    }, [focusRowKey])
    const missNote = fetchMissNote(t, fetchContent, miss.state, miss.retry, 'browser.noContent')
    const fetchSkills = props.fetchSkills
    const [skillCatalog, setSkillCatalog] = useState<ReadonlyMap<string, SkillInfo> | null>(null)
    const skillsOpen = openCat === 'skill' || dna
    useEffect(() => {
      if (!skillsOpen || fetchSkills === undefined) return
      let alive = true
      setSkillCatalog(null)
      void fetchSkills(workspace, sessionScope).then(next => {
        if (alive) setSkillCatalog(next)
      })
      return () => {
        alive = false
      }
    }, [fetchSkills, sessionScope, skillsOpen, workspace])

    const requests = data.requests
    const stepsOf = useMemo(() => turnStepsOf(requests), [requests])
    const stampOf = useMemo(() => stepStampOf(requests), [requests])
    const pendingStamp = useMemo(() => {
      let hasReq = false
      let lastSeq = -1
      let lastTurn = 0
      let lastStep = 0
      for (const r of requests) {
        if (hasReq && r.seq <= lastSeq) continue
        hasReq = true
        lastSeq = r.seq
        lastTurn = typeof r.turn === 'number' ? r.turn : -1
        lastStep = typeof r.step === 'number' ? r.step : -1
      }
      if (hasReq && (lastTurn < 0 || lastStep < 0)) return null
      let newestSeq = -1
      let newest: SurfaceNode | null = null
      for (const n of data.nodes)
        if (newest === null || n.seq > newestSeq) {
          newest = n
          newestSeq = n.seq
        }
      if (newest === null) return null
      const nextTurn = {turn: lastTurn + 1, step: 1}
      if (newest.cat === 'user') return nextTurn
      if (!hasReq) return null
      if (newest.cat === 'assistant' && !msgKindsOf(newest, bySeq.get(newest.seq)).tool) return nextTurn
      return {turn: lastTurn, step: lastStep + 1}
    }, [requests, data.nodes, bySeq])
    const hoverReq = props.previewSeq !== null && props.previewSeq !== undefined ? (requests.find(r => r.seq === props.previewSeq) ?? null) : null
    const req = hoverReq ?? (sel === 'live' ? null : (requests.find(r => r.seq === sel) ?? null))
    const actual = req ?? requests.reduce<RequestRecord | null>((a, r) => (a === null || r.seq > a.seq ? r : a), null)
    const seq = req !== null ? req.seq : null
    const pickOption = useMemo(() => {
      const live: StepPickOption = {value: 'live', label: t('browser.live')}
      const optionOf = (r: RequestRecord): StepPickOption => ({value: String(r.seq), label: t('browser.pickStep', {t: r.turn ?? 0, s: r.step ?? 0})})
      return {live, optionOf}
    }, [t, props.locale])
    const pickOptions = useMemo(() => stepPickOptionsOf(requests, sel, seq, pickOption.live, pickOption.optionOf), [requests, pickOption, sel, seq])
    const pickSearch = useMemo(() => (query: string) => stepPickMatchesOf(requests, query, pickOption.live, pickOption.optionOf), [requests, pickOption])
    const linked = req === null && props.onHoverKey !== undefined
    const linkKey = linked && props.hoverKey !== null && props.hoverKey !== 'free' ? props.hoverKey : null
    const refReq = baseRequestOf(requests, req, deltaBase)
    const hasBase = requests.length > 0
    const fetchDelta = props.fetchDelta
    const baseSeq = refReq === null ? null : refReq.seq
    const localView = useMemo(() => assembleCached(data, headers, seq), [data, headers, seq])
    const prevView = useMemo(() => (refReq !== null ? assembleCached(data, headers, refReq.seq) : null), [data, headers, refReq])
    const localDiff = useMemo(() => incrementOf(localView, prevView), [localView, prevView])
    const deltaRead = useBrowserDelta({fetchDelta, seq, baseSeq, session: props.session, revision: data.detailRev ?? 0, localView, prevView, localDiff})
    const view = deltaRead.view ?? localView
    const byCat = useMemo(() => byCatOf(view), [view])
    const diff = deltaRead.diff
    const inc = delta ? diff : null
    const badges = hasBase ? diff : null
    const approximate = deltaRead.approximate
    const deltaPending = deltaRead.pending
    const shownView = inc !== null ? {...view, system: inc.system, systems: inc.systems, header: inc.header, nodes: inc.nodes} : view
    const shownByCat = inc !== null ? inc.byCat : byCat
    const ptcSkills = useMemo(() => ptcSkillModelOf(view.nodes, shownByCat.skill ?? [], bySeq, inc === null && !dna), [view.nodes, shownByCat.skill, bySeq, inc, dna])
    const skillNodesByCat = useMemo(() => ({...shownByCat, skill: ptcSkills.catNodes}), [shownByCat, ptcSkills.catNodes])

    const toolsElemOpen = (): boolean => openElem === 'tools' || (openElem?.startsWith('tool:') ?? false)
    const fetchHeader = props.fetchHeader
    const headerSeq = shownView.header !== null ? shownView.header.seq : null
    const systemRows = useMemo(() => systemRowsOf(shownView.systems, shownView.system), [shownView.systems, shownView.system])
    const systemKeyOf = (sys: SystemPromptNode): string => (sys.seq === systemRows[systemRows.length - 1]?.seq ? 'sys' : `sys:${String(sys.seq)}`)
    const currentSystemSeq = view.system !== null ? view.system.seq : null
    const openSysSeq = openElem?.startsWith('sys:') ? Number(openElem.slice(4)) : null
    const sysOpen = (systemRows.length > 0 || (inc?.removedSystems.length ?? 0) > 0) && (openCat === 'system' || openElem === 'sys' || openSysSeq !== null)
    const toolsOpen = shownView.header !== null && (openCat === 'tools' || toolsElemOpen())
    const sdkActive = useMemo(() => ptcSdkActiveOf(view.systems), [view.systems])
    const contentKeys = [
      ...new Set([
        ...(sysOpen ? systemRows.map(sys => sys.seq) : []),
        ...(sysOpen && inc !== null ? view.systems.map(sys => sys.seq) : []),
        ...(sysOpen && inc !== null ? inc.removedSystems.map(sys => sys.seq) : []),
        ...(toolsOpen && headerSeq !== null ? [headerSeq] : []),
      ]),
    ]
    const epoch = useFetchManyOnMiss(contentKeys, fetchHeader, 'dsh-context: header content fetch failed', sessionScope)
    const headerContent = epoch.values
    const sdkPrefetch = useFetchOnMiss(sdkActive.sdk?.contentIndex !== undefined ? sdkActive.sdk.sysSeq : null, fetchHeader, 'dsh-context: inner SDK count fetch failed', sessionScope)
    const toolsHeaderContent = useMemo(() => {
      if (sdkPrefetch.values.size === 0) return headerContent
      const merged = new Map(headerContent)
      for (const [seq, value] of sdkPrefetch.values) merged.set(seq, value)
      return merged
    }, [headerContent, sdkPrefetch.values])
    const innerSdkText = useMemo(() => (dna ? undefined : ptcSdkSectionText(toolsHeaderContent, sdkActive.sdk)), [dna, toolsHeaderContent, sdkActive])
    const innerToolCount = useMemo(() => (innerSdkText === undefined || innerSdkText === '' ? 0 : parsePtcSdk(innerSdkText).length), [innerSdkText])
    const headerNote = fetchMissNote(t, fetchHeader, epoch.state, epoch.retry, 'browser.headerMetaOnly')
    const innerNote = fetchMissNote(t, fetchHeader, sdkPrefetch.state, sdkPrefetch.retry, 'browser.headerMetaOnly')

    const breakdown = req ?? data.current
    const parts = partsOf(breakdown)
    const total = breakdown.total
    const catTokensOf = (c: IncrementCat): number => (inc !== null ? inc.tokens[c] : breakdown[c] || 0)
    const pinKey = openCat !== null && catTokensOf(openCat as IncrementCat) > 0 ? openCat : null
    const pick = (v: string) => {
      setSel(v === 'live' ? 'live' : Number(v))
      setCat(null)
      setOpenElem(null)
    }

    const toolHits = new Map<string, number>()
    for (const n of view.nodes) if ((n.cat === 'tool' || n.cat === 'skill') && n.tool !== undefined) toolHits.set(n.tool, (toolHits.get(n.tool) ?? 0) + 1)
    const toolHitsOf = (tool: HeaderTool): number => toolHits.get(tool.name) ?? 0

    const catalogIndex = useMemo(() => (skillsOpen ? skillCatalogIndexOf([...data.archive, ...data.nodes]) : NO_CATALOG_INDEX), [data.archive, data.nodes, skillsOpen])
    const nodeRowOf = useMemo(() => makeNodeRowOf(kit, nodeText, ptcSkills.rowConvs, openElem, workspace), [kit, nodeText, ptcSkills.rowConvs, openElem, workspace])
    const flatModel = useMemo(() => (dna ? flatNodesModelOf(view.nodes, rowQuery, inc !== null ? inc.seqs : null, nodeRowOf) : {entries: [], tokens: 0}), [dna, inc, nodeRowOf, rowQuery, view])
    const flatKeyOf = useCallback((index: number): string => `n${String(flatModel.entries[index].r.n.seq)}`, [flatModel])
    const flatScope = useSurfaceWindow(scrollRef, {
      count: flatModel.entries.length,
      getKey: flatKeyOf,
      estimateSize: nodeEstimateSize,
      minCount: 30,
      overscan: 240,
      seed: 10,
      enabled: dna,
      focusKey: focusRowKey,
    })
    const flatScopeRef = useRef<SurfaceWindow | null>(null)
    flatScopeRef.current = flatScope
    const revealFlatKey = useCallback(
      (key: string): boolean => {
        const scope = flatScopeRef.current
        const el = scrollRef.current
        if (!dna || scope === null || el === null) return false
        scope.scrollToKey(key)
        requestAnimationFrame(() => {
          const row = findRowByKey(el, key)
          if (row !== null) revealRowInCard(rootRef.current, row)
        })
        return true
      },
      [dna],
    )
    const catModel = useMemo(() => {
      if (openCat === null || openCat === 'system') return null
      if (openCat === 'tools') {
        const header = shownView.header
        const content = header === null ? undefined : headerContent.get(header.seq)
        const tokens = inc !== null ? inc.tokens.tools : breakdown.tools
        return {kind: 'tools' as const, tools: catToolsModelOf(header?.tools ?? [], content, rowQuery, toolSort, toolHitsOf, tokens, schemaTextOf)}
      }
      if (dna) return null
      const c = openCat as Category
      const nodes = skillNodesByCat[c] ?? []
      const tokens = (c === 'skill' ? ptcSkills.fullTokens : undefined) ?? (inc !== null ? inc.tokens[c] : breakdown[c] || 0)
      return {kind: 'nodes' as const, nodes: catNodesModelOf(nodes, c, rowQuery, rowKind, nodeRowOf, tokens)}
    }, [breakdown, dna, headerContent, inc, nodeRowOf, openCat, ptcSkills.fullTokens, rowKind, rowQuery, skillNodesByCat, toolSort, view])
    const catKeyOf = useCallback(
      (index: number): string => {
        if (catModel === null) return ''
        if (catModel.kind === 'tools') return `tool:${catModel.tools.shown[index].name}`
        return `n${String(catModel.nodes.shown[index].n.seq)}`
      },
      [catModel],
    )
    const catCount = catModel === null ? 0 : catModel.kind === 'tools' ? catModel.tools.shown.length : catModel.nodes.shown.length
    const catScope = useSurfaceWindow(scrollRef, {
      count: catCount,
      getKey: catKeyOf,
      estimateSize: nodeEstimateSize,
      minCount: 30,
      overscan: 240,
      seed: 10,
      initial: 'start',
      enabled: catModel !== null,
      leadingEl: catRowsEl,
      focusKey: focusRowKey,
    })
    const catBodyIdOf = (key: string): string => `${idBase}-cat-${safeIdPart(key)}`
    const rowBodyIdOf = (key: string): string => `${idBase}-row-${safeIdPart(key)}`

    const dnaLabel = (it: DnaItem): string => {
      const base = dnaBaseLabel(it, t, catLabel)
      return it.time !== undefined ? `${base} · ${fmtTime(it.time)}` : base
    }
    const dnaItems = dna ? dnaOf(view).filter(it => inc === null || incrementHas(inc, it.key)) : null
    const dnaByKey = new Map(dnaItems?.map(it => [it.key, it] as const) ?? [])
    const dnaParts = dnaItems?.map(it => ({key: it.key, color: CAT_COLOR[it.cat], value: it.tokens, label: dnaLabel(it), group: it.cat})) ?? null
    const liveDnaKey = dnaKey !== null && dnaByKey.has(dnaKey) ? dnaKey : null
    const rowDnaLive =
      dna && rowDnaKey !== null && (rowDnaKey === 'tools' ? shownView.header !== null : rowDnaKey === 'system' ? shownView.system !== null : dnaByKey.has(rowDnaKey)) ? rowDnaKey : null
    useLayoutEffect(() => {
      if (liveDnaKey === null) return
      const row = rootRef.current?.querySelector('.lc-br-elem-echo') ?? null
      if (row !== null) revealRowInCard(rootRef.current, row)
      else revealFlatKey(liveDnaKey)
    }, [liveDnaKey, revealFlatKey])
    const pickDna = (key: string): void => {
      const it = dnaByKey.get(key)
      if (it === undefined) return
      openRow(it.cat, key)
    }

    const openRow = (c: string, key: string): void => {
      setCat(c)
      setRowQuery('')
      setRowKind(null)
      setOpenElem(key)
    }

    const toolCount = (c: string): number =>
      c === 'skill' ? ptcSkills.catNodes.length : inc !== null ? inc.counts[c as IncrementCat] + (c === 'system' ? inc.removedSystems.length : 0) : countOf(view, byCat, c)

    const headerlessOpenable = (c: string): boolean => inc === null && (c === 'system' || c === 'tools') && view.header === null

    const singleKeyOf = (c: string): string | null => {
      if (c === 'system') return systemRows.length === 1 ? systemKeyOf(systemRows[0]) : null
      if (c === 'tools') {
        const tools = shownView.header?.tools
        return tools?.length === 1 ? `tool:${tools[0].name}` : null
      }
      const nodes = skillNodesByCat[c as Category] ?? []
      return nodes.length === 1 ? `n${String(nodes[0].seq)}` : null
    }

    const toggleCat = (c: string) => {
      if (dna) {
        if (c === 'system' && shownView.system !== null) {
          setOpenCat(c)
          setRowQuery('')
          setOpenElem('sys')
        } else if (c === 'tools') {
          setOpenCat(c)
          setRowQuery('')
          setOpenElem('tools')
        }
        return
      }
      const openable = toolCount(c) > 0 || headerlessOpenable(c) || (c === 'tools' && sdkActive.sdk !== undefined)
      if (!openable) return
      if (openCat === c) {
        setCat(null)
        setOpenElem(null)
        return
      }
      setCat(c)
      setRowQuery('')
      setRowKind(null)
      setOpenElem(singleKeyOf(c))
    }
    const toggleElem = (key: string) => {
      if (dna && (key === 'tools' || key === 'sys')) {
        const open = key === 'tools' ? toolsElemOpen() : openElem === key
        setOpenElem(open ? null : key)
        setCat(open ? null : key === 'tools' ? 'tools' : 'system')
        if (!open) setRowQuery('')
        return
      }
      setOpenElem(openElem === key ? null : key)
    }

    const pickMapBlock = (c: string, b: MapBlock): void => {
      if (b.elem !== undefined) openRow(c, b.elem)
      else {
        setCat(c)
        setRowKind(null)
        setOpenElem(null)
        setRowQuery(b.query ?? '')
      }
    }

    const elemRow = (
      key: string,
      tag: ReactNode | null,
      preview: string,
      tokens: number,
      time: number | undefined,
      body: ReactNode,
      err = false,
      trailing: ReactNode = null,
      stamp: {turn: number; step: number; pending: boolean} | null = null,
      opts?: {open?: boolean; onHover?: (over: boolean) => void; tabIndex?: number; rowRef?: (el: HTMLElement | null) => void},
    ) => {
      const open = opts?.open ?? openElem === key
      const hover = opts?.onHover
      const bodyId = rowBodyIdOf(key)
      const echo = dna && liveDnaKey !== null && (liveDnaKey === key || (key === 'tools' && liveDnaKey.startsWith('tool:')))
      return (
        <div key={key} data-lc-key={key} ref={opts?.rowRef} className={`lc-br-elem${open ? ' lc-br-elem-on' : ''}${echo ? ' lc-br-elem-echo' : ''}`}>
          <button
            type="button"
            className="lc-br-elem-row hover:bg-(--dsw-alias-interactive-bg-hover)"
            tabIndex={opts?.tabIndex}
            aria-expanded={open}
            {...(open ? {'aria-controls': bodyId} : {})}
            onMouseEnter={
              hover !== undefined
                ? () => {
                    hover(true)
                  }
                : undefined
            }
            onMouseLeave={
              hover !== undefined
                ? () => {
                    hover(false)
                  }
                : undefined
            }
            onClick={() => {
              toggleElem(key)
            }}
          >
            <span className={`lc-br-chev${open ? ' lc-br-chev-on' : ''}`} />
            {err ? <span className="lc-br-err-dot" title={t('node.failed')} /> : null}
            {tag !== null ? <span className="lc-br-tags">{tag}</span> : null}
            <span className="lc-br-preview" title={preview}>
              {preview}
            </span>
            {trailing ?? null}
            {stamp !== null || time !== undefined ? (
              <span
                className={`lc-br-time${stamp !== null && stamp.pending ? ' lc-br-time-pending' : ''}`}
                title={stamp !== null ? t(stamp.pending ? 'browser.stepPendingTip' : 'browser.stepAtTip', {t: stamp.turn, s: stamp.step}) : undefined}
              >
                {stamp !== null ? t('browser.stepAt', {t: stamp.turn, s: stamp.step}) : ''}
                {stamp !== null && time !== undefined ? ' · ' : ''}
                {time !== undefined ? fmtTime(time) : ''}
              </span>
            ) : null}
            <span className="lc-br-tokens">{`≈${fmt(tokens)}`}</span>
          </button>
          {open ? (
            <div className="lc-br-content" id={bodyId}>
              {body}
            </div>
          ) : null}
        </div>
      )
    }

    const stampFor = (itemSeq: number): {turn: number; step: number; pending: boolean} | null => {
      const confirmed = stampOf(itemSeq)
      if (confirmed !== null) return {...confirmed, pending: false}
      if (!view.live || pendingStamp === null) return null
      return {...pendingStamp, pending: true}
    }

    const rowTagNode = (tag: string | null, names: readonly string[] | null, node?: SurfaceNode): ReactNode => {
      const sub = node === undefined ? null : node.cat === 'assistant' ? assistantSubRowTags(node, bySeq.get(node.seq), innerTallies, t) : subRowTags(node, t)
      if (sub !== null) return sub
      if (tag === null) return null
      if (names === null) return <span className="lc-br-tag">{tag}</span>
      const counts = new Map<string, number>()
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
      return [...counts.entries()].map(([name, count]) => (
        <span key={name} className="lc-br-tag">
          {count > 1 ? `${name} ×${String(count)}` : name}
        </span>
      ))
    }

    const detailLabels: DetailLabels = {
      thinking: t('block.thinking'),
      answer: t('block.answer'),
      content: t('block.content'),
      result: t('block.result'),
      summary: t('block.summary'),
      other: t('attach.other'),
      lines: lineLabel,
      callState: (err: boolean, exit: number | null) => (
        <span className={`lc-ts-call-state ${err ? 'lc-ts-call-err' : 'lc-ts-call-ok'}`}>
          <i />
          {err ? t('call.fail') + (exit !== null ? ` · ${t('call.exit', {n: exit})}` : '') : t('call.ok')}
        </span>
      ),
    }

    const messageRow = (r: NodeRow, tag: ReactNode, onHover?: (over: boolean) => void, opts?: {tabIndex?: number; rowRef?: (el: HTMLElement | null) => void; trailing?: ReactNode}): ReactElement => {
      const hint = r.conv === undefined || (conversationLacksDetail(r.conv) && !miss.values.has(r.n.seq)) ? missNote : t('browser.noContent')
      const skillName = r.n.skill
      const skillInfo = skillName === undefined ? undefined : skillCatalog?.get(skillName)
      const body =
        r.n.cat !== 'skill' ? (
          <NodeContent
            node={r.n}
            conv={r.conv}
            rich={rich}
            att={{Section: AttachmentSection, load: props.loadImage, open: props.openAttachment}}
            labels={detailLabels}
            hint={hint}
            t={t}
            workspace={workspace}
            innerByCall={innerByCall}
            innerLoader={innerLoader}
          />
        ) : isSkillCatalogNode(r.n) ? (
          <SkillCatalogBody node={r.n} conv={r.conv} loaded={ptcSkills.loadedSkillNames} hint={hint} />
        ) : (
          <SkillBody
            node={r.n}
            conv={r.conv}
            info={skillInfo}
            catalogIndex={catalogIndex}
            previewPath={props.previewPath}
            openExternalPath={props.openExternalPath}
            labels={detailLabels}
            hint={hint}
          />
        )
      return elemRow(`n${r.n.seq}`, tag, r.preview, r.n.tokens, r.n.time, body, r.rowErr, opts?.trailing ?? null, stampFor(r.n.seq), {onHover, tabIndex: opts?.tabIndex, rowRef: opts?.rowRef})
    }

    const catBody = (c: string): ReactNode => {
      if (c === 'system') {
        if (systemRows.length === 0 && (inc?.removedSystems.length ?? 0) === 0) return <div className="lc-br-note">{t(headers === null ? 'browser.noHeader' : 'browser.noEpoch')}</div>
        return systemRowsElement({
          rows: systemRows,
          promptRows: inc === null ? systemRows : view.systems,
          currentSeq: currentSystemSeq,
          removedSystems: inc?.removedSystems,
          delta: inc !== null,
          contents: headerContent,
          note:
            systemRows.length === 0 && inc !== null ? (
              headerNote
            ) : inc === null && systemRows.length > 1 ? (
              <div className="lc-br-note">{t('browser.systemVersionsNote', {n: systemRows.length})}</div>
            ) : null,
          chip: catChip('system'),
          elemRow,
          keyOf: systemKeyOf,
          stampOf: stampFor,
          previewOf: sys => systemText.previewOf(headerContent, sys, systemOrdinalOf(view.systems, sys)),
          bodyOf: sys => systemText.bodyOf(headerContent, headerNote, sys),
          t,
        })
      }
      if (c === 'tools') {
        return (
          <ToolsCategoryBody
            header={shownView.header}
            headersMissing={headers === null}
            headerContent={toolsHeaderContent}
            headerNote={headerNote}
            innerNote={innerNote}
            rich={rich}
            lineLabel={lineLabel}
            t={t}
            topModel={catModel?.kind === 'tools' ? catModel.tools : null}
            toolSort={toolSort}
            setToolSort={setToolSort}
            rowQuery={rowQuery}
            setRowQuery={setRowQuery}
            catScope={catScope}
            setCatRowsEl={setCatRowsEl}
            stampFor={stampFor}
            elemRow={elemRow}
            toolHitsOf={toolHitsOf}
            sdkActive={sdkActive}
            fetchHeader={fetchHeader}
            sessionScope={sessionScope}
            toolTally={data.toolTally}
            fetchToolSources={props.fetchToolSources}
          />
        )
      }
      if (catModel?.kind !== 'nodes') return <div className="lc-br-note">{t('browser.rowNoMatch')}</div>
      const model = catModel.nodes
      const shown = model.shown
      const rowctl =
        model.kindCounts === null ? (
          <RowToolbar value={rowQuery} placeholder={t(`browser.search.${c}`)} clearLabel={t('field.clear')} count={shown.length} tokens={model.shownTokens} onChange={setRowQuery} />
        ) : (
          <RowToolbar value={rowQuery} placeholder={t(`browser.search.${c}`)} clearLabel={t('field.clear')} count={shown.length} tokens={model.shownTokens} onChange={setRowQuery}>
            <span className="lc-gran" role="group" title={t('browser.kindTip')}>
              {model.kindCounts.map(({k, n}) => (
                <button
                  key={k}
                  type="button"
                  className={`lc-gran-btn${rowKind === k ? ' lc-gran-on' : ''}`}
                  aria-pressed={rowKind === k}
                  onClick={() => {
                    setRowKind(rowKind === k ? null : k)
                  }}
                >
                  {t(`browser.kind.${k}`)}
                  <span className="lc-kind-n">{fmt(n)}</span>
                </button>
              ))}
            </span>
          </RowToolbar>
        )
      if (shown.length === 0)
        return (
          <div>
            {rowctl}
            <div className="lc-br-note">{t('browser.rowNoMatch')}</div>
          </div>
        )
      const keys = shown.map(row => `n${String(row.n.seq)}`)
      return (
        <div>
          {rowctl}
          {rowsBlock(keys, catScope.onKeyDown, setCatRowsEl, catScope, (key, index) => {
            const row = shown[index]
            return messageRow(row, rowTagNode(row.tag, row.tagNames, row.n), undefined, {
              tabIndex: catScope.tabIndexFor(key),
              rowRef: catScope.measure(key),
              trailing: ptcSkillTrailingOf(t, row.n, ptcSkills.viaTools, ptcSkills.partialSeqs),
            })
          })}
        </div>
      )
    }

    const catChip = (cat: Category | 'system' | 'tools'): ReactElement => (
      <span className="lc-br-tag" style={{background: `color-mix(in srgb, ${CAT_COLOR[cat]} 14%, transparent)`, borderColor: `color-mix(in srgb, ${CAT_COLOR[cat]} 45%, transparent)`}}>
        {catLabel(cat)}
      </span>
    )

    const toolsGroupRow = (header: HeaderRecord): ReactElement => {
      const open = toolsElemOpen()
      return elemRow('tools', catChip('tools'), t('browser.items', {n: header.tools.length}), catTokensOf('tools'), undefined, catBody('tools'), false, null, stampFor(header.seq), {
        open,
        onHover: over => {
          setRowDnaKey(over ? 'tools' : null)
        },
      })
    }

    const systemRow = (sys: SystemPromptNode, index: number): ReactElement =>
      elemRow(
        systemKeyOf(sys),
        catChip('system'),
        systemText.previewOf(headerContent, sys, index),
        sys.tokens,
        undefined,
        systemText.bodyOf(headerContent, headerNote, sys),
        false,
        null,
        stampFor(sys.seq),
        {
          onHover: over => {
            setRowDnaKey(over ? 'system' : null)
          },
        },
      )

    const flatQ = rowQuery.trim().toLowerCase()
    const flatHeader = shownView.header
    const flatTail: ReactElement[] = []
    let flatTailTokens = 0
    if (dna && flatHeader?.tools.some(tool => tool.name.toLowerCase().includes(flatQ) || (tool.plugin ?? '').toLowerCase().includes(flatQ))) {
      flatTail.push(toolsGroupRow(flatHeader))
      flatTailTokens += catTokensOf('tools')
    }
    if (dna) {
      for (let index = systemRows.length - 1; index >= 0; index--) {
        const sys = systemRows[index]
        const preview = systemText.previewOf(headerContent, sys, systemOrdinalOf(view.systems, sys))
        const text = headerContent.get(sys.seq)?.system ?? ''
        if (!preview.toLowerCase().includes(flatQ) && !text.toLowerCase().includes(flatQ)) continue
        flatTail.push(systemRow(sys, systemOrdinalOf(view.systems, sys)))
        flatTailTokens += sys.tokens
      }
    }
    const flatCount = flatModel.entries.length + flatTail.length
    const flatTokens = flatModel.tokens + flatTailTokens
    const flatToolbar = (): ReactElement => (
      <RowToolbar value={rowQuery} placeholder={t('browser.search.flat')} clearLabel={t('field.clear')} count={flatCount} tokens={flatTokens} onChange={setRowQuery} />
    )
    const pctBase = inc !== null ? inc.total : total
    const pickSearchConfig = {filter: pickSearch, placeholder: t('browser.pick.search'), emptyLabel: t('browser.pick.empty'), clearLabel: t('field.clear')}

    return (
      <div className="lc-card lc-br" ref={rootRef}>
        <div className="lc-br-head">
          <div className="lc-card-title">
            <span className="lc-card-title-text">
              <IconBrowse size={14} />
              {t('browser.title')}
            </span>
            <span className="lc-gran lc-br-dna-ctl" role="group" title={t('browser.dnaTip')}>
              <button
                type="button"
                className={`lc-gran-btn${dna ? ' lc-gran-on' : ''}`}
                aria-pressed={dna}
                onClick={() => {
                  setDna(!dna)
                }}
              >
                {t('browser.dna')}
              </button>
            </span>
            <span className="lc-br-ctl">
              <StepPick value={seq === null ? 'live' : String(seq)} options={pickOptions} search={pickSearchConfig} ariaLabel={t('browser.pick.aria')} onChange={pick} />
              <span className="lc-gran lc-br-base-ctl" role="group" title={t('browser.base.tip')}>
                <button
                  type="button"
                  className={`lc-gran-btn${deltaBase === 'step' ? ' lc-gran-on' : ''}`}
                  aria-pressed={deltaBase === 'step'}
                  onClick={() => {
                    setDeltaBase('step')
                  }}
                >
                  {t('browser.base.step')}
                </button>
                <button
                  type="button"
                  className={`lc-gran-btn${deltaBase === 'turn' ? ' lc-gran-on' : ''}`}
                  aria-pressed={deltaBase === 'turn'}
                  onClick={() => {
                    setDeltaBase('turn')
                  }}
                >
                  {t('browser.base.turn')}
                </button>
              </span>
              <span className="lc-gran lc-br-mode-ctl" role="group" title={t('browser.deltaTip')}>
                <button
                  type="button"
                  className={`lc-gran-btn${delta ? '' : ' lc-gran-on'}`}
                  aria-pressed={!delta}
                  onClick={() => {
                    if (delta) setDelta(false)
                  }}
                >
                  {t('gran.total')}
                </button>
                <button
                  type="button"
                  className={`lc-gran-btn${delta ? ' lc-gran-on' : ''}`}
                  aria-pressed={delta}
                  onClick={() => {
                    if (!delta) setDelta(true)
                  }}
                >
                  {t('gran.delta')}
                </button>
              </span>
            </span>
          </div>

          <div className={`lc-br-bar${dna ? ' lc-br-bar-dna' : ''}`}>
            <div className="lc-br-bar-main">
              <div className="lc-br-meta">
                <b>{req !== null ? t('detail.step', {t: req.turn ?? 0, s: req.step ?? 0, n: stepsOf(req.turn)}) : t('browser.liveNow')}</b>
                {req !== null ? <span>{fmtTime(req.time)}</span> : null}
                <span className="lc-est">{inc !== null ? t('browser.addedOfTotal', {a: fmt(inc.total), n: fmt(total)}) : t('detail.estTotal', {n: fmt(total)})}</span>
                {actual !== null && actual.prompt !== undefined ? <span>{t('detail.actual', {n: fmt(actual.prompt)})}</span> : null}
                <span className="lc-br-pending" role="status" aria-label={deltaPending ? t('browser.deltaPending') : undefined} title={deltaPending ? t('browser.deltaPending') : undefined}>
                  {deltaPending ? '…' : ''}
                </span>
              </div>
              <StackedBar
                parts={dnaParts ?? (inc !== null ? inc.parts : parts)}
                height={10}
                hoverKey={dna ? (liveDnaKey ?? rowDnaLive ?? linkKey ?? pinKey) : (linkKey ?? pinKey)}
                onHoverKey={dna ? setDnaKey : linked ? props.onHoverKey : undefined}
                tip={dna}
                shareLabel={inc !== null ? t('browser.ofAdded') : undefined}
                onPickKey={dna ? pickDna : undefined}
                minBand={dna ? DNA_MIN_BAND : undefined}
              />
            </div>
            <button
              type="button"
              className={`lc-br-map-btn${mapOn ? ' lc-br-map-btn-on' : ''}`}
              title={t('browser.mapTip')}
              aria-label={t('browser.mapAria')}
              aria-pressed={mapOn}
              onClick={() => {
                setMapOn(!mapOn)
              }}
            >
              <MapIcon />
            </button>
          </div>

          {view.missingLive > 0 ? <div className="lc-br-note">{t('browser.missingLive', {n: view.missingLive})}</div> : null}
          {approximate ? <div className="lc-br-note">{t('browser.approx')}</div> : null}
          {props.detailState === 'loading' ? <DetailNote state="loading" className="lc-br-note" /> : null}
          {props.detailState === 'failed' && props.onDetailRetry !== undefined ? <DetailNote state="failed" onRetry={props.onDetailRetry} className="lc-br-note" /> : null}

          {dna ? flatToolbar() : null}
        </div>

        {mapOn ? (
          <BrowserTreemap
            view={shownView}
            emptyLabel={inc !== null ? t('browser.noAdded') : undefined}
            shareLabel={inc !== null ? t('browser.ofAdded') : undefined}
            openCat={openCat}
            hoverKey={linkKey}
            onHoverKey={dna ? undefined : linked ? props.onHoverKey : undefined}
            onPickCat={toggleCat}
            onPickBlock={pickMapBlock}
          />
        ) : null}

        <div className="lc-br-scroll" ref={scrollRef} aria-busy={deltaPending || undefined}>
          {dna ? (
            <div className="lc-br-flat" onKeyDown={flatScope.onKeyDown}>
              {flatScope.topPad > 0 ? <div className="lc-row-pad" style={{height: flatScope.topPad}} aria-hidden="true" /> : null}
              {flatModel.entries.slice(flatScope.from, flatScope.to + 1).map(({r, pos}) => {
                const key = `n${String(r.n.seq)}`
                return messageRow(
                  r,
                  <>
                    {catChip(r.n.cat)}
                    <span className="lc-br-pos">#{fmt(pos)}</span>
                    {rowTagNode(r.tag, r.tagNames, r.n)}
                  </>,
                  over => {
                    setRowDnaKey(over ? `n${String(r.n.seq)}` : null)
                  },
                  {tabIndex: flatScope.tabIndexFor(key), rowRef: flatScope.measure(key)},
                )
              })}
              {flatScope.bottomPad > 0 ? <div className="lc-row-pad" style={{height: flatScope.bottomPad}} aria-hidden="true" /> : null}
              {flatTail}
              {flatCount === 0 ? <div className="lc-br-note">{inc !== null && flatQ === '' && inc.items === 0 ? t('browser.noAdded') : t('browser.rowNoMatch')}</div> : null}
            </div>
          ) : (
            <div className="lc-br-cats">
              {CATS.map(c => {
                const count = toolCount(c.key)
                const v = catTokensOf(c.key)
                const countUp = badges !== null ? badges.counts[c.key] : 0
                const countDown = badges !== null ? badges.removed[c.key] : 0
                const tokenUp = badges !== null ? badges.tokenUp[c.key] : 0
                const tokenDown = badges !== null ? badges.tokenDown[c.key] : 0
                const openable = count > 0 || headerlessOpenable(c.key) || (c.key === 'tools' && sdkActive.sdk !== undefined)
                const open = openCat === c.key && openable
                return (
                  <div key={c.key} className={`lc-br-cat${openable ? '' : ' lc-br-cat-empty'}`} style={{'--lc-cat-hue': c.color} as CSSProperties}>
                    <button
                      type="button"
                      className={`lc-br-cat-row hover:bg-(--dsw-alias-interactive-bg-hover)${open ? ' lc-br-cat-open' : ''}${
                        countUp + countDown + tokenUp + tokenDown > 0 ? ' lc-br-cat-diff' : ''
                      }${linked && props.hoverKey === c.key ? ' lc-br-cat-on' : ''}`}
                      onMouseEnter={
                        linked
                          ? () => {
                              if (props.onHoverKey !== undefined) props.onHoverKey(c.key)
                            }
                          : undefined
                      }
                      onMouseLeave={
                        linked
                          ? () => {
                              if (props.onHoverKey !== undefined) props.onHoverKey(null)
                            }
                          : undefined
                      }
                      aria-expanded={open}
                      {...(open ? {'aria-controls': catBodyIdOf(c.key)} : {})}
                      onClick={() => {
                        toggleCat(c.key)
                      }}
                    >
                      <span className={`lc-br-chev${open ? ' lc-br-chev-on' : ''}`} />
                      <i style={{background: c.color}} />
                      <span className="lc-br-cat-label">{catLabel(c.key)}</span>
                      <span className="lc-br-count-grp">
                        {c.key === 'tools' ? (
                          <ToolsCatCount t={t} count={count} innerCount={inc === null ? innerToolCount : 0} />
                        ) : (
                          <span className="lc-br-cat-count">{t('browser.items', {n: count})}</span>
                        )}
                        {countUp > 0 ? <span className="lc-br-delta lc-br-delta-up">{`+${countUp}`}</span> : null}
                        {countDown > 0 ? <span className="lc-br-delta lc-br-delta-down">{`-${countDown}`}</span> : null}
                      </span>
                      <span className="lc-br-tokens-grp">
                        {tokenUp > 0 ? <span className="lc-br-tdelta lc-br-tdelta-up">{`+${fmt(tokenUp)}`}</span> : null}
                        {tokenDown > 0 ? <span className="lc-br-tdelta lc-br-tdelta-down">{`-${fmt(tokenDown)}`}</span> : null}
                        <span className="lc-br-tokens">{`≈${fmt(v)}`}</span>
                      </span>
                      <span className="lc-br-pct">{pctBase > 0 ? `${Math.round((v / pctBase) * 100)}%` : ''}</span>
                    </button>
                    {open ? (
                      <div className="lc-br-body" id={catBodyIdOf(c.key)}>
                        {catBody(c.key)}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    )
  }
}
