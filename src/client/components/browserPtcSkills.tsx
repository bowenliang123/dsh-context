import type {ReactNode} from 'react'
import type {SurfaceNode} from '../../shared/types'
import type {Translate} from '../i18n'
import type {ConversationNodeLike} from '../seats'

interface PtcSkillRefLike {
  name: string
  seq: number
  tokens: number
  text: string
  partial?: boolean
}

export interface PtcSkillBrowserModel {
  catNodes: SurfaceNode[]
  rowConvs: ReadonlyMap<number, ConversationNodeLike>
  viaTools: ReadonlyMap<number, string>
  partialSeqs: ReadonlySet<number>
  loadedSkillNames: Set<string>
  fullTokens: number | undefined
}

function isPtcSkillRef(value: unknown): value is PtcSkillRefLike {
  if (value === null || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.name === 'string' &&
    rec.name !== '' &&
    typeof rec.text === 'string' &&
    rec.text !== '' &&
    Number.isSafeInteger(rec.seq) &&
    (rec.seq as number) >= 0 &&
    Number.isSafeInteger(rec.tokens) &&
    (rec.tokens as number) >= 0
  )
}

function forEachPtcRef(groups: readonly (readonly SurfaceNode[])[], visit: (outer: SurfaceNode, ref: PtcSkillRefLike) => void): void {
  for (const list of groups) {
    for (const node of list) {
      if (node.cat !== 'tool' || !Array.isArray(node.ptcSkills)) continue
      for (const ref of node.ptcSkills as readonly unknown[]) if (isPtcSkillRef(ref)) visit(node, ref)
    }
  }
}

export function ptcSkillSeqsOf(nodes: readonly SurfaceNode[], archive: readonly SurfaceNode[] = []): Set<number> {
  const out = new Set<number>()
  forEachPtcRef([nodes, archive], (_outer, ref) => {
    out.add(ref.seq)
  })
  return out
}

export function ptcSkillModelOf(
  viewNodes: readonly SurfaceNode[],
  baseSkillNodes: readonly SurfaceNode[],
  outerConvs: ReadonlyMap<number, ConversationNodeLike>,
  enabled: boolean,
): PtcSkillBrowserModel {
  const localNodes: SurfaceNode[] = []
  const convEntries: [number, ConversationNodeLike][] = []
  const viaTools = new Map<number, string>()
  const partialSeqs = new Set<number>()
  const loadedSkillNames = new Set<string>()
  for (const n of viewNodes) if (n.skill !== undefined && n.err !== true) loadedSkillNames.add(n.skill)
  const seen = new Set<number>()
  forEachPtcRef([viewNodes], (outer, ref) => {
    loadedSkillNames.add(ref.name)
    if (seen.has(ref.seq)) return
    seen.add(ref.seq)
    const tool = typeof outer.tool === 'string' && outer.tool !== '' ? outer.tool : 'run_code'
    localNodes.push({seq: ref.seq, cat: 'skill', tokens: ref.tokens, skill: ref.name, tool, ...(outer.time !== undefined ? {time: outer.time} : {})})
    if (!outerConvs.has(ref.seq))
      convEntries.push([ref.seq, {kind: 'tool-result', seq: ref.seq, call: {name: 'skill', argsRaw: JSON.stringify({name: ref.name})}, content: [{type: 'text', text: ref.text}], isError: false}])
    viaTools.set(ref.seq, tool)
    if (ref.partial === true) partialSeqs.add(ref.seq)
  })
  localNodes.sort((a, b) => a.seq - b.seq)
  const active = enabled && localNodes.length > 0
  const catNodes = active ? [...baseSkillNodes, ...localNodes].sort((a, b) => a.seq - b.seq) : [...baseSkillNodes]
  const rowConvs = convEntries.length > 0 ? new Map([...outerConvs, ...convEntries]) : outerConvs
  const fullTokens = active ? catNodes.reduce((sum, n) => sum + n.tokens, 0) : undefined
  return {catNodes, rowConvs, viaTools, partialSeqs, loadedSkillNames, fullTokens}
}

export function ptcSkillTrailingOf(t: Translate, node: SurfaceNode, viaTools: ReadonlyMap<number, string>, partialSeqs: ReadonlySet<number>): ReactNode {
  const viaTool = viaTools.get(node.seq)
  if (viaTool === undefined) return undefined
  const label = partialSeqs.has(node.seq) ? `${viaTool} · ${t('skill.partial')}` : viaTool
  return (
    <span className="lc-br-tag lc-br-tool-plugin" title={t('skill.viaProgram', {tool: viaTool})}>
      {label}
    </span>
  )
}
