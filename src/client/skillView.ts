import { asRecord } from '../shared/decode'
import { parseCallArgs } from '../shared/fileOps'
import type { SkillCatalogEntry, SkillInfo, SurfaceNode } from '../shared/types'
import type { Translate } from './i18n'
import { formLabelOf } from './labels'
import type { ConversationNodeLike } from './seats'

export interface SkillResourceInfo {
  kind: 'dir' | 'url' | 'text' | 'provider'
  value: string
  host?: string
}

export interface ParsedSkillBlock {
  name: string
  resource?: SkillResourceInfo
  instructions: string
}

export type CatalogDescriptionIndex = ReadonlyMap<string, readonly { seq: number; description: string }[]>

export interface SkillRowMeta {
  tag: string | null
  preview: string
  searchText: string
}

export interface SkillMetaRow {
  label: string
  value: string
  mono: boolean
  copy?: string
  openPath?: string
}

const DIR_PREFIX = 'Base directory for this skill: '
const URL_PREFIX = 'Base URL for this skill: '
const TEXT_PREFIX = 'Resources for this skill: '
const PROVIDER_PREFIX = 'Resources for this skill are managed by provider '
const RES_OPEN = '<skill_resources>'
const RES_CLOSE = '</skill_resources>'
const INS_OPEN = '<skill_instructions>'
const INS_CLOSE = '</skill_instructions>'
const OUTER_CLOSE = '</skill_content>'

function decodeEntities(value: string, attr = false): string {
  let out = value.replaceAll('&lt;', '<').replaceAll('&gt;', '>')
  if (attr) out = out.replaceAll('&quot;', '"')
  return out.replaceAll('&amp;', '&')
}

function stripOuterNewlines(value: string): string {
  let out = value
  if (out.startsWith('\r\n')) out = out.slice(2)
  else if (out.startsWith('\n')) out = out.slice(1)
  if (out.endsWith('\r\n')) out = out.slice(0, -2)
  else if (out.endsWith('\n')) out = out.slice(0, -1)
  return out
}

function resourceOf(raw: string): SkillResourceInfo {
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith(DIR_PREFIX)) {
      const rest = decodeEntities(line.slice(DIR_PREFIX.length))
      const hostMatch = /^(.*) on host ("(?:[^"\\]|\\.)*")$/.exec(rest)
      if (hostMatch === null) return { kind: 'dir', value: rest }
      const path = hostMatch.at(1) ?? ''
      let host = ''
      try {
        const parsed: unknown = JSON.parse(hostMatch.at(2) ?? '')
        if (typeof parsed === 'string') host = parsed
      } catch {}
      return { kind: 'dir', value: path, ...(host !== '' ? { host } : {}) }
    }
    if (line.startsWith(URL_PREFIX)) return { kind: 'url', value: decodeEntities(line.slice(URL_PREFIX.length)) }
    if (line.startsWith(TEXT_PREFIX)) return { kind: 'text', value: decodeEntities(line.slice(TEXT_PREFIX.length)) }
    if (line.startsWith(PROVIDER_PREFIX)) {
      const tail = decodeEntities(line.slice(PROVIDER_PREFIX.length)).trim().replace(/\.$/, '')
      const quoted = tail.length >= 2 && tail.startsWith('"') && tail.endsWith('"') ? tail.slice(1, -1) : tail
      return { kind: 'provider', value: quoted }
    }
  }
  return { kind: 'text', value: raw.trim().replace(/\s*\n\s*/g, ' ') }
}

export function parseSkillBlock(text: string): ParsedSkillBlock | null {
  const source = text.trim()
  const match = /^<skill_content(?:\s+name="([^"]*)")?\s*>/.exec(source)
  if (match === null) return null
  const openTag = match[0]
  const closeAt = source.lastIndexOf(OUTER_CLOSE)
  if (closeAt < openTag.length) return null
  const rawName = match.at(1)
  let inner = source.slice(openTag.length, closeAt).trim()
  let resource: SkillResourceInfo | undefined
  const resStart = inner.indexOf(RES_OPEN)
  const resEnd = inner.indexOf(RES_CLOSE, resStart + RES_OPEN.length)
  if (resStart !== -1 && resEnd >= resStart + RES_OPEN.length) {
    resource = resourceOf(inner.slice(resStart + RES_OPEN.length, resEnd))
    inner = `${inner.slice(0, resStart)} ${inner.slice(resEnd + RES_CLOSE.length)}`.trim()
  }
  const insStart = inner.indexOf(INS_OPEN)
  const insEnd = inner.lastIndexOf(INS_CLOSE)
  const instructions = insStart !== -1 && insEnd >= insStart + INS_OPEN.length ? stripOuterNewlines(inner.slice(insStart + INS_OPEN.length, insEnd)) : inner.trim()
  return { name: decodeEntities(rawName ?? '', true).trim(), ...(resource !== undefined ? { resource } : {}), instructions }
}

function textFromBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ''
  const parts: string[] = []
  for (const item of blocks) {
    const rec = asRecord(item)
    if (rec !== null && (rec.type === 'text' || rec.kind === 'text') && typeof rec.text === 'string') parts.push(rec.text)
  }
  return parts.join('\n')
}

export function skillRawTextOf(conv: ConversationNodeLike | undefined): string {
  if (conv === undefined) return ''
  const content = textFromBlocks(conv.content)
  if (content !== '') return content
  return textFromBlocks(conv.blocks)
}

export function skillCallNameOf(conv: ConversationNodeLike | undefined): string {
  const name = parseCallArgs(conv?.call?.argsRaw)?.name
  return typeof name === 'string' ? name : ''
}

export function isSkillCatalogNode(n: SurfaceNode): boolean {
  return n.cat === 'skill' && (n.catalog !== undefined || (n.skill === undefined && n.form === 'catalog'))
}

export function skillCatalogIndexOf(nodes: readonly SurfaceNode[]): CatalogDescriptionIndex {
  const catalogs: { seq: number; entries: readonly SkillCatalogEntry[] }[] = []
  for (const n of nodes) {
    const entries = n.catalog
    if (!isSkillCatalogNode(n) || entries === undefined) continue
    let at = catalogs.length
    while (at > 0 && catalogs[at - 1].seq > n.seq) at -= 1
    catalogs.splice(at, 0, { seq: n.seq, entries })
  }
  const out = new Map<string, { seq: number; description: string }[]>()
  for (const catalog of catalogs) {
    const seen = new Set<string>()
    for (const entry of catalog.entries) {
      if (seen.has(entry.name)) continue
      seen.add(entry.name)
      const list = out.get(entry.name) ?? []
      if (list.length === 0) out.set(entry.name, list)
      list.push({ seq: catalog.seq, description: entry.description })
    }
  }
  return out
}

export function catalogDescriptionAt(index: CatalogDescriptionIndex | undefined, name: string, seq: number): string {
  const list = index?.get(name)
  if (list === undefined || list.length === 0) return ''
  let found: string | undefined
  for (const item of list) {
    if (item.seq > seq) break
    found = item.description
  }
  return found ?? ''
}

export function skillDescriptionOf(index: CatalogDescriptionIndex | undefined, info: SkillInfo | undefined, name: string, seq: number): string {
  const historical = catalogDescriptionAt(index, name, seq)
  return historical !== '' ? historical : (info?.description ?? '')
}

function normDir(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

function sameDirectory(file: string, dir: string): boolean {
  const normalizedFile = file.replace(/\\/g, '/')
  const at = normalizedFile.lastIndexOf('/')
  const fileDir = at > 0 ? normDir(normalizedFile.slice(0, at)) : ''
  const targetDir = normDir(dir)
  const windows = /^[A-Za-z]:\//.test(targetDir)
  return windows ? fileDir.toLowerCase() === targetDir.toLowerCase() : fileDir === targetDir
}

function pathRowOf(t: Translate, value: string, copy: string, openPath?: string): SkillMetaRow {
  return { label: t('ov.skills.k.path'), value, mono: true, copy, ...(openPath !== undefined ? { openPath } : {}) }
}

export function skillMetaRowsOf(t: Translate, input: { info: SkillInfo | undefined; origin: string; description: string; resource: SkillResourceInfo | undefined }): SkillMetaRow[] {
  const { info, origin, description, resource } = input
  const rows: SkillMetaRow[] = []
  if (description !== '') rows.push({ label: t('tool.desc'), value: description, mono: false })
  const whenToUse = info?.whenToUse
  if (whenToUse !== undefined && whenToUse !== '' && whenToUse !== description) rows.push({ label: t('skill.whenToUse'), value: whenToUse, mono: false })
  let filePath = ''
  let dirPath = ''
  if (resource?.kind === 'dir') {
    const candidate = resource.host === undefined ? info?.path : undefined
    if (candidate !== undefined && candidate !== '' && sameDirectory(candidate, resource.value)) filePath = candidate
    else dirPath = resource.value
  } else {
    const infoPath = info?.path
    if (infoPath !== undefined && infoPath !== '') filePath = infoPath
  }
  if (resource !== undefined) {
    if (resource.kind === 'dir') {
      if (filePath !== '') rows.push(pathRowOf(t, filePath, filePath, filePath))
      else rows.push(pathRowOf(t, resource.host !== undefined ? `${dirPath} · ${resource.host}` : dirPath, dirPath))
    } else if (resource.kind === 'url') {
      rows.push({ label: t('skill.resourceUrl'), value: resource.value, mono: true, copy: resource.value })
    } else if (resource.kind === 'text') {
      rows.push({ label: t('skill.resources'), value: resource.value, mono: false })
    } else {
      rows.push({ label: t('skill.resources'), value: t('skill.providerRes', { provider: resource.value }), mono: false })
    }
  }
  if (resource?.kind !== 'dir' && filePath !== '') rows.push(pathRowOf(t, filePath, filePath, filePath))
  const provider = info?.provider ?? ''
  const sourceText = origin !== '' && provider !== '' ? `${origin} · ${provider}` : origin !== '' ? origin : provider
  if (sourceText !== '') rows.push({ label: t('ov.skills.k.source'), value: sourceText, mono: false })
  return rows
}

export function skillRowMetaOf(t: Translate, n: SurfaceNode): SkillRowMeta {
  const nodeText = typeof n.text === 'string' ? n.text : ''
  if (isSkillCatalogNode(n)) {
    const entries = n.catalog
    const tag = n.catalogUpdate === true ? t('form.catalog') : t('skill.catalogTag')
    const id = typeof n.name === 'string' && n.name !== '' ? n.name : 'skill-catalog'
    const names: string[] = []
    if (entries !== undefined) for (const entry of entries) names.push(entry.name)
    return { tag, preview: entries !== undefined ? t('skill.catalogCount', { n: entries.length }) : id, searchText: names.join(' ') }
  }
  if (n.skill !== undefined) {
    return { tag: n.tool === undefined ? t('skill.userInvoke') : t('skill.loadTag'), preview: n.skill, searchText: '' }
  }
  const tag = formLabelOf(t, n.form)
  return { tag, preview: nodeText !== '' && !nodeText.trimStart().startsWith('<') ? nodeText : tag, searchText: nodeText }
}
