/// <reference types="node" />

import {existsSync, readFileSync} from 'node:fs'
import {dirname, join, normalize} from 'node:path'
import {fileURLToPath} from 'node:url'
import type {Context} from '@deepseek-ai/cordis'
import {UNKNOWN_TOOL_SOURCE} from '../shared/types'
import {mcpSourceOf, runCodeSourceOf} from './toolSources'

export interface ToolAttribution {
  ownerOf(name: string): string | undefined
}

const selfUrl = normalize(fileURLToPath(import.meta.url))

const packageCache = new Map<string, string | undefined>()

export function packageNameFrom(file: string): string | undefined {
  if (packageCache.size >= 4096) packageCache.clear()
  const startDir = dirname(file)
  if (packageCache.has(startDir)) return packageCache.get(startDir)
  const visited: string[] = []
  let dir = startDir
  for (let depth = 0; depth < 12; depth++) {
    if (packageCache.has(dir)) {
      const hit = packageCache.get(dir)
      for (const d of visited) packageCache.set(d, hit)
      return hit
    }
    visited.push(dir)
    const packageFile = join(dir, 'package.json')
    if (existsSync(packageFile)) {
      try {
        const name = (JSON.parse(readFileSync(packageFile, 'utf8')) as {name?: unknown}).name
        if (typeof name === 'string' && name) {
          for (const d of visited) packageCache.set(d, name)
          return name
        }
      } catch {}
    }
    const parent = dirname(dir)
    if (parent === dir) {
      for (const d of visited) packageCache.set(d, undefined)
      return undefined
    }
    dir = parent
  }
  return undefined
}

const FRAME_POSITION = /:\d+:\d+$/

const CORDIS_ORIGINAL = Symbol.for('cordis.original')

function rawInstanceOf(tools: unknown): unknown {
  const raw = safeGet(tools, CORDIS_ORIGINAL)
  return raw ?? tools
}

function isTracedView(receiver: unknown): boolean {
  return rawInstanceOf(receiver) !== receiver
}

const LOADER_ENTRY_KEY = Symbol.for('cordis.entry')

function packageNameOfEntryPath(filePath: string): string | undefined {
  return packageNameFrom(join(filePath, '__entry__.js'))
}

function entryPackageName(entry: object, baseUrl: unknown): string | undefined {
  const raw = (entry as {options?: {name?: unknown}}).options?.name
  if (typeof raw !== 'string' || raw === '') return undefined
  if (raw.startsWith('file:')) {
    try {
      return packageNameOfEntryPath(fileURLToPath(raw))
    } catch {
      return undefined
    }
  }
  if (/^[A-Za-z]:[\\/]/.test(raw)) return packageNameOfEntryPath(raw)
  if (raw.startsWith('.') || raw.startsWith('/') || raw.startsWith('\\')) {
    if (typeof baseUrl === 'string' && baseUrl !== '') {
      try {
        const url = new URL(raw, baseUrl)
        if (url.protocol === 'file:') return packageNameOfEntryPath(fileURLToPath(url))
      } catch {}
    }
    return raw.startsWith('.') ? undefined : packageNameOfEntryPath(raw)
  }
  if (raw.startsWith('@')) {
    const slash = raw.indexOf('/', 1)
    if (slash === -1) return raw
    const secondSlash = raw.indexOf('/', slash + 1)
    return secondSlash === -1 ? raw : raw.slice(0, secondSlash)
  }
  const slash = raw.indexOf('/')
  return slash === -1 ? raw : raw.slice(0, slash)
}

interface FiberChainLike {
  parent?: {fiber?: FiberChainLike | null} | null
  runtime?: {name?: unknown} | null
}

function isDynamicRunnerContext(context: object): boolean {
  let fiber: FiberChainLike | null | undefined = (context as {fiber?: FiberChainLike | null}).fiber
  for (let i = 0; i < 32 && fiber; i++) {
    if (fiber.runtime?.name === 'cordis-dynamic') return true
    const next: FiberChainLike | null | undefined = fiber.parent?.fiber
    if (!next || next === fiber) return false
    fiber = next
  }
  return false
}

export function loaderPackageFromContext(context: unknown): string | undefined {
  try {
    if ((typeof context !== 'object' && typeof context !== 'function') || context === null) return undefined
    if (isDynamicRunnerContext(context)) return undefined
    const entry: unknown = Reflect.get(context, LOADER_ENTRY_KEY)
    if ((typeof entry !== 'object' && typeof entry !== 'function') || entry === null) return undefined
    return entryPackageName(entry, Reflect.get(context, 'baseUrl'))
  } catch {
    return undefined
  }
}

const selfPackage = packageNameFrom(selfUrl)

const FRAMEWORK_PACKAGES: ReadonlySet<string> = new Set([
  '@deepseek-ai/cordis',
  '@deepseek-ai/cosmokit',
  '@deepseek-ai/cordis-plugin-loader',
  '@deepseek-ai/cordis-plugin-hmr',
  '@deepseek-ai/dsh-cordis-host-runner',
])

export function callerPackageFrom(stack: string | undefined): string | undefined {
  if (!stack) return undefined
  for (const raw of stack.split('\n').slice(1)) {
    let line = raw.trim()
    if (!line.startsWith('at ')) continue
    line = line.slice(3)
    if (line.startsWith('async ')) line = line.slice(6)
    line = line.replace(/\)\s*$/, '')
    const position = FRAME_POSITION.exec(line)
    if (!position) continue
    let target = line.slice(0, -position[0].length)
    if (target.includes('(')) target = target.slice(target.lastIndexOf('(') + 1)
    if (target.startsWith('file://')) {
      try {
        target = normalize(fileURLToPath(target))
      } catch {
        continue
      }
    } else if (!/^[A-Za-z]:[\\/]/.test(target) && !target.startsWith('/') && !target.startsWith('\\\\')) continue
    else target = normalize(target)
    if (target === selfUrl) continue
    const name = packageNameFrom(target)
    if (name !== undefined && name !== selfPackage && !FRAMEWORK_PACKAGES.has(name)) return name
  }
  return undefined
}

type ToolsMethod = (this: unknown, ...args: never[]) => unknown

interface SourceRecord {
  source: object
  owner: string | undefined
}

interface ServiceState {
  selfFiberName: string
  lastReader: string | undefined
  names: Map<string, Map<object, string | undefined>>
  sources: Map<object, SourceRecord>
}

const STORE_KEY = Symbol.for('dsh-context.tool-attribution.store.v3')
const WRAPPED_KEY = Symbol.for('dsh-context.tool-attribution.wrapped')

function safeGet(target: unknown, key: PropertyKey): unknown {
  if ((typeof target !== 'object' && typeof target !== 'function') || target === null) return undefined
  try {
    return Reflect.get(target, key)
  } catch {
    return undefined
  }
}

function fiberNameOf(context: unknown): string | undefined {
  const name = safeGet(safeGet(context, 'fiber'), 'name')
  return typeof name === 'string' ? name : undefined
}

function cleanOwner(owner: string | undefined, selfFiberName: string): string | undefined {
  return owner && owner !== 'root' && owner !== 'scope' && owner !== '<anonymous>' && owner !== selfFiberName && owner !== selfPackage ? owner : undefined
}

function sharedStore(): WeakMap<object, ServiceState> {
  const existing = Reflect.get(globalThis, STORE_KEY) as WeakMap<object, ServiceState> | undefined
  if (existing !== undefined) return existing
  const created = new WeakMap<object, ServiceState>()
  Reflect.set(globalThis, STORE_KEY, created)
  return created
}

function stateFor(raw: object, selfFiberName: string): ServiceState {
  const store = sharedStore()
  const existing = store.get(raw)
  if (existing !== undefined) {
    existing.selfFiberName = selfFiberName
    return existing
  }
  const created: ServiceState = {selfFiberName, lastReader: undefined, names: new Map(), sources: new Map()}
  store.set(raw, created)
  return created
}

function addNamed(state: ServiceState, name: string, owner: string | undefined): () => void {
  const token = {}
  let byToken = state.names.get(name)
  if (byToken === undefined) {
    byToken = new Map()
    state.names.set(name, byToken)
  }
  byToken.set(token, owner)
  let active = true
  return () => {
    if (!active) return
    active = false
    byToken.delete(token)
    if (byToken.size === 0) state.names.delete(name)
  }
}

function addSource(state: ServiceState, source: object, owner: string | undefined): () => void {
  const token = {}
  state.sources.set(token, {source, owner})
  let active = true
  return () => {
    if (!active) return
    active = false
    state.sources.delete(token)
  }
}

function resolveOwner(receiver: unknown, state: ServiceState): string | undefined {
  const fromStack = cleanOwner(callerPackageFrom(new Error().stack), state.selfFiberName)
  if (fromStack !== undefined) return fromStack
  if (!isTracedView(receiver)) return cleanOwner(state.lastReader, state.selfFiberName)
  const receiverCtx = safeGet(receiver, 'ctx')
  const fromEntry = cleanOwner(loaderPackageFromContext(receiverCtx), state.selfFiberName)
  if (fromEntry !== undefined) return fromEntry
  const ctxFiberName = fiberNameOf(receiverCtx)
  const fromFiber = cleanOwner(ctxFiberName, state.selfFiberName)
  if (fromFiber !== undefined) return fromFiber
  if (ctxFiberName !== undefined) return undefined
  return cleanOwner(state.lastReader, state.selfFiberName)
}

function offersTool(source: unknown, name: string): boolean {
  try {
    const get = safeGet(source, 'get')
    if (typeof get !== 'function') return false
    return Reflect.apply(get, source, [name]) !== undefined
  } catch {
    return false
  }
}

function ownerFromState(state: ServiceState, name: string): string | undefined {
  const direct = state.names.get(name)
  if (direct !== undefined) {
    let latest: string | undefined
    for (const owner of direct.values()) {
      if (owner !== undefined) latest = owner
    }
    if (latest !== undefined) return latest
  }
  for (const {source, owner} of state.sources.values()) {
    if (owner !== undefined && offersTool(source, name)) return owner
  }
  return undefined
}

function watchCleanup(receiver: unknown, cleanup: () => void): (() => void) | undefined {
  try {
    const context: unknown = safeGet(receiver, 'ctx')
    if (!context || (typeof context !== 'object' && typeof context !== 'function')) return undefined
    const effect: unknown = Reflect.get(context, 'effect')
    if (typeof effect !== 'function') return undefined
    const created: unknown = Reflect.apply(effect, context, [() => cleanup])
    return typeof created === 'function' ? (created as () => void) : undefined
  } catch {
    return undefined
  }
}

function trackedDisposer(receiver: unknown, dispose: unknown, forget: () => void): unknown {
  const unwatch = watchCleanup(receiver, forget)
  if (typeof dispose !== 'function') return dispose
  return () => {
    try {
      return (dispose as () => unknown)()
    } finally {
      forget()
      unwatch?.()
    }
  }
}

function makeRegisterWrapper(original: ToolsMethod, state: ServiceState): ToolsMethod {
  return function (this: unknown, definition?: unknown, ...args: unknown[]) {
    const toolName = safeGet(definition, 'name')
    const owner = resolveOwner(this, state)
    const dispose: unknown = Reflect.apply(original, this, [definition, ...args])
    if (typeof toolName !== 'string') return dispose
    const forget = addNamed(state, toolName, owner)
    return trackedDisposer(this, dispose, forget)
  }
}

function makeIncludeWrapper(original: ToolsMethod, state: ServiceState): ToolsMethod {
  return function (this: unknown, registry?: unknown, ...args: unknown[]) {
    const owner = resolveOwner(this, state)
    const dispose: unknown = Reflect.apply(original, this, [registry, ...args])
    if ((typeof registry !== 'object' || registry === null) && typeof registry !== 'function') return dispose
    const forget = addSource(state, registry, owner)
    return trackedDisposer(this, dispose, forget)
  }
}

function patchMethod(target: object, key: 'register' | 'include', wrap: (original: ToolsMethod) => ToolsMethod): void {
  const method = safeGet(target, key)
  if (typeof method !== 'function') return
  if (safeGet(method, WRAPPED_KEY) === true) return
  const wrapped = wrap(method as ToolsMethod)
  Reflect.set(wrapped, WRAPPED_KEY, true)
  try {
    Reflect.set(target, key, wrapped)
  } catch {}
}

function wrapInstance(raw: object, state: ServiceState): void {
  patchMethod(raw, 'register', original => makeRegisterWrapper(original, state))
  patchMethod(raw, 'include', original => makeIncludeWrapper(original, state))
}

export function createToolAttribution(ctx: Context, harnessVersion?: string): ToolAttribution {
  let currentState: ServiceState | undefined

  const track = (tools: unknown, reader?: unknown): void => {
    const raw = rawInstanceOf(tools)
    if ((typeof raw !== 'object' && typeof raw !== 'function') || raw === null) return
    const state = stateFor(raw, ctx.fiber.name)
    if (reader !== undefined) state.lastReader = loaderPackageFromContext(reader) ?? fiberNameOf(reader)
    wrapInstance(raw, state)
    const activeRaw = rawInstanceOf(ctx.get('tools', false))
    if (currentState === undefined || raw === activeRaw) currentState = state
  }

  ctx.on('internal/get', (reader, name, _error, next) => {
    if (name !== 'tools') return next() as unknown
    const tools = next() as unknown
    track(tools, reader)
    return tools
  })

  ctx.on('internal/service', (name, value) => {
    if (name === 'tools') track(value)
  })

  track(ctx.get('tools', false))

  return {
    ownerOf: (name: string): string => {
      const mcp = mcpSourceOf(name)
      if (mcp !== undefined) return mcp
      if (currentState !== undefined) {
        const found = ownerFromState(currentState, name)
        if (found !== undefined) return found
      }
      return runCodeSourceOf(name, harnessVersion) ?? UNKNOWN_TOOL_SOURCE
    },
  }
}
