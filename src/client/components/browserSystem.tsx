import type { ReactElement, ReactNode } from 'react'
import type { HeaderEpochContent, SystemPromptNode } from '../../shared/types'
import type { Translate } from '../i18n'
import type { RichKit } from './richText'
import { TextSection } from './browserToolCard'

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
      return text === '' ? label : label + ' · ' + text
    },
    bodyOf(content, note, sys) {
      const epoch = content.get(sys.seq)
      if (epoch === undefined) return <div className="lc-br-note">{note}</div>
      if (epoch.system === undefined) return <div className="lc-br-note">{t('browser.noSystem')}</div>
      return <TextSection label={catLabel('system')} text={epoch.system} rich={rich} lines={lines} />
    },
  }
}

export function systemRowsElement(props: {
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
