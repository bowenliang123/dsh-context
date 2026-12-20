import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { FileActivity, FileEntry } from '../fileActivity'
import { IconChevronDown, IconClose } from '../primitives'
import { createContextSettings, type ContextSettings } from '../settings'
import type { LocaleService } from '../services'
import type { DetailState } from '../timelineSource'
import { makeViewKit, type ViewKit } from '../viewkit'
import { HIDDEN_PANEL, useAnchoredPanel } from './anchoredPanel'
import { ClearableInput } from './clearableInput'
import { useEscapeClose } from './escapeClose'
import { makeFileCard, type FileAgentIdentity } from './fileCard'

export type PulseFileScopeOption = FileAgentIdentity

export interface PulseFileExternalScope {
  label: string
  hue?: string
  agentIds?: readonly string[]
  onClear?: () => void
}

export interface PulseFileActivityProps {
  activity: FileActivity
  agents: readonly PulseFileScopeOption[]
  selectedAgents: readonly string[] | null
  onSelectedAgentsChange: (ids: string[] | null) => void
  externalScope?: PulseFileExternalScope | null
  workspace?: string
  loading?: boolean
  failed?: number
  loaded?: number
  total?: number
  onRetry?: () => void
  onOpen?: (absPath: string) => void
  onPreview?: (entry: FileEntry) => boolean
  state?: DetailState
  settings?: ContextSettings
  locale?: LocaleService
  t: ViewKit['t']
}

const fileSettings: ContextSettings = createContextSettings()
const SEARCH_MIN_AGENTS = 5

function externalHueOf(scope: PulseFileExternalScope, agents: readonly PulseFileScopeOption[]): string | undefined {
  if (scope.hue !== undefined) return scope.hue
  const ids = scope.agentIds
  if (ids?.length !== 1) return undefined
  return agents.find(agent => agent.id === ids[0])?.hue
}

function hueStyleOf(hue: string | undefined): CSSProperties | undefined {
  return hue === undefined ? undefined : { '--lc-pf-hue': hue } as CSSProperties
}

function scopeLabelOf(
  selectedAgents: readonly string[] | null,
  agents: readonly PulseFileScopeOption[],
  t: ViewKit['t'],
): string {
  if (selectedAgents === null) return t('fleet.files.scope.all')
  if (selectedAgents.length === 0) return t('fleet.files.scope.none')
  if (selectedAgents.length === 1) {
    const id = selectedAgents[0]
    return agents.find(agent => agent.id === id)?.name ?? id
  }
  return t('fleet.files.scope.count', { n: selectedAgents.length })
}

interface FileScopePickerProps {
  agents: readonly PulseFileScopeOption[]
  selectedAgents: readonly string[] | null
  onSelectedAgentsChange: (ids: string[] | null) => void
  t: ViewKit['t']
}

function FileScopePicker(props: FileScopePickerProps): ReactElement {
  const { t, agents, selectedAgents } = props
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const firstBoxRef = useRef<HTMLInputElement | null>(null)
  const idBase = useId()
  const panelId = `${idBase}-panel`
  const searchable = agents.length > SEARCH_MIN_AGENTS
  const selectedSet = useMemo(
    () => (selectedAgents === null ? null : new Set(selectedAgents)),
    [selectedAgents],
  )
  const isChecked = (id: string): boolean => selectedSet === null || selectedSet.has(id)

  const close = useCallback((focusTrigger: boolean): void => {
    setOpen(false)
    setQuery('')
    if (focusTrigger) triggerRef.current?.focus()
  }, [])
  const dismiss = useCallback((): void => { close(false) }, [close])
  const spot = useAnchoredPanel(open, triggerRef, panelRef, dismiss)
  useEscapeClose(open, () => { close(true) }, false)

  useEffect(() => {
    if (!open) return
    if (searchable) {
      searchRef.current?.focus({ preventScroll: true })
      return
    }
    const first = firstBoxRef.current ?? panelRef.current
    first?.focus({ preventScroll: true })
  }, [open, searchable])

  const needle = query.trim().toLowerCase()
  const shownAgents = needle === ''
    ? agents
    : agents.filter(agent => `${agent.name} ${agent.id}`.toLowerCase().includes(needle))

  const toggle = (id: string, checked: boolean): void => {
    const current = new Set(selectedAgents ?? agents.map(agent => agent.id))
    if (checked) current.add(id)
    else current.delete(id)
    const next = agents.filter(agent => current.has(agent.id)).map(agent => agent.id)
    props.onSelectedAgentsChange(next.length === agents.length ? null : next)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`lc-pf-trigger${open ? ' lc-pf-trigger-on' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => { if (open) close(false); else setOpen(true) }}
      >
        <span className="lc-pf-trigger-label">{scopeLabelOf(selectedAgents, agents, t)}</span>
        <IconChevronDown size={11} />
      </button>
      {open ? createPortal(
        <div
          ref={panelRef}
          id={panelId}
          className="lc-pf-pop"
          role="dialog"
          aria-label={t('fleet.files.scope.dialog')}
          tabIndex={-1}
          style={spot ?? HIDDEN_PANEL}
        >
          <div className="lc-pf-pop-head">
            <span className="lc-pf-pop-title">{t('fleet.files.scope.label')}</span>
            <span className="lc-pf-pop-actions">
              <button
                type="button"
                className="lc-pf-act"
                disabled={selectedAgents === null}
                onClick={() => { props.onSelectedAgentsChange(null) }}
              >
                {t('fleet.files.scope.selectAll')}
              </button>
              <button
                type="button"
                className="lc-pf-act"
                disabled={selectedAgents !== null && selectedAgents.length === 0}
                onClick={() => { props.onSelectedAgentsChange([]) }}
              >
                {t('fleet.files.scope.clear')}
              </button>
            </span>
          </div>
          {searchable ? (
            <ClearableInput
              className="lc-pf-search"
              value={query}
              placeholder={t('fleet.pulse.searchLanes')}
              clearLabel={t('field.clear')}
              inputRef={searchRef}
              onChange={setQuery}
            />
          ) : null}
          <div className="lc-pf-list">
            {shownAgents.map((agent, index) => {
              const checked = isChecked(agent.id)
              return (
                <label key={agent.id} className={`lc-pf-opt${checked ? ' lc-pf-opt-on' : ''}`} title={agent.name}>
                  <input
                    ref={index === 0 ? firstBoxRef : undefined}
                    type="checkbox"
                    className="lc-pf-check"
                    checked={checked}
                    onChange={(ev) => { toggle(agent.id, ev.target.checked) }}
                  />
                  {agent.hue !== undefined ? (
                    <span className="lc-pf-hue" style={{ background: agent.hue }} aria-hidden="true" />
                  ) : null}
                  <span className="lc-pf-opt-name">{agent.name}</span>
                </label>
              )
            })}
            {shownAgents.length === 0 ? (
              <div className="lc-pf-empty">{needle === '' ? t('fleet.files.scope.empty') : t('fleet.pulse.noLaneMatch')}</div>
            ) : null}
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  )
}

export function PulseFileActivity(props: PulseFileActivityProps): ReactElement {
  const { t, agents, selectedAgents, activity, externalScope } = props
  const settings = props.settings ?? fileSettings
  const emptySelection = selectedAgents?.length === 0
  const emptyRef = useRef(emptySelection)
  emptyRef.current = emptySelection
  const FileCard = useMemo(() => {
    const fileT: ViewKit['t'] = (key, params) => {
      if (key === 'files.title') return t('fleet.files.title', params)
      if (key === 'files.empty' && emptyRef.current) return t('fleet.files.emptyNoAgents', params)
      return t(key, params)
    }
    return makeFileCard(makeViewKit(fileT, props.locale), settings)
  }, [t, settings, props.locale])

  const ext = externalScope ?? null
  const extHue = ext === null ? undefined : externalHueOf(ext, agents)
  const loaded = props.loaded ?? 0
  const total = props.total ?? 0
  const failed = props.failed ?? 0
  const loading = props.loading === true
  const fileState: DetailState | undefined = props.state
    ?? (loading ? 'loading' : failed > 0 ? 'failed' : undefined)
  const hasStatus = total > 0 || loading || failed > 0

  const toolbar = (
    <div className="lc-pf-bar">
      <div className="lc-pf-scope">
        {ext !== null ? (
          <span
            className={`lc-pf-external${ext.onClear === undefined ? ' lc-pf-external-static' : ''}`}
            style={hueStyleOf(extHue)}
          >
            <span className="lc-pf-external-tag">{t('fleet.files.scope.external')}</span>
            <span className="lc-pf-external-label" title={ext.label}>{ext.label}</span>
            {ext.onClear !== undefined ? (
              <button
                type="button"
                className="lc-pf-external-clear"
                aria-label={t('fleet.files.scope.clearExternal')}
                title={t('fleet.files.scope.clearExternal')}
                onClick={ext.onClear}
              >
                <IconClose size={10} />
              </button>
            ) : null}
          </span>
        ) : (
          <FileScopePicker
            agents={agents}
            selectedAgents={selectedAgents}
            onSelectedAgentsChange={props.onSelectedAgentsChange}
            t={t}
          />
        )}
      </div>
      {hasStatus ? (
        <div className="lc-pf-status">
          {total > 0 ? (
            <span className="lc-pf-meta">{t('fleet.files.meta.loaded', { loaded, total })}</span>
          ) : null}
          {loading ? <span className="lc-pf-meta lc-pf-loading">{t('fleet.files.meta.loading')}</span> : null}
          {failed > 0 ? (
            <span className="lc-pf-failed" title={t('fleet.files.meta.failedTip')}>
              <span>{t('fleet.files.meta.failed', { n: failed })}</span>
              {props.onRetry !== undefined ? (
                <button type="button" className="lc-pf-retry" onClick={props.onRetry}>{t('error.retry')}</button>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )

  return (
    <FileCard
      activity={activity}
      agents={props.agents}
      workspace={props.workspace}
      state={fileState}
      onRetry={props.onRetry}
      onOpen={props.onOpen}
      onPreview={props.onPreview}
      toolbar={toolbar}
    />
  )
}
