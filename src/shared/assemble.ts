import type { ContextHeaders, HeaderRecord, SurfaceNode, SystemPromptNode } from './types'

export interface Assembled {
  live: boolean
  header: HeaderRecord | null
  system: SystemPromptNode | null
  systems: SystemPromptNode[]
  nodes: SurfaceNode[]
  missingLive: number
  approximate: boolean
}

export interface AssembleSource {
  nodes: SurfaceNode[]
  archive: SurfaceNode[]
  systems?: SystemPromptNode[]
  systemArchive?: SystemPromptNode[]
  droppedNodes?: number
  surfaceFloor?: number
  archiveFloor?: number
}

export function headerAt(headers: ContextHeaders | null, seq: number | null): HeaderRecord | null {
  if (headers === null || headers.headers.length === 0) return null
  if (seq === null) return headers.headers[headers.headers.length - 1]
  for (let i = headers.headers.length - 1; i >= 0; i--) {
    if (headers.headers[i].seq < seq) return headers.headers[i]
  }
  return null
}

export function systemsAt(
  data: Pick<AssembleSource, 'systems' | 'systemArchive'>,
  seq: number | null,
): SystemPromptNode[] | null {
  const current = data.systems ?? []
  const archived = data.systemArchive ?? []
  if (current.length === 0 && archived.length === 0) return null
  const nodes = seq === null ? current.slice() : [...current, ...archived]
    .filter(node => node.seq < seq && (node.gone === undefined || node.gone > seq))
  return nodes.sort((a, b) => (a.position ?? a.seq) - (b.position ?? b.seq) || a.seq - b.seq)
}

export function systemOf(systems: readonly SystemPromptNode[]): SystemPromptNode | null {
  let anchor: SystemPromptNode | null = null
  let tokens = 0
  for (const node of systems) {
    tokens += node.tokens
    if (node.tokens > 0) anchor = node
  }
  return anchor === null ? null : { seq: anchor.seq, time: anchor.time, tokens }
}

export function pricedSystemsOf(systems: readonly SystemPromptNode[]): SystemPromptNode[] {
  return systems.filter(node => node.tokens > 0)
}

export function listedSystemsOf(systems: readonly SystemPromptNode[]): SystemPromptNode[] {
  return systems.filter(node => node.tokens > 0
    || node.reset === true || node.complete === true || node.rebuilt === true
    || (node.sections !== undefined && node.sections.length > 0))
}

function headerSystemOf(header: HeaderRecord | null): SystemPromptNode | null {
  return header?.systemTokens !== undefined
    ? { seq: header.seq, time: header.time, tokens: header.systemTokens }
    : null
}

export function systemAt(
  data: Pick<AssembleSource, 'systems'>,
  header: HeaderRecord | null,
  seq: number | null,
): SystemPromptNode | null {
  const systems = systemsAt(data, seq)
  if (systems !== null) return systemOf(systems)
  return headerSystemOf(header)
}

export function assemble(data: AssembleSource, headers: ContextHeaders | null, seq: number | null): Assembled {
  const live = seq === null
  let nodes: SurfaceNode[]
  if (live) {
    nodes = data.nodes.slice()
  } else {
    const picked: SurfaceNode[] = []
    for (const n of data.nodes) {
      if (n.seq < seq) picked.push(n)
    }
    for (const n of data.archive) {
      if (n.seq < seq && n.gone !== undefined && n.gone > seq) picked.push(n)
    }
    nodes = picked
  }
  nodes.sort((a, b) => a.seq - b.seq)

  const droppedNodes = data.droppedNodes ?? 0
  let missingLive = 0
  if (droppedNodes > 0 && (live || (data.surfaceFloor !== undefined && seq > data.surfaceFloor))) {
    missingLive = droppedNodes
  }
  const approximate = !live
    && data.archiveFloor !== undefined
    && seq < data.archiveFloor

  const header = headerAt(headers, seq)
  const listed = systemsAt(data, seq)
  const system = listed !== null ? systemOf(listed) : headerSystemOf(header)
  const systems = listed ?? (system !== null ? [system] : [])
  return { live, header, system, systems, nodes, missingLive, approximate }
}
