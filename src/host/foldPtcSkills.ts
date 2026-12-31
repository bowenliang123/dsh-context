import {ownGet} from '../shared/decode'
import {estimateTextTokens} from '../shared/estimate'
import type {SurfaceNode, SurfacePtcSkill} from '../shared/types'
import {resultTextsOf} from './foldCommands'
import {TALLY_NAME_CHARS_MAX, type PendingPtcSkill, type TimelineState} from './foldState'

export const PENDING_PTC_SKILL_ROOTS_MAX = 256
export const PENDING_PTC_SKILLS_PER_ROOT_MAX = 32
export const PTC_SKILL_TEXT_CHARS_MAX = 32768
export const PENDING_INST_CHARS_MAX = 131072
export const MIN_INST_MATCH_CHARS = 200

const ANCHOR_CHARS = 64
const ANCHOR_COUNT = 12
const MAX_ANCHOR_HITS = 4
const INS_OPEN = '<skill_instructions>'
const INS_CLOSE = '</skill_instructions>'
const BLOCK_OPEN = '<skill_content'

function instructionsOf(raw: string): string {
  const open = raw.indexOf(INS_OPEN)
  const close = raw.lastIndexOf(INS_CLOSE)
  if (open === -1 || close < open + INS_OPEN.length) return ''
  let inner = raw.slice(open + INS_OPEN.length, close)
  if (inner.startsWith('\r\n')) inner = inner.slice(2)
  else if (inner.startsWith('\n')) inner = inner.slice(1)
  if (inner.endsWith('\r\n')) inner = inner.slice(0, -2)
  else if (inner.endsWith('\n')) inner = inner.slice(0, -1)
  return inner
}

function spanAround(inst: string, outer: string, anchorStart: number, pos: number): {start: number; end: number} {
  let left = 0
  while (left < anchorStart && left < pos && inst[anchorStart - 1 - left] === outer[pos - 1 - left]) left++
  let right = ANCHOR_CHARS
  while (anchorStart + right < inst.length && pos + right < outer.length && inst[anchorStart + right] === outer[pos + right]) right++
  return {start: anchorStart - left, end: anchorStart + right}
}

function matchInstructionsSpan(inst: string, outer: string): {start: number; len: number} | undefined {
  if (inst.length < MIN_INST_MATCH_CHARS) return undefined
  if (outer.includes(inst)) return {start: 0, len: inst.length}
  let bestStart = 0
  let bestLen = 0
  for (let a = 0; a < ANCHOR_COUNT; a++) {
    const anchorStart = Math.round((a * (inst.length - ANCHOR_CHARS)) / (ANCHOR_COUNT - 1))
    const anchor = inst.slice(anchorStart, anchorStart + ANCHOR_CHARS)
    let from = 0
    for (let hit = 0; hit < MAX_ANCHOR_HITS; hit++) {
      const pos = outer.indexOf(anchor, from)
      if (pos === -1) break
      const span = spanAround(inst, outer, anchorStart, pos)
      const len = span.end - span.start
      if (len > bestLen) {
        bestStart = span.start
        bestLen = len
        if (bestLen === inst.length) return {start: bestStart, len: bestLen}
      }
      from = pos + ANCHOR_CHARS
    }
  }
  return bestLen >= MIN_INST_MATCH_CHARS ? {start: bestStart, len: bestLen} : undefined
}

export function notePtcSkillDispatch(st: TimelineState, rootKey: string, subKey: string, seq: number, name: string, content: unknown): void {
  if (rootKey === '' || rootKey === '__proto__' || subKey === '' || subKey === '__proto__' || name === '') return
  const raw = resultTextsOf(content).join('\n')
  if (!raw.startsWith(BLOCK_OPEN)) return
  const instructions = instructionsOf(raw)
  if (instructions === '') return
  const entry: PendingPtcSkill = {
    name: name.length > TALLY_NAME_CHARS_MAX ? name.slice(0, TALLY_NAME_CHARS_MAX) : name,
    sub: subKey,
    seq: Number.isSafeInteger(seq) && seq >= 0 ? seq : 0,
    block: raw.length <= PTC_SKILL_TEXT_CHARS_MAX ? raw : '',
    inst: instructions.slice(0, PENDING_INST_CHARS_MAX),
    instFullLen: instructions.length,
  }
  const cur = st.pendingPtcSkills ?? {}
  const prev = ownGet(cur, rootKey)
  const filtered = (prev ?? []).filter(item => item.sub !== subKey)
  const combined = [...filtered, entry]
  const nextList = combined.length > PENDING_PTC_SKILLS_PER_ROOT_MAX ? combined.slice(combined.length - PENDING_PTC_SKILLS_PER_ROOT_MAX) : combined
  const entries = Object.entries(cur).filter(([key]) => key !== rootKey)
  const kept = prev === undefined && entries.length >= PENDING_PTC_SKILL_ROOTS_MAX ? entries.slice(entries.length - (PENDING_PTC_SKILL_ROOTS_MAX - 1)) : entries
  st.pendingPtcSkills = Object.fromEntries([...kept, [rootKey, nextList]])
}

export function attachPtcSkillsForResult(st: TimelineState, node: SurfaceNode, srcId: unknown, headOnly: boolean, content: unknown): void {
  if (headOnly) return
  const rootId = typeof srcId === 'string' && srcId !== '' && srcId !== '__proto__' ? srcId : undefined
  const pending = ownGet(st.pendingPtcSkills, rootId)
  if (pending === undefined) return
  const outerText = resultTextsOf(content).join('')
  const matched: SurfacePtcSkill[] = []
  for (const entry of pending) {
    if (entry.block !== '' && outerText.includes(entry.block)) {
      matched.push({name: entry.name, seq: entry.seq, tokens: estimateTextTokens(entry.block), text: entry.block})
      continue
    }
    const span = matchInstructionsSpan(entry.inst, outerText)
    if (span === undefined) continue
    const text = entry.inst.slice(span.start, span.start + Math.min(span.len, PTC_SKILL_TEXT_CHARS_MAX))
    const partial = span.start > 0 || span.start + span.len < entry.instFullLen || span.len > PTC_SKILL_TEXT_CHARS_MAX
    matched.push({name: entry.name, seq: entry.seq, tokens: estimateTextTokens(text), text, ...(partial ? {partial: true} : {})})
  }
  if (matched.length > 0) node.ptcSkills = matched
  const rest = Object.entries(st.pendingPtcSkills ?? {}).filter(([key]) => key !== rootId)
  if (rest.length > 0) st.pendingPtcSkills = Object.fromEntries(rest)
  else delete st.pendingPtcSkills
}
