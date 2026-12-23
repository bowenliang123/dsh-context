import { useMemo, useState, type ReactElement, type ReactNode } from 'react'
import type { SkillInfo, SurfaceNode } from '../../shared/types'
import { skillOriginLabel } from '../labels'
import { IconSkill } from '../primitives'
import type { ConversationNodeLike } from '../seats'
import { parseSkillBlock, skillDescriptionOf, skillMetaRowsOf, skillRawTextOf, type CatalogDescriptionIndex, type SkillMetaRow } from '../skillView'
import type { ViewKit } from '../viewkit'
import { TextSection, toolErrOf, type DetailLabels } from './browserToolCard'
import type { RichKit } from './richText'
import { Section } from './section'

interface SkillHeroProps {
  name: string
  kindLabel: string
  info: SkillInfo | undefined
  description: string
  metaRows: SkillMetaRow[]
  status: ReactNode
}

interface SkillBodyProps {
  node: SurfaceNode
  conv: ConversationNodeLike | undefined
  info: SkillInfo | undefined
  catalogIndex: CatalogDescriptionIndex
  labels: DetailLabels
  hint: ReactNode
}

interface SkillCatalogBodyProps {
  node: SurfaceNode
  conv: ConversationNodeLike | undefined
  loaded: ReadonlySet<string>
  hint: ReactNode
}

export function makeSkillDetails(kit: ViewKit, rich: RichKit): { SkillBody: (props: SkillBodyProps) => ReactElement; SkillCatalogBody: (props: SkillCatalogBodyProps) => ReactElement } {
  const { t } = kit
  const { RichCopy } = rich

  function SkillHero(props: SkillHeroProps): ReactElement {
    return (
      <div className="lc-ts-card">
        <div className="lc-sk-hero">
          <div className="lc-sk-top">
            <span className="lc-sk-icon">
              <IconSkill size={14} />
            </span>
            <code className="lc-sk-name">{props.name}</code>
            <span className="lc-sk-chip">{props.kindLabel}</span>
            {props.info?.modelInvocable === false && props.info.userInvocable === true ? <span className="lc-sk-chip">{t('skill.userOnly')}</span> : null}
            {props.info?.userInvocable === false && props.info.modelInvocable === true ? <span className="lc-sk-chip">{t('skill.modelOnly')}</span> : null}
            {props.status !== null ? <span className="lc-sk-status">{props.status}</span> : null}
          </div>
          {props.description !== '' ? <p className="lc-sk-desc">{props.description}</p> : null}
          {props.metaRows.length > 0 ? (
            <dl className="lc-sk-meta">
              {props.metaRows.map(row => (
                <div key={row.label} className="lc-sk-row">
                  <dt className="lc-sk-k">{row.label}</dt>
                  <dd className="lc-sk-v">
                    <span className={row.mono ? 'lc-sk-val-text lc-sk-mono' : 'lc-sk-val-text'}>{row.value}</span>
                    {row.copy !== undefined ? <RichCopy text={row.copy} /> : null}
                  </dd>
                </div>
              ))}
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
    const { err, exit } = toolErrOf(node, conv)
    const isTool = conv?.kind === 'tool-result' || node.tool !== undefined
    const skillKey = node.skill ?? parsed?.name ?? ''
    const description = skillDescriptionOf(props.catalogIndex, info, skillKey, node.seq)
    const origin = skillOriginLabel(t, info?.source)
    const name = parsed !== null && parsed.name !== '' ? parsed.name : skillKey
    const hero = (
      <SkillHero
        name={name}
        kindLabel={isTool ? t('skill.loadTag') : t('skill.userInvoke')}
        info={info}
        description={description}
        metaRows={skillMetaRowsOf(t, { info, origin, description, resource: parsed?.resource })}
        status={isTool ? labels.callState(err, exit) : null}
      />
    )
    if (parsed === null) {
      return (
        <>
          {hero}
          {rawText !== '' ? <TextSection label={err ? labels.result : t('skill.instructions')} text={rawText} rich={rich} lines={labels.lines} /> : <div className="lc-br-note">{props.hint}</div>}
        </>
      )
    }
    return (
      <>
        {hero}
        {parsed.instructions !== '' ? <TextSection label={t('skill.instructions')} text={parsed.instructions} rich={rich} lines={labels.lines} /> : null}
        <RawTextToggle raw={rawText} />
      </>
    )
  }

  function SkillCatalogBody(props: SkillCatalogBodyProps): ReactElement {
    const { node, loaded } = props
    const entries = node.catalog
    const rawText = skillRawTextOf(props.conv)
    const title = node.catalogUpdate === true ? t('form.catalog') : t('skill.catalogTag')
    return (
      <>
        <div className="lc-ts-card">
          <div className="lc-ts-card-head lc-ts-card-head-wrap">
            <b>{title}</b>
            {node.catalogIncomplete === true ? <span className="lc-sk-chip-warn">{t('skill.catalogIncomplete')}</span> : null}
            {entries !== undefined ? (
              <span className="lc-ts-card-right">
                <span className="lc-ts-card-meta">{t('skill.catalogCount', { n: entries.length })}</span>
              </span>
            ) : null}
          </div>
          {entries !== undefined ? <p className="lc-sk-cat-note">{t('skill.catalogNote')}</p> : null}
          {entries !== undefined && entries.length === 0 ? <div className="lc-br-note lc-sk-empty">{t('skill.catalogEmpty')}</div> : null}
          {entries !== undefined && entries.length > 0 ? (
            <div className="lc-sk-cat-list">
              {entries.map(entry => (
                <div key={entry.name} className="lc-sk-cat-row">
                  <div className="lc-sk-cat-namegrp">
                    <code className="lc-sk-cat-name">{entry.name}</code>
                    {loaded.has(entry.name) ? <span className="lc-sk-cat-on">{t('skill.loaded')}</span> : null}
                  </div>
                  <span className="lc-sk-cat-desc">{entry.description}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
        {rawText !== '' ? (
          entries !== undefined ? (
            <RawTextToggle raw={rawText} />
          ) : (
            <Section label={t('skill.rawText')}>
              <pre className="lc-ts-desc-body lc-br-dim">{rawText}</pre>
            </Section>
          )
        ) : (
          <div className="lc-br-note">{props.hint}</div>
        )}
      </>
    )
  }

  return { SkillBody, SkillCatalogBody }
}
