/// <reference types="node" />

import {existsSync, readFileSync} from 'node:fs'
import {dirname, join, normalize} from 'node:path'
import {fileURLToPath} from 'node:url'
import type {Context} from '@deepseek-ai/cordis'
import {UNKNOWN_TOOL_SOURCE} from '../shared/types'
import {mcpSourceOf, pinnedSourceOf} from './toolSources'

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
  const raw = (tools as {[key: symbol]: unknown} | undefined | null)?.[CORDIS_ORIGINAL]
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

function tracedReceiverPackageOf(receiver: unknown): string | undefined {
  try {
    if (!isTracedView(receiver)) return undefined
    return loaderPackageFromContext(Reflect.get(receiver as object, 'ctx'))
  } catch {
    return undefined
  }
}

function receiverFiberNameOf(receiver: unknown): string | undefined {
  try {
    if (!isTracedView(receiver)) return undefined
    const name = (receiver as {ctx?: {fiber?: {name?: unknown}}}).ctx?.fiber?.name
    return typeof name === 'string' ? name : undefined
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

interface ToolServiceLike {
  layers?: {global?: {tools?: {entries?: () => Iterable<[string, unknown]>}; includes?: {values?: () => Iterable<unknown>}}}
}

type ToolsMethod = (this: unknown, ...args: never[]) => unknown

function offersTool(source: unknown, name: string): boolean {
  if (!source || (typeof source !== 'object' && typeof source !== 'function')) return false
  try {
    const get: unknown = Reflect.get(source, 'get')
    if (typeof get !== 'function') return false
    const found: unknown = Reflect.apply(get, source, [name])
    return found !== undefined
  } catch {
    return false
  }
}

function includesTool(toolsService: unknown, name: string): boolean {
  if (!toolsService || typeof toolsService !== 'object') return false
  try {
    const includes: unknown = (toolsService as ToolServiceLike).layers?.global?.includes
    if (!includes || typeof includes !== 'object') return false
    const values: unknown = Reflect.get(includes, 'values')
    if (typeof values !== 'function') return false
    for (const source of Reflect.apply(values, includes, []) as Iterable<unknown>) {
      if (offersTool(source, name)) return true
    }
  } catch {}
  return false
}

function watchCleanup(receiver: unknown, cleanup: () => void): (() => void) | undefined {
  try {
    const context: unknown = (receiver as {ctx?: unknown} | null | undefined)?.ctx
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

export function createToolAttribution(ctx: Context, harnessVersion?: string): ToolAttribution {
  const live = new Map<string, string>()
  const inclusions = new Set<{source: unknown; owner: string | undefined}>()
  const wrapped = new WeakSet()
  const self = ctx.fiber.name
  let lastReader: string | undefined
  const patched: (() => void)[] = []

  const callOwner = (receiver: unknown): string | undefined => {
    const owner = callerPackageFrom(new Error().stack) ?? tracedReceiverPackageOf(receiver) ?? receiverFiberNameOf(receiver) ?? lastReader
    return owner && owner !== 'root' && owner !== self && owner !== selfPackage ? owner : undefined
  }

  const patchMethod = (target: object, key: 'register' | 'include', wrap: (original: ToolsMethod) => ToolsMethod): void => {
    const method: unknown = Reflect.get(target, key)
    if (typeof method !== 'function') return
    const candidate: unknown = (method as {attributedOriginal?: unknown}).attributedOriginal ?? method
    if (typeof candidate !== 'function') return
    const original = candidate as ToolsMethod
    const wrappedMethod = wrap(original)
    Reflect.set(wrappedMethod, 'attributedOriginal', original)
    Reflect.set(target, key, wrappedMethod)
    patched.push(() => {
      if ((Reflect.get(target, key) as unknown) === wrappedMethod) Reflect.set(target, key, original)
    })
  }

  const wrapInstance = (tools: unknown) => {
    if (!tools || typeof tools !== 'object' || wrapped.has(tools)) return
    wrapped.add(tools)
    patchMethod(
      tools,
      'register',
      original =>
        function (this: unknown, definition?: {name?: unknown}, ...args: unknown[]) {
          const toolName = definition?.name
          const owner = callOwner(this)
          const dispose: unknown = Reflect.apply(original, this, [definition, ...args])
          if (typeof toolName === 'string' && owner !== undefined) {
            live.set(toolName, owner)
            return trackedDisposer(this, dispose, () => {
              live.delete(toolName)
            })
          }
          return dispose
        },
    )
    patchMethod(
      tools,
      'include',
      original =>
        function (this: unknown, registry?: unknown, ...args: unknown[]) {
          const owner = callOwner(this)
          const dispose: unknown = Reflect.apply(original, this, [registry, ...args])
          const record = {source: registry, owner}
          inclusions.add(record)
          return trackedDisposer(this, dispose, () => {
            inclusions.delete(record)
          })
        },
    )
  }

  ctx.on('internal/get', (reader, name, _error, next) => {
    if (name !== 'tools') return next() as unknown
    const tools = next() as unknown
    lastReader = loaderPackageFromContext(reader) ?? reader.fiber.name
    wrapInstance(rawInstanceOf(tools))
    return tools
  })

  ctx.effect(
    () => () => {
      for (const restore of patched.splice(0)) restore()
      inclusions.clear()
    },
    'tools attribution',
  )

  const toolsService = rawInstanceOf(ctx.get('tools', false)) as ToolServiceLike | undefined
  wrapInstance(toolsService)
  const boot = new Set<string>()
  try {
    const toolEntries = toolsService?.layers?.global?.tools
    if (toolEntries !== undefined && typeof toolEntries.entries === 'function') for (const [name] of toolEntries.entries()) boot.add(name)
  } catch {}
  return {
    ownerOf: name => {
      const direct = mcpSourceOf(name) ?? live.get(name)
      if (direct !== undefined) return direct
      let included = false
      for (const record of inclusions) {
        if (!offersTool(record.source, name)) continue
        included = true
        if (record.owner !== undefined) return record.owner
      }
      const pinned = pinnedSourceOf(name, harnessVersion)
      if (pinned !== undefined) return pinned
      return boot.has(name) || included || includesTool(toolsService, name) ? UNKNOWN_TOOL_SOURCE : undefined
    },
  }
}
