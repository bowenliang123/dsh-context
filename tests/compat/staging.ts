import {execFile, spawn, spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import type {Baseline} from '../baselines'

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const DSH_REPO = process.env.DSH_REPO || join(homedir(), 'dev', 'deepseek-harness')
export const STAGE = join(REPO, '.tmp', 'compat')

export function checkoutMissing(): boolean {
  return !existsSync(join(DSH_REPO, '.git'))
}

export function artifactsMissing(): boolean {
  return !existsSync(join(REPO, 'lib', 'index.js')) || !existsSync(join(REPO, 'lib', 'client.js'))
}

export function skipReasons(): string[] {
  const reasons: string[] = []
  if (checkoutMissing()) reasons.push(`no dsh checkout at ${DSH_REPO} (set DSH_REPO to a deepseek-harness clone with the baseline tags)`)
  if (artifactsMissing()) reasons.push('lib/ is not built — the matrix exercises the BUILT plugin, run `pnpm run build` first')
  return reasons
}

const execFileP = promisify(execFile)

const GIT_MAX_BUFFER = 16 * 1024 * 1024

interface BlobBatchItem {
  key: string
  spec: string
  resolve: (value: string | null) => void
  reject: (error: Error) => void
}

const blobCache = new Map<string, Promise<string | null>>()
let blobBatch: BlobBatchItem[] = []
let blobFlushScheduled = false

function flushBlobs(): void {
  blobFlushScheduled = false
  const batch = blobBatch
  blobBatch = []
  if (batch.length === 0) return
  const child = spawn('git', ['-C', DSH_REPO, 'cat-file', '--batch'], {stdio: ['pipe', 'pipe', 'pipe']})
  const chunks: Buffer[] = []
  const errChunks: Buffer[] = []
  let settled = false
  const fail = (message: string): void => {
    if (settled) return
    settled = true
    for (const item of batch) {
      blobCache.delete(item.key)
      item.reject(new Error(message))
    }
  }
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
  child.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk))
  child.stdin.on('error', () => {})
  child.on('error', error => {
    fail(`git cat-file --batch failed: ${error.message}`)
  })
  child.on('close', code => {
    if (settled) return
    if (code !== 0) {
      fail(`git cat-file --batch exited ${code}: ${Buffer.concat(errChunks).toString('utf8').trim().slice(0, 300)}`)
      return
    }
    try {
      const buf = Buffer.concat(chunks)
      let offset = 0
      const values: (string | null)[] = []
      for (let i = 0; i < batch.length; i++) {
        const eol = buf.indexOf(10, offset)
        if (eol === -1) throw new Error('truncated header')
        const header = buf.toString('utf8', offset, eol)
        offset = eol + 1
        if (header.endsWith(' missing')) {
          values.push(null)
          continue
        }
        const size = Number(header.split(' ')[2])
        if (!Number.isInteger(size) || offset + size > buf.length) throw new Error(`bad object header: ${header}`)
        values.push(buf.toString('utf8', offset, offset + size))
        offset += size + 1
      }
      settled = true
      for (let i = 0; i < batch.length; i++) batch[i].resolve(values[i])
    } catch (error) {
      fail(`git cat-file --batch parse failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })
  child.stdin.end(batch.map(item => `${item.spec}\n`).join(''))
}

function blobAt(tag: string, path: string): Promise<string | null> {
  const key = `${tag}\u0000${path}`
  const cached = blobCache.get(key)
  if (cached !== undefined) return cached
  const promise = new Promise<string | null>((resolve, reject) => {
    blobBatch.push({key, spec: `${tag}:${path}`, resolve, reject})
  })
  blobCache.set(key, promise)
  if (!blobFlushScheduled) {
    blobFlushScheduled = true
    setTimeout(flushBlobs, 0)
  }
  return promise
}

export async function dshShow(tag: string, path: string): Promise<string> {
  const text = await blobAt(tag, path)
  if (text === null) throw new Error(`git show ${tag}:${path} failed`)
  return text
}

const treeFilesCache = new Map<string, Promise<string[]>>()

function filesAtTag(tag: string): Promise<string[]> {
  let cached = treeFilesCache.get(tag)
  if (cached === undefined) {
    cached = execFileP('git', ['-C', DSH_REPO, 'ls-tree', '-r', '-z', '--name-only', tag], {maxBuffer: GIT_MAX_BUFFER}).then(
      run => run.stdout.split('\0').filter(Boolean),
      (error: unknown) => {
        treeFilesCache.delete(tag)
        throw error
      },
    )
    treeFilesCache.set(tag, cached)
  }
  return cached
}

function pathspecRegExp(pathspec: string): RegExp {
  let source = ''
  let i = 0
  while (i < pathspec.length) {
    const ch = pathspec[i]
    if (pathspec[i] === '*') {
      if (pathspec[i + 1] === '*') {
        i += 2
        if (pathspec[i] === '/') {
          source += '(?:.*/)?'
          i++
        } else {
          source += '.*'
        }
      } else {
        source += '.*'
        i++
      }
      continue
    }
    if (ch === '?') {
      source += '.'
    } else if (ch === '[') {
      const end = pathspec.indexOf(']', i + 1)
      if (end !== -1) {
        let cls = pathspec.slice(i + 1, end)
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`
        source += `[${cls}]`
        i = end + 1
        continue
      }
      source += '\\['
    } else {
      source += /[.+^${}()|\\]/.test(ch) ? `\\${ch}` : ch
    }
    i++
  }
  return new RegExp(`^${source}(?:$|/)`)
}

function breRegExp(pattern: string): RegExp {
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\') {
      const next = pattern[i + 1]
      if (next === undefined) source += '\\\\'
      else if ('(){}+?|'.includes(next)) source += next
      else source += `\\${next}`
      i++
      continue
    }
    if (ch === '*' && (i === 0 || pattern[i - 1] === '^')) source += '\\*'
    else if (ch === '$' && i < pattern.length - 1) source += '\\$'
    else if (ch === '^' && i !== 0) source += '\\^'
    else source += '(){}+?|'.includes(ch) ? `\\${ch}` : ch
  }
  return new RegExp(source)
}

const hasStringCache = new Map<string, Promise<boolean>>()

export function dshHasString(tag: string, pattern: string, pathspec: string): Promise<boolean> {
  const key = `${tag}\u0000${pattern}\u0000${pathspec}`
  let cached = hasStringCache.get(key)
  if (cached === undefined) {
    cached = (async () => {
      const re = breRegExp(pattern)
      const pathRe = pathspecRegExp(pathspec)
      const files = (await filesAtTag(tag)).filter(file => pathRe.test(file))
      if (files.length === 0) return false
      const texts = await Promise.all(files.map(file => blobAt(tag, file)))
      return texts.some(text => text?.split('\n').some(line => re.test(line)) === true)
    })()
    cached.catch(() => {
      if (hasStringCache.get(key) === cached) hasStringCache.delete(key)
    })
    hasStringCache.set(key, cached)
  }
  return cached
}

export async function stageFile(baseline: Baseline, tagPath: string, localName: string): Promise<string> {
  return stageSource(baseline, localName, await dshShow(baseline.tag, tagPath))
}

function stageSource(baseline: Baseline, localName: string, source: string): string {
  const dir = join(STAGE, baseline.id, dirname(localName))
  mkdirSync(dir, {recursive: true})
  const file = join(STAGE, baseline.id, localName)
  writeFileSync(file, source)
  return file
}

async function constEnumMembers(tag: string, tagPath: string, name: string): Promise<Map<string, number> | undefined> {
  const match = new RegExp(`export const enum ${name}\\s*\\{([^}]*)\\}`).exec(await dshShow(tag, tagPath))
  if (match === null) return undefined
  const members = new Map<string, number>()
  let value = 0
  for (const entry of match[1].split(',')) {
    const [key, assigned] = entry.split('=').map(part => part.trim())
    if (key === '') continue
    if (assigned !== undefined) {
      const parsed = Number(assigned)
      if (!Number.isFinite(parsed)) throw new Error(`dsh-context compat: ${name}.${key} has a non-numeric initializer`)
      value = parsed
    }
    members.set(key, value)
    value += 1
  }
  return members
}

function inlineConstEnum(source: string, name: string, members: ReadonlyMap<string, number>): string {
  const inlined = source.replace(new RegExp(`\\b${name}\\.([A-Za-z_$][\\w$]*)`, 'g'), (whole, member: string) => {
    const value = members.get(member)
    return value === undefined ? whole : String(value)
  })
  return inlined.replace(/(import\s*\{)([^}]*)(\}\s*from\s*'@deepseek-ai\/cordis')/g, (_whole, open: string, names: string, close: string) => {
    const kept = names
      .split(',')
      .map(part => part.trim())
      .filter(part => part !== name)
    return `${open} ${kept.join(', ')} ${close}`
  })
}

async function stageFileIfPresent(baseline: Baseline, tagPath: string, localName: string): Promise<boolean> {
  const source = await blobAt(baseline.tag, tagPath)
  if (source === null) return false
  stageSource(baseline, localName, source)
  return true
}

function hostDepsOf(baseline: Baseline): Record<string, string> {
  return {'@deepseek-ai/cordis': baseline.cordis, '@deepseek-ai/dsh-session': baseline.session, semver: '^7.8.5', ...baseline.driverDeps}
}

export function ensureHostDeps(baseline: Baseline): void {
  const dir = join(STAGE, baseline.id)
  const deps = hostDepsOf(baseline)
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'package.json'), JSON.stringify({name: `dsh-context-compat-${baseline.id}`, private: true, type: 'module', dependencies: deps}, null, 2))
  const missing = Object.keys(deps).filter(name => !existsSync(join(dir, 'node_modules', ...name.split('/'))))
  if (missing.length === 0) return
  const run = spawnSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], {cwd: dir, encoding: 'utf8', shell: process.platform === 'win32'})
  if (run.status !== 0) throw new Error(`npm install ${JSON.stringify(deps)} failed: ${(run.stderr ?? '').trim().slice(0, 300)}`)
}

export interface AdmissionReport {
  baseline: {admitted: boolean; requirements: Record<string, string> | null}
  refused: {admitted: boolean; requirements: Record<string, string> | null}
}

function admissionSource(manifestUrl: string, supportedRuntime: string, refusedRuntime: string): string {
  return `
import { readFileSync } from 'node:fs'
import { evaluatePluginCompatibility } from './boot/plugin-compatibility.ts'
const manifest = JSON.parse(readFileSync(new URL(${JSON.stringify(manifestUrl)}), 'utf8'))
const evaluate = version => {
  const issue = evaluatePluginCompatibility(manifest, {}, version)
  return { admitted: issue === undefined, requirements: issue === undefined ? null : (issue.requirements ?? issue.peers) }
}
process.stdout.write('ADMISSION-JSON ' + JSON.stringify({
  baseline: evaluate(${JSON.stringify(supportedRuntime)}),
  refused: evaluate(${JSON.stringify(refusedRuntime)}),
}) + '\\n')
`
}

const admissionCache = new Map<string, Promise<AdmissionReport>>()

export function evaluateAdmission(baseline: Baseline): Promise<AdmissionReport> {
  let cached = admissionCache.get(baseline.id)
  if (cached === undefined) {
    cached = (async () => {
      ensureHostDeps(baseline)
      await stageFile(baseline, 'packages/boot/app-boot/src/plugin-compatibility.ts', join('boot', 'plugin-compatibility.ts'))
      const driver = join(STAGE, baseline.id, 'admission.mjs')
      writeFileSync(driver, admissionSource(`file://${join(REPO, 'package.json')}`, baseline.version, '0.1.7-rc.2'))
      const stdout = await runNode(driver, 'admission driver failed')
      return parseDriverOutput<AdmissionReport>(stdout, 'ADMISSION-JSON ', 'admission driver failed')
    })()
    admissionCache.set(baseline.id, cached)
  }
  return cached
}

async function runNode(script: string, what: string): Promise<string> {
  try {
    const run = await execFileP(process.execPath, [script], {cwd: STAGE, timeout: 60_000, maxBuffer: GIT_MAX_BUFFER})
    return run.stdout
  } catch (err) {
    const run = err as {stderr?: string; stdout?: string}
    throw new Error(`${what}: ${(run.stderr ?? run.stdout ?? '').trim().slice(0, 400)}`)
  }
}

function parseDriverOutput<T>(stdout: string, marker: string, what: string): T {
  const line = stdout.split('\n').find(l => l.startsWith(marker))
  if (line === undefined) throw new Error(`${what}: no ${marker.trim()} output`)
  return JSON.parse(line.slice(marker.length)) as T
}

export interface DriverReport {
  keys: string[]
  gateOk: boolean
  viewCheckpointOk: boolean
  coldMatches: boolean
  developerTokens: number | null
  developerInjectCount: number | null
  developerRestoreMatches: boolean
  hostileSnapshotOk: boolean
  hostileSteps: number | null
  poisonedEscapedDrive: number
  poisonedStarves: boolean
  poisonedSnapshotThrows: boolean
}

function driverSource(pluginUrl: string, driver: Baseline['driver']): string {
  if (driver === 'data') return dataDriverSource(pluginUrl)
  return `
import { Context } from '@deepseek-ai/cordis'
import { SessionProjectionRegistry } from './registry/index.ts'
import { snapshotJsonValue } from './dsh/index.ts'
const plugin = await import(${JSON.stringify(pluginUrl)})
const ctx = new Context()
const registry = new SessionProjectionRegistry(ctx)
ctx.sessionProjections = registry
plugin.apply(ctx, {})
const makeSession = (id) => {
  const session = { seq: 0, header: { id, cwd: '/tmp' }, inheritedEventCount: 0, events: [] }
  const view = {
    get header() { return session.header },
    inheritedEventCount: 0,
    get seq() { return session.seq },
    get isEmpty() { return session.seq === 0 },
    eventAt: (seq) => session.events[seq],
    snapshotEvents: (from = 0, to) => session.events.slice(from, to ?? session.seq),
  }
  session.readonlyView = () => view
  return session
}
const session = makeSession('compat-session')
ctx.emit('session/created', session)
const ev = (seq, type, data = {}) => ({ seq, time: 1700000000000 + seq * 1000, type, data })
const drive = (context, target, events) => {
  for (const event of events) {
    target.events[event.seq] = event
    target.seq = event.seq + 1
    context.emit('session/event', target, event)
  }
}
const log = [
  ev(0, 'session/created'),
  ev(1, 'request/header', { header: { tools: [{ name: 'bash', description: 'run' }], config: { model: 'deepseek-v4-flash', provider: 'deepseek' } }, reason: 'initial' }),
  ev(2, 'system/message', { turn: 0, step: 0, message: { content: [{ type: 'text', text: 'You are an agent.' }] } }),
  ev(3, 'request/context', { contextWindow: 128000 }),
  ev(4, 'step/start'),
  ev(5, 'user/message', { content: [{ type: 'text', text: 'hello' }] }),
  ev(6, 'assistant/message', { message: { content: [{ type: 'text', text: 'hi' }] } }),
  ev(7, 'tool/call', { callId: 'c1', name: 'bash', arguments: '{}' }),
  ev(8, 'tool/result', { message: { source: { callId: 'c1' }, content: [{ type: 'text', text: 'ok' }] } }),
  ev(9, 'step/end'),
  ev(10, 'plan/mode', { active: true }),
  ev(11, 'compaction/summary', { summary: [{ type: 'text', text: 'so far' }], shadowedSeqs: [5] }),
]
drive(ctx, session, log)
const snapshot = registry.snapshot(session)
const checkpoint = registry.checkpoint(session)
const gate = snapshotJsonValue(checkpoint)
const slicedRows = registry.restore({}, log.slice(0, 3), 0, session.header, 0).checkpoint
const restoredRows = registry.restore(slicedRows, log, 0, session.header, 0).checkpoint
const viewed = registry.viewCheckpoint(restoredRows)
const viewCheckpointOk = Object.keys(viewed).sort().join(',') === Object.keys(snapshot.values).sort().join(',')
  && viewed.contextTimeline?.counts?.steps === snapshot.values.contextTimeline?.counts?.steps
  && JSON.stringify(viewed.contextHeaders) === JSON.stringify(snapshot.values.contextHeaders)
const cold = registry.restore({}, log, 0, session.header)

let developerTokens = null
let developerInjectCount = null
let developerRestoreMatches = false
const ctxC = new Context()
const registryC = new SessionProjectionRegistry(ctxC)
ctxC.sessionProjections = registryC
plugin.apply(ctxC, {})
const sessionC = makeSession('registry-change-session')
ctxC.emit('session/created', sessionC)
const registryLog = [
  ev(0, 'request/header', { header: { tools: [{ name: 'read_file', description: 'read a file', parameters: { type: 'object' } }], config: { model: 'deepseek-v4-flash', provider: 'deepseek' } }, reason: 'change' }),
  ev(1, 'user/message', { content: [{ type: 'text', text: 'hello' }] }),
  ev(2, 'developer/message', { turn: 1, step: 1, headerSeq: 0, message: { role: 'developer', source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: 'read_file' }, { type: 'tool-removal', toolName: 'shell' }] } }),
  ev(3, 'assistant/message', { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'reply' }] } }),
]
drive(ctxC, sessionC, registryLog)
const values = registryC.snapshot(sessionC).values
const node = values.contextTimeline.nodes.find(n => n.seq === 2)
developerTokens = node ? node.tokens : null
const developerState = registryC.checkpoint(sessionC).contextTimeline.val
developerInjectCount = typeof developerState.totals?.injects === 'number'
  ? developerState.totals.injects
  : Array.isArray(developerState.events) ? developerState.events.filter(e => e.kind === 'inject').length : null
const rows = snapshotJsonValue(registryC.checkpoint(sessionC))
const warm = registryC.restore(rows, registryLog, 0, sessionC.header)
const oldLog = registryLog.map(e => e.type === 'developer/message' ? { ...e, type: 'todo/write' } : e)
const oldRows = registryC.restore({}, oldLog, 0, sessionC.header).checkpoint
oldRows.contextTimeline.ver = 24
const rebuilt = registryC.restore(oldRows, registryLog, 0, sessionC.header)
const HEAD_VIEW_FIELDS = ['current', 'counts', 'cost', 'last', 'model', 'provider', 'reasoningEffort', 'contextWindow', 'maxOutputTokens', 'images', 'toolCalls', 'ptcRuns', 'ptcInnerCalls', 'ptcIncomplete', 'toolTally', 'programTally', 'commandStats', 'humanInputs', 'answers', 'lastUser', 'generatedReasoning', 'generatedAnswerTokens', 'generatedCallTokens', 'detailRev', 'timing', 'systems']
const headViewOf = (view) => JSON.stringify(Object.fromEntries(HEAD_VIEW_FIELDS.filter(field => view?.[field] !== undefined).map(field => [field, view[field]])))
developerRestoreMatches = headViewOf(warm.snapshot.values.contextTimeline) === headViewOf(values.contextTimeline)
  && headViewOf(rebuilt.snapshot.values.contextTimeline) === headViewOf(values.contextTimeline)

const hostile = [
  ev(12, 'step/start'),
  ev(13, 'assistant/message', { turn: 1, step: 2, message: { content: [{ type: 'text', text: 'h1' }] }, usage: { inputTokens: -80, cacheReadTokens: 150.7, cacheWriteTokens: '10', outputTokens: 22.4 } }),
  ev(14, 'assistant/message', { turn: 1, step: 3, message: { content: [] }, usage: { inputTokens: NaN, outputTokens: null } }),
  ev(15, 'assistant/message', { turn: 1, step: 4, message: { content: [{ type: 'text', text: 'h3' }] }, usage: { inputTokens: 1e16, cacheReadTokens: 1e16, outputTokens: 1e16 } }),
]
drive(ctx, session, hostile)
let hostileSnapshotOk = true
let hostileSteps = null
try {
  const hostileSnapshot = registry.snapshot(session).values
  const hostileView = hostileSnapshot.contextTimeline
  const hostileState = registry.checkpoint(session).contextTimeline.val
  hostileSteps = typeof hostileView?.counts?.steps === 'number'
    ? hostileView.counts.steps
    : typeof hostileState.totals?.steps === 'number'
      ? hostileState.totals.steps
      : Array.isArray(hostileState.requests) ? hostileState.requests.length : null
} catch {
  hostileSnapshotOk = false
}

const ctxB = new Context()
const registryB = new SessionProjectionRegistry(ctxB)
ctxB.sessionProjections = registryB
registryB.register({
  key: 'gatewayPoison',
  stateVersion: 1,
  stateSchema: { parse: (v) => v },
  init: () => ({ uncached: 0 }),
  apply: (state, event) => {
    if (event.type !== 'assistant/message' || !event.data || event.data.usage === undefined) return state
    return { uncached: event.data.usage.inputTokens }
  },
  wire: {
    viewSchema: { parse: (v) => { if (typeof v.uncached !== 'number' || !Number.isInteger(v.uncached) || v.uncached < 0) throw new Error('nonconforming gateway figure fails the integer/nonnegative gate'); return v } },
    view: (state) => ({ uncached: state.uncached }),
  },
})
plugin.apply(ctxB, {})
const sessionB = makeSession('poison-session')
ctxB.emit('session/created', sessionB)
const notified = []
registryB.onChanged((s, key) => { if (s === sessionB && key === 'contextTimeline') notified.push(key) })
const poisonLog = [
  ev(0, 'request/header', { header: { tools: [], config: { model: 'deepseek-v4-flash', provider: 'p' } }, reason: 'initial' }),
  ev(1, 'assistant/message', { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'ok' }] }, usage: { inputTokens: 10, cacheReadTokens: 20, outputTokens: 5 } }),
]
drive(ctxB, sessionB, poisonLog)
const beforePoison = notified.length
let poisonedEscapedDrive = 0
const gatewayStep = ev(2, 'assistant/message', { turn: 1, step: 2, message: { content: [{ type: 'text', text: 'bad gateway step' }] }, usage: { inputTokens: -80, cacheReadTokens: 150, outputTokens: 22 } })
sessionB.events[2] = gatewayStep
sessionB.seq = 3
try {
  ctxB.emit('session/event', sessionB, gatewayStep)
} catch {
  poisonedEscapedDrive += 1
}
let poisonedSnapshotThrows = false
try { registryB.snapshot(sessionB) } catch { poisonedSnapshotThrows = true }

process.stdout.write('DRIVER-JSON ' + JSON.stringify({
  keys: Object.keys(snapshot.values).sort(),
  gateOk: gate !== undefined,
  viewCheckpointOk,
  coldMatches: JSON.stringify(cold.snapshot.values) === JSON.stringify(snapshot.values),
  developerTokens,
  developerInjectCount,
  developerRestoreMatches,
  hostileSnapshotOk,
  hostileSteps,
  poisonedEscapedDrive,
  poisonedStarves: beforePoison > 0 && notified.length === beforePoison,
  poisonedSnapshotThrows,
}) + '\\n')
`
}

function dataDriverSource(pluginUrl: string): string {
  return `
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import { snapshotJsonValue } from './dsh/index.ts'
import { MemorySessionDataService } from './testkit/session-data.ts'
import { createLiveSession } from './testkit/session-fixtures.ts'
import SessionProjectionRegistry from './registry/index.ts'
const plugin = await import(${JSON.stringify(pluginUrl)})
const ev = (seq, type, data = {}, surfaceOp = undefined) => ({ type, seq, time: 1700000000000 + seq * 1000, data, ...surfaceOp === undefined ? {} : { surfaceOp } })
const mount = async (id, seed) => {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  const registry = new SessionProjectionRegistry(ctx)
  ctx.sessionProjections = registry
  plugin.apply(ctx, {})
  const session = await createLiveSession(ctx, { id: SessionId(id), meta: { cwd: '/tmp' }, ...(seed === undefined ? {} : { seed }) })
  return { ctx, registry, session }
}
const rowsOf = (session) => {
  const states = session.readonlyView().getStates()
  const rows = {}
  for (const [key, meta] of Object.entries(states.meta)) {
    if (meta.stateVersion === undefined) continue
    rows[key] = { ver: meta.stateVersion, seq: meta.seq, val: structuredClone(states.states[key]) }
  }
  return rows
}
const replayOf = (ctx, registry, session) => {
  const provider = ctx.get('sessionData')
  const view = session.readonlyView()
  const rows = rowsOf(session)
  const replayed = provider.replayDecodedLog(
    { header: session.header, events: view.snapshotEvents(), inheritedEventCount: session.inheritedEventCount, eventState: 'snapshot' },
    { checkpoint: rows },
  )
  return { rows, values: registry.getProjections(Session.fromData(replayed, { mode: 'restore' })).values }
}
const HEAD_VIEW_FIELDS = ['current', 'counts', 'cost', 'last', 'model', 'provider', 'reasoningEffort', 'contextWindow', 'maxOutputTokens', 'images', 'toolCalls', 'ptcRuns', 'ptcInnerCalls', 'ptcIncomplete', 'toolTally', 'programTally', 'commandStats', 'humanInputs', 'answers', 'lastUser', 'generatedReasoning', 'generatedAnswerTokens', 'generatedCallTokens', 'detailRev', 'timing', 'systems']
const headViewOf = (view) => JSON.stringify(Object.fromEntries(HEAD_VIEW_FIELDS.filter(field => view?.[field] !== undefined).map(field => [field, view[field]])))
const log = [
  ev(0, 'request/header', { header: { tools: [{ name: 'bash', description: 'run' }], config: { model: 'deepseek-v4-flash', provider: 'deepseek' } }, reason: 'initial' }),
  ev(1, 'system/message', { turn: 0, step: 0, message: { id: 'sys-0', role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'You are an agent.' }] } }, 'append'),
  ev(2, 'request/context', { contextWindow: 128000 }),
  ev(3, 'step/start'),
  ev(4, 'user/message', { id: 'u-0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] }, 'append'),
  ev(5, 'assistant/message', { turn: 0, step: 0, stream: [], message: { id: 'a-0', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash' }, content: [{ type: 'text', text: 'hi' }] } }, 'append'),
  ev(6, 'tool/call', { callId: 'c1', name: 'bash', arguments: '{}' }),
  ev(7, 'tool/result', { message: { id: 't-0', role: 'tool', toolCallId: 'c1', source: { kind: 'tool', callId: 'c1' }, content: [{ type: 'text', text: 'ok' }] } }, 'append'),
  ev(8, 'step/end'),
  ev(9, 'plan/mode', { active: true }),
  ev(10, 'compaction/summary', { summary: [{ type: 'text', text: 'so far' }], shadowedSeqs: [4] }),
]
const { ctx, registry, session } = await mount('compat-session', log)
const snapshotValues = registry.snapshot(session).values
const gate = snapshotJsonValue(rowsOf(session))
const replay = replayOf(ctx, registry, session)
const fromCacheOk = typeof registry.getProjectionsFromCache === 'function'
  && registry.getProjectionsFromCache(session.header, ['contextTimeline'], { acceptLowerFormatVersion: true }) === undefined
const viewCheckpointOk = fromCacheOk && JSON.stringify(replay.values) === JSON.stringify(snapshotValues)
const coldMatches = JSON.stringify(registry.getProjections(session).values) === JSON.stringify(snapshotValues)
session.append('assistant/message', { turn: 1, step: 2, stream: [], message: { id: 'a-h1', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash' }, content: [{ type: 'text', text: 'h1' }] }, usage: { inputTokens: -80, cacheReadTokens: 150.7, cacheWriteTokens: '10', outputTokens: 22.4 } }, { surfaceOp: 'append' })
session.append('assistant/message', { turn: 1, step: 3, stream: [], message: { id: 'a-h2', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash' }, content: [] }, usage: { inputTokens: null, cacheReadTokens: -1.5, cacheWriteTokens: 'many', outputTokens: null } }, { surfaceOp: 'append' })
session.append('assistant/message', { turn: 1, step: 4, stream: [], message: { id: 'a-h3', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash' }, content: [{ type: 'text', text: 'h3' }] }, usage: { inputTokens: 1e16, cacheReadTokens: 1e16, outputTokens: 1e16 } }, { surfaceOp: 'append' })
let hostileSnapshotOk = true
let hostileSteps = null
try {
  const hostileView = registry.snapshot(session).values.contextTimeline
  const hostileState = session.readonlyView().getStates(['contextTimeline']).states.contextTimeline
  hostileSteps = typeof hostileView?.counts?.steps === 'number'
    ? hostileView.counts.steps
    : typeof hostileState?.totals?.steps === 'number'
      ? hostileState.totals.steps
      : Array.isArray(hostileState?.requests) ? hostileState.requests.length : null
} catch {
  hostileSnapshotOk = false
}
const registryLog = [
  ev(0, 'request/header', { header: { tools: [{ name: 'read_file', description: 'read a file', parameters: { type: 'object' } }], config: { model: 'deepseek-v4-flash', provider: 'deepseek' } }, reason: 'change' }),
  ev(1, 'user/message', { id: 'u-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] }, 'append'),
  ev(2, 'developer/message', { turn: 1, step: 1, headerSeq: 0, message: { id: 'd-0', role: 'developer', source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: 'read_file' }, { type: 'tool-removal', toolName: 'shell' }] } }, 'append'),
  ev(3, 'assistant/message', { turn: 1, step: 1, stream: [], message: { id: 'a-1', role: 'assistant', source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash' }, content: [{ type: 'text', text: 'reply' }] } }, 'append'),
]
const { ctx: ctxC, registry: registryC, session: sessionC } = await mount('registry-change-session', registryLog)
const values = registryC.snapshot(sessionC).values
const node = values.contextTimeline.nodes.find(n => n.seq === 2)
let developerTokens = node ? node.tokens : null
const developerState = sessionC.readonlyView().getStates(['contextTimeline']).states.contextTimeline
const developerInjectCount = typeof developerState?.totals?.injects === 'number'
  ? developerState.totals.injects
  : Array.isArray(developerState?.events) ? developerState.events.filter(e => e.kind === 'inject').length : null
const replayC = replayOf(ctxC, registryC, sessionC)
const staleRows = structuredClone(replayC.rows)
staleRows.contextTimeline.ver = 24
const staleReplayed = ctxC.get('sessionData').replayDecodedLog(
  { header: sessionC.header, events: sessionC.readonlyView().snapshotEvents(), inheritedEventCount: sessionC.inheritedEventCount, eventState: 'snapshot' },
  { checkpoint: staleRows },
)
const rebuilt = registryC.getProjections(Session.fromData(staleReplayed, { mode: 'restore' })).values
const developerRestoreMatches = headViewOf(replayC.values.contextTimeline) === headViewOf(values.contextTimeline)
  && headViewOf(rebuilt.contextTimeline) === headViewOf(values.contextTimeline)
const ctxB = new Context()
await ctxB.plugin(SessionStore)
await ctxB.plugin(MemorySessionDataService)
const registryB = new SessionProjectionRegistry(ctxB)
ctxB.sessionProjections = registryB
registryB.register({
  key: 'gatewayPoison',
  stateVersion: 1,
  stateSchema: { parse: (v) => v },
  init: () => ({ uncached: 0 }),
  apply: (state, event) => {
    if (event.type !== 'assistant/message' || !event.data || event.data.usage === undefined) return state
    return { uncached: event.data.usage.inputTokens }
  },
  wire: {
    viewSchema: { parse: (v) => { if (typeof v.uncached !== 'number' || !Number.isInteger(v.uncached) || v.uncached < 0) throw new Error('nonconforming gateway figure fails the integer/nonnegative gate'); return v } },
    view: (state) => ({ uncached: state.uncached }),
  },
})
plugin.apply(ctxB, {})
const sessionB = await createLiveSession(ctxB, { id: SessionId('poison-session'), meta: { cwd: '/tmp' } })
const notified = []
registryB.onChanged((s, key) => { if (s === sessionB && key === 'contextTimeline') notified.push(key) })
sessionB.append('request/header', { header: { config: { model: 'deepseek-v4-flash', provider: 'p' } }, reason: 'initial' })
sessionB.append('assistant/message', { turn: 1, step: 1, stream: [], message: { id: 'a-p0', role: 'assistant', source: { kind: 'model', provider: 'p', model: 'deepseek-v4-flash' }, content: [{ type: 'text', text: 'ok' }] }, usage: { inputTokens: 10, cacheReadTokens: 20, outputTokens: 5 } }, { surfaceOp: 'append' })
const beforePoison = notified.length
let poisonedEscapedDrive = 0
try {
  sessionB.append('assistant/message', { turn: 1, step: 2, stream: [], message: { id: 'a-p1', role: 'assistant', source: { kind: 'model', provider: 'p', model: 'deepseek-v4-flash' }, content: [{ type: 'text', text: 'bad gateway step' }] }, usage: { inputTokens: -80, cacheReadTokens: 150, outputTokens: 22 } }, { surfaceOp: 'append' })
} catch {
  poisonedEscapedDrive += 1
}
let poisonedSnapshotThrows = false
try { registryB.snapshot(sessionB) } catch { poisonedSnapshotThrows = true }
process.stdout.write('DRIVER-JSON ' + JSON.stringify({
  keys: Object.keys(snapshotValues).sort(),
  gateOk: gate !== undefined,
  viewCheckpointOk,
  coldMatches,
  developerTokens,
  developerInjectCount,
  developerRestoreMatches,
  hostileSnapshotOk,
  hostileSteps,
  poisonedEscapedDrive,
  poisonedStarves: beforePoison > 0 && notified.length === beforePoison,
  poisonedSnapshotThrows,
}) + '\\n')
`
}
const driverCache = new Map<string, Promise<DriverReport>>()

export function runDriver(baseline: Baseline): Promise<DriverReport> {
  let cached = driverCache.get(baseline.id)
  if (cached === undefined) {
    cached = (async () => {
      ensureHostDeps(baseline)
      const registryFile = 'packages/session/session-projection/src/index.ts'
      const [fiberState, registry] = await Promise.all([constEnumMembers(baseline.tag, 'vendor/cordis/src/fiber.ts', 'FiberState'), dshShow(baseline.tag, registryFile)])
      stageSource(baseline, join('registry', 'index.ts'), fiberState === undefined ? registry : inlineConstEnum(registry, 'FiberState', fiberState))
      await Promise.all([
        stageFile(baseline, 'packages/session/session-projection/src/types.ts', join('registry', 'types.ts')),
        stageFile(baseline, 'packages/util/values/src/index.ts', join('dsh', 'index.ts')),
        stageFileIfPresent(baseline, 'packages/util/values/src/partial-json.ts', join('dsh', 'partial-json.ts')),
        stageFileIfPresent(baseline, 'packages/util/values/src/browser-user-agent.ts', join('dsh', 'browser-user-agent.ts')),
        ...(baseline.driver === 'data'
          ? [
              stageFile(baseline, 'packages/test-support/agent-loop-testkit/src/session-data.ts', join('testkit', 'session-data.ts')),
              dshShow(baseline.tag, 'packages/test-support/agent-loop-testkit/src/session-fixtures.ts').then(fixtures => {
                stageSource(baseline, join('testkit', 'session-fixtures.ts'), fiberState === undefined ? fixtures : inlineConstEnum(fixtures, 'FiberState', fiberState))
              }),
            ]
          : []),
      ])
      const driver = join(STAGE, baseline.id, 'driver.mjs')
      writeFileSync(driver, driverSource(`file://${join(REPO, 'lib', 'index.js')}`, baseline.driver))
      const stdout = await runNode(driver, 'driver failed')
      return parseDriverOutput<DriverReport>(stdout, 'DRIVER-JSON ', 'driver failed')
    })()
    driverCache.set(baseline.id, cached)
  }
  return cached
}

export function moduleRequiresOf(source: string): string[] {
  const callee = /factory\s*:\s*(?:function\s*)?\(?\s*([A-Za-z_$][\w$]*)/.exec(source)?.[1] ?? 'require'
  const calls = [...source.matchAll(/([A-Za-z_$][\w$]*)\("([^"]+)"\)/g)].filter(match => match[1] === callee).map(match => match[2])
  return [...new Set(calls)]
}

export function bundleRequires(): string[] {
  const requires = moduleRequiresOf(readFileSync(join(REPO, 'lib', 'client.js'), 'utf8'))
  if (requires.length === 0) throw new Error('lib/client.js declares no module-table requires; the scrape no longer matches the bundle format')
  return requires
}

export const SLOT_SEAMS = ['conversation.view', 'conversation.chat.assistant-actions', 'conversation.input.overlay'] as const

export const ICON_SEAMS = [
  'IconBranchOutlineRegular',
  'IconPlusOutlineRegular',
  'IconCheckOutlineRegular',
  'IconCopyOutlineRegular',
  'IconCloseOutlineRegular',
  'IconSettingsOutlineMedium',
  'IconChevronDownOutlineMedium',
  'IconChevronUpOutlineMedium',
  'IconChevronRightOutlineRegular',
  'IconChevronUpOutlineRegular',
  'IconSearchOutlineRegular',
  'IconDataOutlineRegular',
  'IconDatabaseOutlineRegular',
  'IconClockOutlineRegular',
  'IconGaugeOutlineRegular',
  'IconBrowseOutlineRegular',
  'IconFolderOpenOutlineRegular',
  'IconApiOutlineRegular',
  'IconPluginPinwheelOutlineRegular',
  'IconFlatListOutlineRegular',
  'IconCompareSplitOutlineRegular',
  'IconQueueOutlineRegular',
  'IconAgentPresetOutlineRegular',
  'IconUsersOutlineRegular',
  'IconWorkspaceTreeOutlineRegular',
  'IconSparkleRegular',
  'FileTypeIcon',
] as const

export function foldEventTypesFromSource(): readonly string[] {
  const source = readFileSync(join(REPO, 'src', 'host', 'fold.ts'), 'utf8')
  const labels = [...source.matchAll(/^\s*case '([a-z-]+\/[a-z-]+)':/gm)].map(m => m[1])
  if (labels.length === 0) throw new Error('fold.ts: no event case labels found — the matrix cannot verify the baseline lists')
  return [...new Set(labels)].sort()
}

export async function knownEventTypesOf(baseline: Baseline): Promise<ReadonlySet<string>> {
  const file = await stageFile(baseline, 'packages/core/session/src/known-event-types.ts', join('dsh', 'known-event-types.ts'))
  const mod = (await import(file)) as {KNOWN_SESSION_EVENT_TYPES: ReadonlySet<string>}
  return mod.KNOWN_SESSION_EVENT_TYPES
}

export async function platformModulesOf(baseline: Baseline): Promise<readonly string[]> {
  const file = await stageFile(baseline, 'packages/client/web/src/platform.ts', join('dsh', 'platform.ts'))
  const mod = (await import(file)) as {PLATFORM_MODULES: readonly string[]}
  return mod.PLATFORM_MODULES
}
