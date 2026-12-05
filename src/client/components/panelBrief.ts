import { useEffect, useRef, useState } from 'react'
import type { BriefNodeFacts, BriefRowFacts } from '../../shared/brief'
import type { ViewKit } from '../viewkit'
import type { ConversationNodeLike } from '../seats'
import { callSummaryOf } from '../callSummary'
import { CAT_COLOR } from '../categories'
import { formLabelOf } from '../labels'
import { readPanelBriefs } from '../panelSeries'
import type { TipBriefLine } from './tip'

const RETRIES = 2

const RETRY_MS = 300

interface BriefState {
  sessionId: string
  rows: BriefRowFacts[]
}

export interface PanelBriefState {
  row: BriefRowFacts | null
  loading: boolean
}

export function usePanelBrief(sessionId: string, headSeq: number | null, wantedSeq: number | null): PanelBriefState {
  const [state, setState] = useState<BriefState | null>(null)
  const [loading, setLoading] = useState(false)
  const loadedKey = useRef('')
  const wantedRef = useRef(wantedSeq)
  wantedRef.current = wantedSeq
  const active = wantedSeq !== null
  useEffect(() => {
    if (!active || sessionId === '' || headSeq === null) {
      setLoading(false)
      return undefined
    }
    if (state !== null && state.sessionId === sessionId && wantedRef.current !== null
      && state.rows.some(row => row.seq === wantedRef.current)) {
      setLoading(false)
      return undefined
    }
    const key = sessionId + ':' + String(headSeq)
    if (loadedKey.current === key) {
      setLoading(false)
      return undefined
    }
    const controller = new AbortController()
    setLoading(true)
    const load = async (): Promise<void> => {
      for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
        const rows = await readPanelBriefs(sessionId, controller.signal).catch(() => null)
        if (controller.signal.aborted) return
        if (rows !== null) {
          loadedKey.current = key
          setState({ sessionId, rows })
          setLoading(false)
          return
        }
        if (attempt < RETRIES) await new Promise<void>((resolve) => { setTimeout(resolve, RETRY_MS) })
      }
      loadedKey.current = key
      setState({ sessionId, rows: [] })
      setLoading(false)
    }
    void load()
    return () => { controller.abort() }
  }, [active, sessionId, headSeq, state])
  const row = state !== null && state.sessionId === sessionId && wantedSeq !== null
    ? state.rows.find(entry => entry.seq === wantedSeq) ?? null
    : null
  return { row, loading }
}

function briefInputLine(node: BriefNodeFacts, conv: ConversationNodeLike | undefined, t: ViewKit['t']): TipBriefLine | null {
  const summary = callSummaryOf(conv)
  const tag = node.tag ?? (node.form === undefined ? undefined : formLabelOf(t, node.form))
  const text = node.cat === 'tool' ? (summary ?? node.text ?? '') : (node.text ?? summary ?? '')
  if ((tag === undefined || tag === '') && text === '') return null
  return {
    color: CAT_COLOR[node.cat],
    ...(tag === undefined || tag === '' ? {} : { tag }),
    text,
  }
}

export function briefTipRowsOf(
  row: BriefRowFacts,
  convOf: (seq: number) => ConversationNodeLike | undefined,
  t: ViewKit['t'],
): TipBriefLine[] {
  const lines: TipBriefLine[] = []
  const opener = row.opener
  if (opener !== undefined && opener.text !== undefined && opener.text !== '') {
    lines.push({ color: CAT_COLOR.user, tag: t('brief.turn'), text: opener.text })
  }
  const inputs = row.inputs
    .map(node => briefInputLine(node, convOf(node.seq), t))
    .filter((line): line is TipBriefLine => line !== null)
  if (row.hiddenInputs !== undefined && inputs.length > 0) {
    inputs[inputs.length - 1] = { ...inputs[inputs.length - 1], more: t('brief.more', { n: row.hiddenInputs }) }
  }
  lines.push(...inputs)
  const response = row.response
  const reply = response === undefined ? '' : (response.text ?? response.tag ?? '')
  if (reply !== '') lines.push({ color: CAT_COLOR.assistant, tag: t('brief.reply'), text: reply })
  return lines
}
