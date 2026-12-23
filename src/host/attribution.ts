/// <reference types="node" />

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { UNKNOWN_TOOL_SOURCE } from '../shared/types'
import { mcpSourceOf, pinnedSourceOf } from './toolSources'

export interface ToolAttribution {
  ownerOf(name: string): string | undefined
}

const selfUrl = normalize(fileURLToPath(import.meta.url))

const packageCache = new Map<string, string | undefined>()

export function packageNameFrom(file: string): string | undefined {
  let dir = dirname(file)
  for (let depth = 0; depth < 12; depth++) {
    const cached = packageCache.get(dir)
    if (cached !== undefined) return cached
    const packageFile = join(dir, 'package.json')
    if (existsSync(packageFile)) {
      try {
        const name = (JSON.parse(readFileSync(packageFile, 'utf8')) as { name?: unknown }).name
        if (typeof name === 'string' && name) {
          packageCache.set(dir, name)
          return name
        }
      } catch {}
    }
    const parent = dirname(dir)
    packageCache.set(dir, undefined)
    if (parent === dir) return undefined
    dir = parent
  }
  return undefined
}

const FRAME_POSITION = /:\d+:\d+$/

const CORDIS_ORIGINAL = Symbol.for('cordis.original')

function rawInstanceOf(tools: unknown): unknown {
  const raw = (tools as { [key: symbol]: unknown } | undefined | null)?.[CORDIS_ORIGINAL]
  return raw ?? tools
}

function isTracedView(receiver: unknown): boolean {
  return rawInstanceOf(receiver) !== receiver
}

function receiverFiberNameOf(receiver: unknown): string | undefined {
  if (!isTracedView(receiver)) return undefined
  const name = (receiver as { ctx?: { fiber?: { name?: unknown } } }).ctx?.fiber?.name
  return typeof name === 'string' ? name : undefined
}

const selfPackage = packageNameFrom(selfUrl)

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
    if (name !== undefined && name !== selfPackage) return name
  }
  return undefined
}

interface ToolServiceLike {
  layers?: { global?: { tools?: { entries?: () => Iterable<[string, unknown]> }; includes?: { values?: () => Iterable<unknown> } } }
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
    const context: unknown = (receiver as { ctx?: unknown } | null | undefined)?.ctx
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
  const inclusions = new Set<{ source: unknown; owner: string | undefined }>()
  const wrapped = new WeakSet()
  const self = ctx.fiber.name
  let lastReader: string | undefined
  const patched: (() => void)[] = []

  const callOwner = (receiver: unknown): string | undefined => {
    let owner = receiverFiberNameOf(receiver) ?? lastReader
    if (!owner || owner === 'root' || owner === self) owner = callerPackageFrom(new Error().stack)
    return owner && owner !== 'root' && owner !== self && owner !== selfPackage ? owner : undefined
  }

  const patchMethod = (target: object, key: 'register' | 'include', wrap: (original: ToolsMethod) => ToolsMethod): void => {
    const method: unknown = Reflect.get(target, key)
    if (typeof method !== 'function') return
    const candidate: unknown = (method as { attributedOriginal?: unknown }).attributedOriginal ?? method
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
        function (this: unknown, definition?: { name?: unknown }, ...args: unknown[]) {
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
          const record = { source: registry, owner }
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
    lastReader = reader.fiber.name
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
