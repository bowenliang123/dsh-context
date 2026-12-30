import {asPlainObject} from './decode'
import type {FileOpRecord} from './types'

export function parseCallArgs(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw === '') return null
  try {
    return asPlainObject(JSON.parse(raw))
  } catch {
    return null
  }
}

const KIND_BY_TOOL: Record<string, FileOpRecord['kind']> = {read: 'read', read_image: 'read', write: 'write', edit: 'write', apply_patch: 'write', grep: 'search', glob: 'search'}

export function kindOfTool(tool: string | undefined): FileOpRecord['kind'] | null {
  if (tool === undefined) return null
  return KIND_BY_TOOL[tool] ?? null
}

export function kindOfCall(tool: string, args: Record<string, unknown> | null): FileOpRecord['kind'] | null {
  if (tool === 'str_replace_editor') return args?.command === 'view' ? 'read' : 'write'
  return kindOfTool(tool)
}

export function opBearingTool(tool: string): boolean {
  return tool === 'str_replace_editor' || kindOfTool(tool) !== null
}

export function rawArgsNeeded(tool: string): boolean {
  return opBearingTool(tool) || tool === 'run_code'
}

export function pathOfArgs(tool: string, args: Record<string, unknown> | null): string | null {
  if (args === null) return null
  if (tool === 'grep' || tool === 'glob') {
    const p = args.path
    if (typeof p === 'string' && p !== '') return p
    const pattern = args.pattern
    return typeof pattern === 'string' && pattern !== '' ? pattern : null
  }
  for (const k of ['file_path', 'filePath', 'path']) {
    const v = args[k]
    if (typeof v === 'string' && v !== '') return v
  }
  return null
}

export function linesOf(s: string): number {
  if (s === '') return 0
  let n = 0
  for (let i = 0; i < s.length; i++) if (s[i] === '\n') n++
  return s.endsWith('\n') ? n : n + 1
}

function pairOf(added: unknown, removed: unknown): {added: number; removed: number} {
  return {added: typeof added === 'string' ? linesOf(added) : 0, removed: typeof removed === 'string' ? linesOf(removed) : 0}
}

function deltaOf(tool: string, args: Record<string, unknown>): {added: number; removed: number} {
  if (tool === 'edit') return pairOf(args.new_string, args.old_string)
  if (tool === 'write') return pairOf(args.content, undefined)
  if (tool === 'str_replace_editor') {
    if (args.command === 'str_replace') return pairOf(args.new_str, args.old_str)
    if (args.command === 'insert') return pairOf(args.new_str, undefined)
    if (args.command === 'create') return pairOf(args.file_text, undefined)
  }
  return {added: 0, removed: 0}
}

function readWindowOf(meta: unknown): {start: number; count: number} | null {
  if (meta === null || typeof meta !== 'object') return null
  const m = meta as {path?: unknown; offset?: unknown; lines?: unknown}
  if (typeof m.path !== 'string' || m.path === '') return null
  if (typeof m.offset !== 'number' || !Number.isSafeInteger(m.offset) || m.offset < 1) return null
  if (!Array.isArray(m.lines) || m.lines.length === 0) return null
  return {start: m.offset, count: m.lines.length}
}

function readEstimateOf(args: Record<string, unknown>): {count: number; est: true} | undefined {
  const limit = args.limit
  return typeof limit === 'number' && Number.isFinite(limit) && limit > 0 && limit <= Number.MAX_SAFE_INTEGER ? {count: Math.floor(limit), est: true} : undefined
}

function readOf(meta: unknown, args: Record<string, unknown>): {start: number; count: number} | {count: number; est: true} | undefined {
  const win = readWindowOf(meta)
  if (win !== null) return {start: win.start, count: win.count}
  return readEstimateOf(args)
}

function searchDetailOf(args: Record<string, unknown> | null): string | undefined {
  const pattern = args?.pattern
  if (typeof pattern !== 'string' || pattern === '') return undefined
  const include = args?.include
  return typeof include === 'string' && include !== '' ? `${pattern} (${include})` : pattern
}

function searchFilesOf(meta: unknown): {path: string; hits: number}[] | null {
  if (meta === null || typeof meta !== 'object') return null
  const m = meta as {shape?: unknown; truncated?: unknown; files?: unknown; paths?: unknown}
  if (m.truncated !== false) return null
  const files: {path: string; hits: number}[] = []
  if (m.shape === 'matches' && Array.isArray(m.files)) {
    for (const f of m.files) {
      if (f === null || typeof f !== 'object') continue
      const group = f as {path?: unknown; matches?: unknown}
      if (typeof group.path === 'string' && group.path !== '' && Array.isArray(group.matches)) files.push({path: group.path, hits: group.matches.length})
    }
  } else if (m.shape === 'paths' && Array.isArray(m.paths)) {
    for (const p of m.paths) if (typeof p === 'string' && p !== '') files.push({path: p, hits: 0})
  }
  return files.length > 0 ? files : null
}

export const IMAGE_FILE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i

export function isImageFileOp(tool: string, path: string): boolean {
  return tool === 'read_image' || IMAGE_FILE_EXT.test(path)
}

interface PatchSegment {
  path: string
  added: number
  removed: number
  uncertain?: boolean
}

const PATCH_BEGIN = '*** Begin Patch'
const PATCH_END = '*** End Patch'
const PATCH_EOF = '*** End of File'
const PATCH_MOVE = '*** Move to: '
const PATCH_ADD = '*** Add File: '
const PATCH_DELETE = '*** Delete File: '
const PATCH_UPDATE = '*** Update File: '
const PATCH_HEREDOCS = new Set(['<<EOF', "<<'EOF'", '<<"EOF"'])
const PATCH_SPACE = /\p{White_Space}/u
const PATCH_REFUSAL_CODES = new Set(['PATCH_SYNTAX', 'PATCH_SYMLINK_SOURCE'])

function trimPatchEnd(value: string): string {
  let end = value.length
  while (end > 0 && PATCH_SPACE.test(value.charAt(end - 1))) end--
  return value.slice(0, end)
}

function trimPatch(value: string): string {
  let start = 0
  while (start < value.length && PATCH_SPACE.test(value.charAt(start))) start++
  return trimPatchEnd(value.slice(start))
}

function patchLinesOf(input: string): string[] | null {
  let lines = trimPatch(input).split(/\r?\n/u)
  if (PATCH_HEREDOCS.has(lines[0]) && lines[lines.length - 1].endsWith('EOF') && lines.length >= 4) lines = lines.slice(1, -1)
  if (lines.length < 2 || trimPatch(lines[0]) !== PATCH_BEGIN || trimPatch(lines[lines.length - 1]) !== PATCH_END) return null
  return lines.map((line, index) => (index < lines.length - 1 ? line.replace(/\r$/u, '') : line))
}

function patchHeaderOf(header: string): {mode: 'add' | 'delete' | 'update'; prefix: string} | null {
  if (header.startsWith(PATCH_ADD)) return {mode: 'add', prefix: PATCH_ADD}
  if (header.startsWith(PATCH_DELETE)) return {mode: 'delete', prefix: PATCH_DELETE}
  if (header.startsWith(PATCH_UPDATE)) return {mode: 'update', prefix: PATCH_UPDATE}
  return null
}

function patchSegmentsOf(input: string): PatchSegment[] {
  const lines = patchLinesOf(input)
  if (lines === null) return []
  const segments: PatchSegment[] = []
  let mode: 'none' | 'add' | 'update' | 'delete' = 'none'
  let current: PatchSegment | null = null
  let moveSeen = false
  let hunks = 0
  let hunkHasLine = false
  let hunkEof = false
  let ended = false

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i]
    const isLast = i === lines.length - 1
    const header = mode === 'update' && !isLast ? trimPatchEnd(raw) : trimPatch(raw)
    if (ended && !isLast) {
      if (trimPatch(raw) !== '') return []
      continue
    }
    if (header === PATCH_END) {
      if (mode === 'update' && (hunks === 0 || !hunkHasLine)) return []
      ended = true
      continue
    }
    const headerSpec = patchHeaderOf(header)
    if (headerSpec !== null) {
      if (mode === 'update' && (hunks === 0 || !hunkHasLine)) return []
      current = {path: header.slice(headerSpec.prefix.length), added: 0, removed: 0}
      segments.push(current)
      mode = headerSpec.mode
      if (headerSpec.mode === 'update') {
        moveSeen = false
        hunks = 0
        hunkHasLine = false
        hunkEof = false
      }
      continue
    }
    if (mode === 'add') {
      if (current === null || !raw.startsWith('+')) return []
      current.added++
      continue
    }
    if (mode !== 'update' || current === null) return []
    const text = trimPatchEnd(raw)
    const marker = text === '@@' || text.startsWith('@@ ')
    if (hunkEof) {
      if (text === '') continue
      if (!marker) return []
    }
    if (hunks === 0 && !moveSeen && text.startsWith(PATCH_MOVE)) {
      current.path = text.slice(PATCH_MOVE.length)
      moveSeen = true
      continue
    }
    if (marker) {
      if (hunks > 0 && !hunkHasLine) return []
      hunks++
      hunkHasLine = false
      hunkEof = false
      continue
    }
    if (text === PATCH_EOF) {
      if (hunks > 0) {
        if (!hunkHasLine) return []
        hunkEof = true
      }
      continue
    }
    const prefix = raw[0]
    if (raw !== '' && prefix !== ' ' && prefix !== '+' && prefix !== '-') return []
    if (hunks === 0) hunks = 1
    hunkHasLine = true
    if (prefix === '+') current.added++
    if (prefix === '-') current.removed++
  }
  return segments
}

function normPatchPath(value: string): string {
  const raw = value.replace(/\\/g, '/')
  const absolute = raw.startsWith('/')
  const out: string[] = []
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
    else if (part !== '..' || !absolute) out.push(part)
  }
  return (absolute ? '/' : '') + out.join('/')
}

function stoppedPatchPaths(text: string): {completed: string[]; partial: string[]} {
  const completed: string[] = []
  const partial: string[] = []
  for (const line of text.split('\n')) {
    if (line.startsWith('A ') || line.startsWith('M ') || line.startsWith('D ')) completed.push(line.slice(2))
    else {
      const match = /^ {2}destination (.+) was written; source .+ remains$/u.exec(line)
      if (match !== null) partial.push(match[1])
    }
  }
  return {completed, partial}
}

function poolMatches(pool: readonly string[], target: string, suffixOk: boolean): number[] {
  const out: number[] = []
  for (let j = 0; j < pool.length; j++) {
    const candidate = pool[j]
    if (candidate === target || (suffixOk && candidate.endsWith(`/${target}`))) out.push(j)
  }
  return out
}

function completedPatchSegments(segments: readonly PatchSegment[], text: string): PatchSegment[] | null {
  const header = /^Patch stopped after (\d+) of (\d+) operations\./u.exec(text)
  if (header === null || text.includes('\n\n[...]\n\n')) return null
  const completed = Number(header[1])
  const total = Number(header[2])
  if (!Number.isSafeInteger(completed) || !Number.isSafeInteger(total) || total !== segments.length) return null
  const paths = stoppedPatchPaths(text)
  if (paths.completed.length !== completed) return null
  const pool = paths.completed.concat(paths.partial).map(normPatchPath)
  const targets: string[] = []
  const suffixOk: boolean[] = []
  for (const segment of segments) {
    const target = normPatchPath(segment.path)
    targets.push(target)
    suffixOk.push(!/^(?:\/|[A-Za-z]:\/)/.test(target))
  }
  const cands: number[][] = []
  const poolCounts = new Array<number>(pool.length).fill(0)
  for (let i = 0; i < segments.length; i++) {
    const list = poolMatches(pool, targets[i], suffixOk[i])
    cands.push(list)
    for (const j of list) poolCounts[j]++
  }
  const out: PatchSegment[] = []
  for (let i = 0; i < segments.length; i++) {
    const list = cands[i]
    if (list.length === 1 && poolCounts[list[0]] === 1) {
      out.push(segments[i])
      continue
    }
    if (list.length > 0) out.push({...segments[i], uncertain: true})
  }
  return out
}

function patchRefusedBeforeWrite(err: boolean, code: unknown, resultText: string | undefined): boolean {
  if (!err) return false
  if (typeof code === 'string' && PATCH_REFUSAL_CODES.has(code)) return true
  return resultText?.startsWith('Error: Patch rejected before any change (') === true
}

export function opsOfCall(input: {
  seq: number
  tool: string
  argsRaw?: unknown
  meta?: unknown
  error?: unknown
  err?: boolean
  time?: number
  gone?: number
  parent?: number
  program?: string
  resultText?: string
}): FileOpRecord[] {
  const args = opBearingTool(input.tool) ? parseCallArgs(input.argsRaw) : null
  const kind = kindOfCall(input.tool, args)
  if (kind === null) return []
  const stamp: FileOpRecord = {
    seq: input.seq,
    kind,
    tool: input.tool,
    err: input.err === true,
    added: 0,
    removed: 0,
    path: '',
    ...(input.time !== undefined ? {time: input.time} : {}),
    ...(input.gone !== undefined ? {gone: input.gone} : {}),
    ...(input.parent !== undefined ? {parent: input.parent} : {}),
    ...(input.program !== undefined ? {program: input.program} : {}),
  }
  if (input.tool === 'apply_patch') {
    if (args === null || typeof args.input !== 'string') return []
    let segments = patchSegmentsOf(args.input)
    const meta = input.meta as {stopped?: unknown} | null | undefined
    if (meta !== null && typeof meta === 'object' && meta.stopped === true) {
      const matched = typeof input.resultText === 'string' ? completedPatchSegments(segments, input.resultText) : null
      if (matched === null) segments = segments.map(segment => ({...segment, uncertain: true}))
      else segments = matched
    } else if (patchRefusedBeforeWrite(input.err === true, asPlainObject(input.error)?.code, input.resultText)) {
      segments = segments.map(segment => ({...segment, uncertain: true}))
    }
    return segments.map(segment => ({
      ...stamp,
      path: segment.path,
      added: segment.uncertain === true ? 0 : segment.added,
      removed: segment.uncertain === true ? 0 : segment.removed,
      err: input.err === true || segment.uncertain === true,
    }))
  }
  if (kind === 'search') {
    const files = searchFilesOf(input.meta)
    if (files !== null) {
      const detail = searchDetailOf(args)
      const target = args !== null ? pathOfArgs(input.tool, args) : null
      const narrowed = args !== null && typeof args.path === 'string' && args.path !== ''
      const targetOps: FileOpRecord[] =
        target !== null && !files.some(f => f.path === target) ? [{...stamp, path: target, ...(narrowed && detail !== undefined ? {detail} : {}), ...(narrowed ? {} : {pattern: true as const})}] : []
      return [...targetOps, ...files.map(f => ({...stamp, path: f.path, ...(detail !== undefined ? {detail} : {}), ...(f.hits > 0 ? {hits: f.hits} : {})}))]
    }
  }
  if (args === null) return []
  const path = pathOfArgs(input.tool, args)
  if (path === null) return []
  const {added, removed} = deltaOf(input.tool, args)
  const narrowed = typeof args.path === 'string' && args.path !== ''
  const detail = kind === 'search' && narrowed ? searchDetailOf(args) : undefined
  const read = kind === 'read' ? readOf(input.meta, args) : undefined
  return [{...stamp, path, added, removed, ...(detail !== undefined ? {detail} : {}), ...(read !== undefined ? {read} : {}), ...(kind === 'search' && !narrowed ? {pattern: true as const} : {})}]
}
