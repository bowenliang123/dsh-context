import {createElement as h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement} from 'react'
import {createPortal} from 'react-dom'
import {providerModelLabelOf} from '../agentTree'
import {makeAttachmentOpener} from '../attachmentSource'
import {COLD_TIMELINE} from '../coldTimeline'
import {measureDock} from '../dockMeasure'
import {headlineOf} from '../headline'
import {makeCallSubCallsFetcher, makeContentFetcher, makeHeaderFetcher, useHistoryFace} from '../historyPage'
import {modalStoreOf} from '../modalStore'
import {useSessionDetailWarm} from '../prefetch'
import {
  contextBreakdownOf,
  contextPressureOf,
  conversationNodesOf,
  headersOf,
  imageLoaderOf,
  projectionOf,
  seatKeyOf,
  seatOf,
  sessionAddressOf,
  workspaceOf,
  type ClientCtx,
  type SessionStandardProps,
} from '../services'
import type {ContextSettings} from '../settings'
import {readSkillCatalog} from '../skills'
import {makeDeltaFetcher, useTimelineSource} from '../timelineSource'
import {readToolSources} from '../toolSources'
import {useFileOpener, usePathPreview} from '../useFileOpener'
import type {ViewKit} from '../viewkit'
import {makeContextBrowser} from './browser'
import {makeCurrentComposition} from './currentComposition'
import {makeDetailNote} from './detailNote'
import {makeErrorBoundary} from './errorBoundary'
import {useEscapeClose} from './escapeClose'
import {makeLegend, makeStackedBar} from './stackedBar'
import {useConversationSurface} from './useConversationSurface'

export interface ContextModalProps extends SessionStandardProps {
  useContextModal?: (sel: (open: boolean) => boolean) => boolean
  warm?: boolean
}

type ModalSeat = NonNullable<ContextModalProps['useContextModal']>

const NO_MODAL: ModalSeat = () => false

export function makeContextModal(ctx: ClientCtx, kit: ViewKit, settings: ContextSettings): (props: ContextModalProps) => ReactElement | null {
  const {t} = kit
  const StackedBar = makeStackedBar(kit)
  const Legend = makeLegend(kit)
  const CurrentComposition = makeCurrentComposition(kit, StackedBar, Legend)
  const ContextBrowser = makeContextBrowser(kit, StackedBar, settings)
  const DetailNote = makeDetailNote(kit)
  const ErrorBoundary = makeErrorBoundary(t)

  function activeLocale(): string {
    const locale = ctx.locale
    return typeof locale.getLocale === 'function' ? locale.getLocale().active : 'en'
  }

  function ContextModalGate(props: ContextModalProps): ReactElement | null {
    const warm = props.warm === true
    const open = seatOf(props.useContextModal, NO_MODAL)
    useSessionDetailWarm(warm ? props.sessionId : undefined, warm ? props.useProjection : undefined)
    return open(s => s) ? h(ContextModalBody, props) : null
  }

  function ContextModalBody(props: ContextModalProps): ReactElement {
    const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
    const workspace = workspaceOf(ctx, sessionId !== '' ? sessionId : undefined)
    const source = useTimelineSource(props)
    const data = source.data ?? COLD_TIMELINE
    const pressure = projectionOf(props, 'contextPressure', contextPressureOf)
    const breakdown = projectionOf(props, 'contextBreakdown', contextBreakdownOf)
    const headers = projectionOf(props, 'contextHeaders', headersOf)
    const convNodes = conversationNodesOf(props)
    const [hoverCat, setHoverCat] = useState<string | null>(null)
    const [dock, setDock] = useState({left: 0, right: 0})
    const backdropRef = useRef<HTMLDivElement | null>(null)
    const cardRef = useRef<HTMLDivElement | null>(null)
    const surfaceRef = useRef<HTMLSpanElement | null>(null)
    useConversationSurface(surfaceRef, 'modal')
    const loadImage = useMemo(() => imageLoaderOf(ctx, sessionId !== '' ? sessionId : undefined), [ctx, sessionId])
    const openAttachment = useMemo(() => makeAttachmentOpener(ctx, sessionId !== '' ? sessionId : undefined, workspace), [ctx, sessionId, workspace])
    const previewPath = usePathPreview(ctx, sessionId !== '' ? sessionId : undefined, workspace)
    const openExternalPath = useFileOpener(ctx)

    const historyFace = useHistoryFace()

    const fetchContent = useMemo(() => (sessionId !== '' && historyFace !== undefined ? makeContentFetcher(() => sessionAddressOf(ctx, sessionId)) : undefined), [ctx, sessionId, historyFace])
    const fetchCallInner = useMemo(
      () => (typeof sessionId === 'string' && sessionId !== '' && historyFace !== undefined ? makeCallSubCallsFetcher(ctx, sessionId) : undefined),
      [ctx, sessionId, historyFace],
    )
    const fetchHeader = useMemo(() => (sessionId !== '' && historyFace !== undefined ? makeHeaderFetcher(() => sessionAddressOf(ctx, sessionId)) : undefined), [ctx, sessionId, historyFace])
    const fetchDelta = useMemo(() => (sessionId !== '' ? makeDeltaFetcher(sessionId) : undefined), [sessionId])

    const close = useCallback(() => {
      if (sessionId === '') return
      modalStoreOf(sessionId).set(false)
    }, [sessionId])

    useEffect(() => {
      if (source.detailState === 'ready') source.ensurePart('nodes')
    }, [source.detailState, source.ensurePart])

    useEscapeClose(true, close)

    useEffect(() => {
      const onKey = (ev: KeyboardEvent): void => {
        if (ev.key !== 'Enter') return
        const card = cardRef.current
        if (card !== null && ev.target instanceof Node && card.contains(ev.target)) return
        ev.preventDefault()
        ev.stopPropagation()
      }
      window.addEventListener('keydown', onKey, true)
      return () => {
        window.removeEventListener('keydown', onKey, true)
      }
    }, [])

    useLayoutEffect(() => {
      const dock = measureDock(surfaceRef.current)
      setDock({left: dock.left, right: dock.right})
      if (dock.frame === null) return
      const observer = new MutationObserver(() => {
        const next = measureDock(surfaceRef.current)
        setDock({left: next.left, right: next.right})
      })
      observer.observe(dock.frame, {attributes: true, attributeFilter: ['style']})
      return () => {
        observer.disconnect()
      }
    }, [])

    const head = headlineOf(data, pressure, breakdown)
    const subtitle = providerModelLabelOf(data.provider, data.model, data.reasoningEffort)

    return (
      <>
        <span ref={surfaceRef} hidden />
        {createPortal(
          <div ref={backdropRef} className="lc-modal-backdrop" style={{left: dock.left, right: dock.right}} onClick={close}>
            <div
              ref={cardRef}
              className="lc-modal-card lc-modal-fill"
              onClick={ev => {
                ev.stopPropagation()
              }}
            >
              <div className="lc-modal-head">
                <span className="lc-modal-title">{t('tab.context')}</span>
                <button className="lc-modal-close hover:text-(--dsw-alias-label-primary) hover:bg-(--dsw-alias-interactive-bg-hover)" aria-label={t('cmd.close')} onClick={close}>
                  ×
                </button>
              </div>

              {source.detailState === 'failed' && source.data === null ? (
                <DetailNote state="failed" onRetry={source.retryDetail} />
              ) : (
                <div className="lc-modal-body">
                  <CurrentComposition head={head} subtitle={subtitle} hoverKey={hoverCat} onHoverKey={setHoverCat} />
                  <ContextBrowser
                    data={data}
                    headers={headers}
                    convNodes={convNodes}
                    fetchContent={fetchContent}
                    fetchHeader={fetchHeader}
                    fetchCallInner={fetchCallInner}
                    fetchDelta={fetchDelta}
                    loadImage={loadImage}
                    openAttachment={openAttachment}
                    hoverKey={hoverCat}
                    onHoverKey={setHoverCat}
                    detailState={source.detailState}
                    onDetailRetry={source.retryDetail}
                    locale={activeLocale()}
                    session={sessionId !== '' ? sessionId : undefined}
                    workspace={workspace}
                    fetchSkills={readSkillCatalog}
                    fetchToolSources={readToolSources}
                    previewPath={previewPath}
                    openExternalPath={openExternalPath}
                  />
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
      </>
    )
  }

  return function ContextModal(props: ContextModalProps): ReactElement | null {
    const key = `${props.warm === true ? 'warm' : 'cold'}:${seatKeyOf(props)}`
    return h(ErrorBoundary, null, h(ContextModalGate, {...props, key}))
  }
}
