#!/usr/bin/env bun
import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {type TimelineEvent} from '../src/host/foldState'
import {replaceRangeOf} from '../src/host/logShapes'
import {createContextTimelineDefinition} from '../src/host/timeline'
import {estimateImageTokens} from '../src/shared/imageTokens'

interface BreakdownView {
  systemTokens: number
  toolsTokens: number
  messageTokens: number
}

interface BreakdownDefinition {
  init: () => unknown
  apply: (state: unknown, event: TimelineEvent) => unknown
  wire: {view: (state: unknown) => BreakdownView}
}

const DSH_REPO = process.env.DSH_REPO || join(homedir(), 'dev', 'deepseek-harness')
const TM = join(DSH_REPO, 'packages/llm/token-meter/src')
const {deriveEventMessage, isSurfaceEvent} = (await import(pathToFileURL(join(DSH_REPO, 'packages/core/session/src/index.ts')).href)) as {
  deriveEventMessage: typeof import('@deepseek-ai/dsh-session').deriveEventMessage
  isSurfaceEvent: typeof import('@deepseek-ai/dsh-session').isSurfaceEvent
}
const {contextBreakdownProjectionDefinition} = (await import(pathToFileURL(join(TM, 'breakdown-projection.ts')).href)) as {contextBreakdownProjectionDefinition: BreakdownDefinition}

function imageDeltaOf(blocks: unknown): number {
  let delta = 0
  if (!Array.isArray(blocks)) return 0
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    const {type, attachment, content} = block as {type?: unknown; attachment?: unknown; content?: unknown}
    if (type === 'image') {
      if (attachment === null || typeof attachment !== 'object') continue
      const {width, height} = attachment as {width?: unknown; height?: unknown}
      if (typeof width !== 'number' || typeof height !== 'number') continue
      const corrected = estimateImageTokens(width, height)
      if (corrected !== null) delta += corrected - Math.ceil(JSON.stringify(block).length / 4)
    } else if (type === 'tool-result') {
      delta += imageDeltaOf(content)
    }
  }
  return delta
}

const files = process.argv.slice(2)
if (files.length === 0) {
  console.error('usage: bun scripts/diff-fold.ts <session.jsonl> [...]')
  process.exit(2)
}

let failed = 0
for (const file of files) {
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter(l => l.trim() !== '')
  const events: TimelineEvent[] = []
  for (const line of lines) {
    let ev: unknown
    try {
      ev = JSON.parse(line)
    } catch {
      continue
    }
    if (ev !== null && typeof ev === 'object' && typeof (ev as {seq?: unknown}).seq === 'number') events.push(ev as TimelineEvent)
  }
  if (events.length === 0) {
    console.error(`NO EVENTS ${file}`)
    failed = 1
    continue
  }

  const officialView = contextBreakdownProjectionDefinition.wire.view
  let st = contextBreakdownProjectionDefinition.init()
  for (const ev of events) st = contextBreakdownProjectionDefinition.apply(st, ev)
  const breakdown = officialView(st)

  const def = createContextTimelineDefinition({}, () => false)
  let mine = def.init()
  for (const ev of events) mine = def.apply(mine, ev as never)
  const view = def.wire.view(mine)
  const surfaceTotal = view.current.total - view.current.system - view.current.tools

  let live: {seq: number; delta: number}[] = []
  let shadowedSeqs: number[] | null = null
  for (const ev of events) {
    if (ev.type === 'compaction/summary' || ev.type === 'compaction/prune') {
      const shadowed = ev.data?.shadowedSeqs
      shadowedSeqs = Array.isArray(shadowed) ? shadowed.filter((seq): seq is number => typeof seq === 'number') : null
      continue
    }
    if (!isSurfaceEvent(ev as never)) {
      shadowedSeqs = null
      continue
    }
    const msg = deriveEventMessage(ev as never)
    const delta = msg === null ? 0 : imageDeltaOf(msg.content)
    const range = replaceRangeOf(ev.surfaceOp)
    if (range !== null) {
      if (Array.isArray(shadowedSeqs) && shadowedSeqs.length > 0) {
        const shadowed = new Set(shadowedSeqs)
        live = live.filter(n => !shadowed.has(n.seq))
      } else {
        live = live.filter(n => n.seq < range.start || n.seq > range.end)
      }
    }
    shadowedSeqs = null
    live.push({seq: ev.seq, delta})
  }
  const imageDelta = live.reduce((sum, n) => sum + n.delta, 0)

  const match = view.current.system === breakdown.systemTokens && view.current.tools === breakdown.toolsTokens && surfaceTotal === breakdown.messageTokens + imageDelta
  if (!match) failed = 1
  console.log(
    `${(match ? 'MATCH    ' : 'MISMATCH ') + file} official=${String(breakdown.systemTokens)}/${String(breakdown.toolsTokens)}/${String(
      breakdown.messageTokens,
    )} plugin=${String(view.current.system)}/${String(view.current.tools)}/${String(surfaceTotal)}${imageDelta !== 0 ? ` imageDelta=${String(imageDelta)}` : ''}`,
  )
}
process.exit(failed)
