import { Fragment, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import type { SkillInfo, SurfaceNode } from '../../shared/types'
import type { ConversationNodeLike } from '../seats'
import { parseSkillBlock, skillDescriptionOf, skillMetaRowsOf, skillRawTextOf, type CatalogDescriptionIndex, type SkillMetaRow } from '../skillView'
import type { ViewKit } from '../viewkit'
import { TextSection, toolErrOf, type DetailLabels } from './browserToolCard'
import { ClearableInput } from './clearableInput'
import type { RichKit } from './richText'
import { Section } from './section'

interface SkillHeroProps {
  name: string
  info: SkillInfo | undefined
  metaRows: SkillMetaRow[]
  previewPath?: (path: string) => boolean
  openExternalPath?: (path: string) => void
}

interface SkillBodyProps {
  node: SurfaceNode
  conv: ConversationNodeLike | undefined
  info: SkillInfo | undefined
  catalogIndex: CatalogDescriptionIndex
  previewPath?: (path: string) => boolean
  openExternalPath?: (path: string) => void
  labels: DetailLabels
  hint: ReactNode
}

interface SkillCatalogBodyProps {
  node: SurfaceNode
  conv: ConversationNodeLike | undefined
  loaded: ReadonlySet<string>
  hint: ReactNode
}

function PathLink(props: { text: string; path: string; mono: boolean; previewPath?: (path: string) => boolean; openExternalPath?: (path: string) => void }): ReactElement {
  return (
    <button
      type="button"
      className={props.mono ? 'lc-sk-val-text lc-sk-mono lc-sk-path-link' : 'lc-sk-val-text lc-sk-path-link'}
      title={props.path}
      onClick={() => {
        if (props.previewPath?.(props.path) !== true) props.openExternalPath?.(props.path)
      }}
    >
      {props.text}
    </button>
  )
}

export function makeSkillDetails(kit: ViewKit, rich: RichKit): { SkillBody: (props: SkillBodyProps) => ReactElement; SkillCatalogBody: (props: SkillCatalogBodyProps) => ReactElement } {
  const { t } = kit
  const { RichCopy } = rich

  function SkillHero(props: SkillHeroProps): ReactElement {
    const source = props.info?.source ?? ''
    const provider = props.info?.provider ?? ''
    return (
      <div className="lc-ts-card">
        <div className="lc-sk-hero">
          <div className="lc-sk-top">
            <code className="lc-sk-name">{props.name}</code>
            {props.info?.modelInvocable === false && props.info.userInvocable === true ? <span className="lc-sk-chip">{t('skill.userOnly')}</span> : null}
            {props.info?.userInvocable === false && props.info.modelInvocable === true ? <span className="lc-sk-chip">{t('skill.modelOnly')}</span> : null}
            {source !== '' || provider !== '' ? (
              <span className="lc-sk-src-chips">
                {source !== '' ? (
                  <span className="lc-sk-src-chip">
                    {t('ov.skills.k.source')} <span className="lc-sk-src-v">{source}</span>
                  </span>
                ) : null}
                {provider !== '' ? (
                  <span className="lc-sk-src-chip">
                    {t('skill.provider')} <span className="lc-sk-src-v">{provider}</span>
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>
          {props.metaRows.length > 0 ? (
            <dl className="lc-sk-meta">
              {props.metaRows.map(row => {
                const target = row.openPath
                return (
                  <Fragment key={row.label}>
                    <dt className="lc-sk-k">{row.label}</dt>
                    <dd className="lc-sk-v">
                      {target !== undefined && (props.previewPath !== undefined || props.openExternalPath !== undefined) ? (
                        <PathLink text={row.value} path={target} mono={row.mono} previewPath={props.previewPath} openExternalPath={props.openExternalPath} />
                      ) : (
                        <span className={row.mono ? 'lc-sk-val-text lc-sk-mono' : 'lc-sk-val-text'}>{row.value}</span>
                      )}
                      {row.copy !== undefined ? <RichCopy text={row.copy} /> : null}
                    </dd>
                  </Fragment>
                )
              })}
            </dl>
          ) : null}
        </div>
      </div>
    )
  }

  function RawTextToggle(props: { raw: string }): ReactElement {
    const [rawOpen, setRawOpen] = useState(false)
    return (
      <div className="lc-ts-json">
        <button
          type="button"
          className="lc-ts-json-toggle hover:text-(--dsw-alias-label-primary) hover:underline"
          aria-expanded={rawOpen}
          onClick={() => {
            setRawOpen(open => !open)
          }}
        >
          {(rawOpen ? '▾ ' : '▸ ') + t('skill.rawText')}
        </button>
        {rawOpen ? <pre className="lc-ts-desc-body lc-br-dim">{props.raw}</pre> : null}
      </div>
    )
  }

  function SkillBody(props: SkillBodyProps): ReactElement {
    const { node, conv, info, labels } = props
    const rawText = skillRawTextOf(conv)
    const parsed = useMemo(() => parseSkillBlock(rawText), [rawText])
    const { err } = toolErrOf(node, conv)
    const skillKey = node.skill ?? parsed?.name ?? ''
    const description = skillDescriptionOf(props.catalogIndex, info, skillKey, node.seq)
    const name = parsed !== null && parsed.name !== '' ? parsed.name : skillKey
    const hero = (
      <SkillHero name={name} info={info} metaRows={skillMetaRowsOf(t, { info, description, resource: parsed?.resource })} previewPath={props.previewPath} openExternalPath={props.openExternalPath} />
    )
    if (parsed === null) {
      return (
        <>
          {hero}
          {rawText !== '' ? <TextSection label={err ? labels.result : t('skill.content')} text={rawText} rich={rich} lines={labels.lines} /> : <div className="lc-br-note">{props.hint}</div>}
        </>
      )
    }
    return (
      <>
        {hero}
        {parsed.instructions !== '' ? <TextSection label={t('skill.content')} text={parsed.instructions} rich={rich} lines={labels.lines} /> : null}
        <RawTextToggle raw={rawText} />
      </>
    )
  }

  function SkillCatalogBody(props: SkillCatalogBodyProps): ReactElement {
    const { node, loaded } = props
    const entries = node.catalog
    const rawText = skillRawTextOf(props.conv)
    const title = node.catalogUpdate === true ? t('form.catalog') : t('skill.catalogTag')
    const [view, setView] = useState<'list' | 'raw'>('list')
    const [query, setQuery] = useState('')
    const q = query.trim().toLowerCase()
    const shown = useMemo(
      () => (entries === undefined ? [] : q === '' ? entries : entries.filter(entry => entry.name.toLowerCase().includes(q) || entry.description.toLowerCase().includes(q))),
      [entries, q],
    )
    const canRaw = entries !== undefined && rawText !== ''
    const mode = view === 'raw' && canRaw ? 'raw' : 'list'
    return (
      <>
        <div className="lc-ts-card">
          <div className="lc-ts-card-head lc-ts-card-head-wrap">
            <b>{title}</b>
            {node.catalogIncomplete === true ? <span className="lc-sk-chip-warn">{t('skill.catalogIncomplete')}</span> : null}
            <span className="lc-ts-card-right lc-sk-cat-right">
              {mode === 'list' && entries !== undefined ? (
                <span className="lc-ts-card-meta">{q === '' ? t('skill.catalogCount', { n: entries.length }) : t('skill.catalogFiltered', { n: shown.length, total: entries.length })}</span>
              ) : null}
              {canRaw ? (
                <span className="lc-gran">
                  <button
                    type="button"
                    className={`lc-gran-btn${mode === 'raw' ? ' lc-gran-on' : ''}`}
                    aria-pressed={mode === 'raw'}
                    onClick={() => {
                      setView('raw')
                    }}
                  >
                    {t('rich.raw')}
                  </button>
                  <button
                    type="button"
                    className={`lc-gran-btn${mode === 'list' ? ' lc-gran-on' : ''}`}
                    aria-pressed={mode === 'list'}
                    onClick={() => {
                      setView('list')
                    }}
                  >
                    {t('skill.catalogView')}
                  </button>
                </span>
              ) : null}
            </span>
          </div>
          {entries === undefined ? null : mode === 'raw' ? (
            <pre className="lc-ts-desc-body lc-br-dim">{rawText}</pre>
          ) : (
            <>
              {entries.length > 0 ? (
                <div className="lc-sk-cat-bar">
                  <ClearableInput type="search" className="lc-sk-cat-search" value={query} placeholder={t('skill.catalogSearch')} clearLabel={t('field.clear')} onChange={setQuery} />
                </div>
              ) : null}
              <p className="lc-sk-cat-note">{t('skill.catalogNote')}</p>
              {entries.length === 0 ? (
                <div className="lc-br-note lc-sk-empty">{t('skill.catalogEmpty')}</div>
              ) : shown.length === 0 ? (
                <div className="lc-br-note lc-sk-empty">{t('skill.catalogNoMatch')}</div>
              ) : (
                <div className="lc-sk-cat-list">
                  {shown.map(entry => (
                    <div key={entry.name} className="lc-sk-cat-row">
                      <div className="lc-sk-cat-namegrp">
                        <code className="lc-sk-cat-name">{entry.name}</code>
                        {loaded.has(entry.name) ? <span className="lc-sk-cat-on">{t('skill.loaded')}</span> : null}
                      </div>
                      <span className="lc-sk-cat-desc">{entry.description}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        {rawText !== '' && entries !== undefined ? null : rawText !== '' ? (
          <Section label={t('skill.rawText')}>
            <pre className="lc-ts-desc-body lc-br-dim">{rawText}</pre>
          </Section>
        ) : (
          <div className="lc-br-note">{props.hint}</div>
        )}
      </>
    )
  }

  return { SkillBody, SkillCatalogBody }
}
