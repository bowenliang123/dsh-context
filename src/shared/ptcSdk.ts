import {CHARS_PER_TOKEN} from './estimate'
import type {HeaderEpochContent, SystemPromptNode} from './types'

export interface PtcParamRow {
  name: string
  typeText: string
  optional: boolean
  doc?: string
}

export interface PtcSdkTool {
  name: string
  binding: string
  plugin?: string
  description?: string
  params: PtcParamRow[] | null
  signature: string
  outputType?: string
  tokens: number
}

export interface PtcSdkSectionRef {
  sysSeq: number
  contentIndex: number | undefined
}

export interface PtcSdkActive {
  sdk: PtcSdkSectionRef | undefined
  toolSections: ReadonlyMap<string, PtcSdkSectionRef>
}

interface Tok {
  ch: string
  depth: number
  index: number
}

const BT = String.fromCharCode(96)
const ESC_BT_RE = /\\`/g
const ESC_BT = String.fromCharCode(92, 96)
const ARGS_OPEN = ': (args:'
const PROMISE_OPEN = ') => Promise<'
const TOOL_SECTION_PREFIX = 'tool:'
const SIG_RE = /```ts[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*(?=\r?\n|$)/
const HEAD_RE = /Available `run_code` tool `((?:\\[\s\S]|[^\\`])*)`:/g
const PY_BLOCK_RE = /```(?:python|py)[ \t]*\r?\n([\s\S]*?)```/g
const PY_CLASS_RE = /^\s*class\s+Tools\b/m
const PY_DEF_RE = /^\s*async def ([^\s(]+)\(/
const PY_SUB_RE = /^#\s*tools\[("(?:\\[\s\S]|[^\\"])*")\]/
const BINDING_RE = /^tools(?:\.[A-Za-z_$][A-Za-z0-9_$]*|\["(?:\\[\s\S]|[^\\"])*"\])$/

export function toolGuidanceSectionName(toolName: string): string {
  return `${TOOL_SECTION_PREFIX}${toolName}`
}

export function ptcSdkActiveOf(systems: readonly SystemPromptNode[]): PtcSdkActive {
  const active = new Map<string, PtcSdkSectionRef>()
  const sorted = [...systems].sort((a, b) => (a.position ?? a.seq) - (b.position ?? b.seq) || a.seq - b.seq)
  for (const sys of sorted) {
    if (sys.reset === true) active.clear()
    if (sys.sections === undefined) continue
    for (const sec of sys.sections) {
      if (sec.state === 'retired') active.delete(sec.name)
      else active.set(sec.name, {sysSeq: sys.seq, contentIndex: sec.contentIndex})
    }
  }
  const toolSections = new Map<string, PtcSdkSectionRef>()
  for (const [name, ref] of active) {
    if (name.startsWith(TOOL_SECTION_PREFIX) && name.length > TOOL_SECTION_PREFIX.length) toolSections.set(name, ref)
  }
  return {sdk: active.get('tools:sdk'), toolSections}
}

export function ptcSdkBlockText(content: HeaderEpochContent | undefined, contentIndex: number | undefined): string | undefined {
  if (content === undefined || contentIndex === undefined) return undefined
  const raw = content.systemBlocks?.[contentIndex]?.text
  return raw === undefined ? '' : raw.trim()
}

export function ptcSdkSectionText(contents: ReadonlyMap<number, HeaderEpochContent>, ref: PtcSdkSectionRef | undefined): string | undefined {
  if (ref?.contentIndex === undefined) return undefined
  return ptcSdkBlockText(contents.get(ref.sysSeq), ref.contentIndex)
}

function tokenizeCode(text: string): Tok[] {
  const out: Tok[] = []
  let depth = 0
  let quote = ''
  let esc = false
  let inBlock = false
  let inLine = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const next = text[i + 1]
    if (inLine) {
      if (ch === '\n') inLine = false
      continue
    }
    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false
        i++
      }
      continue
    }
    if (quote !== '') {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '/' && next === '/') {
      inLine = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      inBlock = true
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === BT) {
      quote = ch
      continue
    }
    if (ch === '{') {
      out.push({ch, depth, index: i})
      depth++
      continue
    }
    if (ch === '}') {
      if (depth > 0) depth--
      out.push({ch, depth, index: i})
      continue
    }
    if (ch === '(' || ch === '[') {
      depth++
      continue
    }
    if (ch === ')' || ch === ']') {
      if (depth > 0) depth--
      continue
    }
    if (ch === ';' || ch === ':') out.push({ch, depth, index: i})
  }
  return out
}

function splitTopLevelMembers(text: string): string[] {
  const out: string[] = []
  let start = 0
  for (const t of tokenizeCode(text)) {
    if (t.ch === ';' && t.depth === 0) {
      out.push(text.slice(start, t.index))
      start = t.index + 1
    }
  }
  const tail = text.slice(start)
  if (tail.trim() !== '') out.push(tail)
  return out
}

function outerObjectBounds(text: string): {inner: string; end: number} | null {
  const toks = tokenizeCode(text).filter(t => t.ch === '{' || t.ch === '}')
  if (toks.length === 0) return null
  const open = toks[0]
  if (open.ch !== '{') return null
  const close = toks.find(t => t.ch === '}' && t.depth === open.depth)
  if (close === undefined) return null
  return {inner: text.slice(open.index + 1, close.index), end: close.index + 1}
}

function cleanJsDoc(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*\*\s?/, '').trim())
    .filter(line => line !== '')
    .join(' ')
}

function unquoteKey(raw: string): string {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      return String(JSON.parse(raw))
    } catch {
      return raw.slice(1, -1)
    }
  }
  return raw
}

const COMMENT_RE = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g

function parseMemberChunk(raw: string): PtcParamRow | null {
  const m = /^\s*\/\*\*([\s\S]*?)\*\//.exec(raw)
  const doc = m === null ? undefined : cleanJsDoc(m[1])
  const rest = m === null ? raw : raw.slice(m[0].length)
  const colon = tokenizeCode(rest).find(t => t.ch === ':' && t.depth === 0)
  if (colon === undefined) return null
  const keyRaw = rest.slice(0, colon.index).replace(COMMENT_RE, ' ').trim()
  const optional = keyRaw.endsWith('?')
  const name = unquoteKey((optional ? keyRaw.slice(0, -1) : keyRaw).trim())
  const typeText = rest.slice(colon.index + 1).trim()
  if (name === '' || typeText === '') return null
  return {name, typeText, optional, ...(doc !== undefined && doc !== '' ? {doc} : {})}
}

function parseMembers(inner: string): PtcParamRow[] {
  const out: PtcParamRow[] = []
  for (const chunk of splitTopLevelMembers(inner)) {
    const rec = parseMemberChunk(chunk)
    if (rec !== null) out.push(rec)
  }
  return out
}

function paramsFromType(typeText: string): PtcParamRow[] | null {
  const trimmed = typeText.trim()
  if (!trimmed.startsWith('{')) return null
  const b = outerObjectBounds(trimmed)
  if (b === null || b.end !== trimmed.length) return null
  return parseMembers(b.inner)
}

function defaultBinding(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? `tools.${name}` : `tools[${JSON.stringify(name)}]`
}

function cleanDescription(raw: string): string | undefined {
  const t = raw.trim()
  const unescaped = t.startsWith('\\#') || t.startsWith(ESC_BT) ? t.slice(1) : t
  return unescaped === '' ? undefined : unescaped
}

function toolTokens(signature: string, description: string | undefined): number {
  return Math.ceil((signature.length + (description === undefined ? 0 : description.length)) / CHARS_PER_TOKEN)
}

function parseAvailableFormat(text: string, matches: RegExpExecArray[]): PtcSdkTool[] {
  const out: PtcSdkTool[] = []
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    const next = i + 1 < matches.length ? matches[i + 1] : undefined
    const end = next !== undefined ? next.index : text.length
    const slice = text.slice(m.index + m[0].length, end)
    const name = m[1].replace(ESC_BT_RE, BT).trim()
    if (name === '') continue
    const sm = SIG_RE.exec(slice)
    if (sm === null) continue
    const signature = sm[1].trim()
    const colonIdx = signature.indexOf(ARGS_OPEN)
    if (colonIdx <= 0) continue
    const binding = signature.slice(0, colonIdx).trim()
    if (!BINDING_RE.test(binding)) continue
    const oi = signature.lastIndexOf(PROMISE_OPEN)
    if (oi <= colonIdx || !signature.endsWith('>')) continue
    const argsStart = colonIdx + ARGS_OPEN.length
    const restFromArgs = signature.slice(argsStart)
    const argStart = argsStart + (restFromArgs.length - restFromArgs.trimStart().length)
    const argSlice = signature.slice(argStart)
    let params: PtcParamRow[] | null = null
    if (argSlice.startsWith('{')) {
      const b = outerObjectBounds(argSlice)
      if (b === null || oi < argStart + b.end) continue
      params = signature.slice(argStart + b.end, oi).trim() === '' ? parseMembers(b.inner) : null
    } else if (signature.slice(argStart, oi).trim() === '') continue
    const description = cleanDescription(slice.slice(0, sm.index))
    const outputType = signature.slice(oi + PROMISE_OPEN.length, -1).trim()
    out.push({name, binding, ...(description !== undefined ? {description} : {}), params, signature, ...(outputType !== '' ? {outputType} : {}), tokens: toolTokens(signature, description)})
  }
  return out
}

function interfaceInnerOf(text: string, name: string): string | null {
  const idx = text.indexOf(`interface ${name}`)
  if (idx < 0) return null
  const openIdx = text.indexOf('{', idx + name.length)
  if (openIdx < 0) return null
  const b = outerObjectBounds(text.slice(openIdx))
  return b === null ? null : b.inner
}

function parseToolArgsMapFormat(text: string): PtcSdkTool[] {
  const argsInner = interfaceInnerOf(text, 'ToolArgsMap')
  if (argsInner === null) return []
  const outInner = interfaceInnerOf(text, 'ToolOutputMap')
  const outMap = new Map<string, string>(outInner === null ? [] : parseMembers(outInner).map(m => [m.name, m.typeText]))
  const tools: PtcSdkTool[] = []
  for (const m of parseMembers(argsInner)) {
    const binding = defaultBinding(m.name)
    const outputType = outMap.get(m.name)
    const signature = `${binding}: (args: ${m.typeText}) => Promise<${outputType ?? 'unknown'}>`
    tools.push({
      name: m.name,
      binding,
      ...(m.doc !== undefined ? {description: m.doc} : {}),
      params: paramsFromType(m.typeText),
      signature,
      ...(outputType !== undefined ? {outputType} : {}),
      tokens: toolTokens(signature, m.doc),
    })
  }
  return tools
}

function cleanPythonDoc(line: string): string | undefined {
  const q = line.slice(0, 3)
  const body = line.slice(3)
  const clean = body.length >= 3 && body.endsWith(q) ? body.slice(0, -3).trim() : body.trim()
  return clean === '' ? undefined : clean
}

function pythonDocBelow(lines: readonly string[], index: number): string | undefined {
  for (let j = index + 1; j < lines.length; j++) {
    const nextLine = lines[j].trim()
    if (nextLine === '') continue
    if (nextLine.startsWith('"""') || nextLine.startsWith("'''")) return cleanPythonDoc(nextLine)
    return undefined
  }
  return undefined
}

function parsePythonFallback(text: string): PtcSdkTool[] {
  let pyBody: string | undefined
  for (const m of text.matchAll(PY_BLOCK_RE)) {
    if (PY_CLASS_RE.test(m[1])) {
      pyBody = m[1]
      break
    }
  }
  if (pyBody === undefined) return []
  const lines = pyBody.split(/\r?\n/)
  const seen = new Set<string>()
  const out: PtcSdkTool[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const def = PY_DEF_RE.exec(line)
    if (def !== null) {
      const name = def[1]
      if (seen.has(name)) continue
      seen.add(name)
      const signature = line.trim()
      const description = pythonDocBelow(lines, i)
      out.push({name, binding: `tools.${name}`, ...(description !== undefined ? {description} : {}), params: null, signature, tokens: toolTokens(signature, description)})
      continue
    }
    const sub = PY_SUB_RE.exec(line.trim())
    if (sub === null) continue
    const name = unquoteKey(sub[1])
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    const signature = line.trim().slice(1).trim()
    out.push({name, binding: `tools[${JSON.stringify(name)}]`, params: null, signature, tokens: toolTokens(signature, undefined)})
  }
  return out
}

export function parsePtcSdk(text: string): PtcSdkTool[] {
  const matches = [...text.matchAll(HEAD_RE)]
  if (matches.length > 0) return parseAvailableFormat(text, matches)
  if (text.includes('interface ToolArgsMap')) return parseToolArgsMapFormat(text)
  return parsePythonFallback(text)
}

export interface PtcSdkToolsModel {
  shown: PtcSdkTool[]
  shownTokens: number
}

export function ptcSdkToolsModelOf(tools: readonly PtcSdkTool[], query: string, sort: 'size' | 'count' | 'name', hitsOf: (name: string) => number): PtcSdkToolsModel {
  const q = query.trim().toLowerCase()
  const rows = tools
    .map(tool => ({tool, hits: sort === 'count' ? hitsOf(tool.name) : 0}))
    .filter(row => {
      if (q === '') return true
      const tool = row.tool
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.binding.toLowerCase().includes(q) ||
        (tool.plugin ?? '').toLowerCase().includes(q) ||
        (tool.description ?? '').toLowerCase().includes(q) ||
        tool.signature.toLowerCase().includes(q)
      )
    })
  rows.sort((a, b) => {
    if (sort === 'count') return b.hits - a.hits || a.tool.name.localeCompare(b.tool.name)
    if (sort === 'size') return b.tool.tokens - a.tool.tokens || a.tool.name.localeCompare(b.tool.name)
    return a.tool.name.localeCompare(b.tool.name)
  })
  const shown = rows.map(r => r.tool)
  return {shown, shownTokens: shown.reduce((sum, t) => sum + t.tokens, 0)}
}
