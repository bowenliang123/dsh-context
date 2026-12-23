import assert from 'node:assert/strict'
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, test } from 'vitest'
import { createToolAttribution, type ToolAttribution } from '../../src/host/attribution'
import { UNKNOWN_TOOL_SOURCE } from '../../src/shared/types'

interface Entry {
  name: string
}

class SourceRegistry {
  private readonly items = new Map<string, Entry>()

  register(def: { name: string }): () => void {
    this.items.set(def.name, def)
    return () => {
      this.items.delete(def.name)
    }
  }

  get(name: string): Entry | undefined {
    return this.items.get(name)
  }

  getAll(): readonly Entry[] {
    return [...this.items.values()]
  }
}

interface ToolsFace {
  register(definition?: unknown, options?: unknown): (() => void) | undefined
  include(registry?: unknown, ...args: unknown[]): (() => void) | undefined
}

const toolsOf = (ctx: Context): ToolsFace => (ctx as unknown as { tools: ToolsFace }).tools

class IncludeTools extends Service {
  readonly tables = { tools: new Map<string, unknown>(), includes: new Map<symbol, unknown>() }
  readonly seenIncludeArgs: unknown[][] = []
  readonly layers = { global: this.tables }

  register(this: IncludeTools, definition?: { name?: unknown }): () => void {
    const name = typeof definition?.name === 'string' ? definition.name : undefined
    const tables = this.tables
    if (name !== undefined) tables.tools.set(name, definition)
    const dispose = this.ctx.effect(() => () => {
      if (name !== undefined) tables.tools.delete(name)
    })
    return () => {
      void dispose()
    }
  }

  include(this: IncludeTools, registry?: unknown, ...rest: unknown[]): () => void {
    this.seenIncludeArgs.push([registry, ...rest])
    const key = Symbol()
    const tables = this.tables
    tables.includes.set(key, registry)
    const dispose = this.ctx.effect(() => () => {
      tables.includes.delete(key)
    })
    return () => {
      void dispose()
    }
  }

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }
}

const trackedApp = () => {
  const app = new Context()
  const tools = new IncludeTools(app)
  return { app, tools }
}

describe('include tool attribution', () => {
  test('attributes ctx.tools.include sources to the traced including plugin and forgets them on dispose', async () => {
    const { app, tools } = trackedApp()
    const attribution = createToolAttribution(app, '0.3.0-rc.4')
    const registry = new SourceRegistry()
    registry.register({ name: 'commander_task_get' })
    registry.register({ name: 'commander_task_steer' })
    registry.register({ name: 'commander_task_update' })
    let release: (() => void) | undefined
    await app.plugin({
      name: 'tool-skill',
      inject: ['tools'],
      apply(sub) {
        toolsOf(sub).register({ name: 'skill' })
      },
    })
    await app.plugin({
      name: 'commander',
      inject: ['tools'],
      apply(sub) {
        release = toolsOf(sub).include(registry)
      },
    })

    assert.equal(attribution.ownerOf('skill'), 'tool-skill')
    assert.equal(attribution.ownerOf('commander_task_get'), 'commander')
    assert.equal(attribution.ownerOf('commander_task_steer'), 'commander')
    assert.equal(attribution.ownerOf('commander_task_update'), 'commander')
    assert.deepEqual(tools.seenIncludeArgs, [[registry]])
    assert.equal(tools.tables.includes.size, 1)

    release?.()
    assert.equal(tools.tables.includes.size, 0, 'original include disposer still runs')
    assert.equal(attribution.ownerOf('commander_task_get'), undefined, 'disposed inclusion is forgotten')
    assert.equal(attribution.ownerOf('skill'), 'tool-skill')
  })

  test('forgets an inclusion when its plugin fiber unloads without a manual disposer call', async () => {
    const { app, tools } = trackedApp()
    const attribution = createToolAttribution(app)
    const registry = new SourceRegistry()
    registry.register({ name: 'auto_unload_tool' })
    const owner = app.plugin({
      name: 'auto-owner',
      inject: ['tools'],
      apply(sub) {
        toolsOf(sub).include(registry)
      },
    })
    await owner
    assert.equal(attribution.ownerOf('auto_unload_tool'), 'auto-owner')
    assert.equal(tools.tables.includes.size, 1)

    await owner.dispose()
    assert.equal(tools.tables.includes.size, 0, 'Cordis effect ownership removed the host inclusion')
    assert.equal(attribution.ownerOf('auto_unload_tool'), undefined, 'host inclusion cleanup also clears attribution')
  })

  test('forgets direct registrations on manual disposer and plugin fiber unload', async () => {
    const { app, tools } = trackedApp()
    const attribution = createToolAttribution(app)
    let release: (() => void) | undefined
    await app.plugin({
      name: 'direct-manual',
      inject: ['tools'],
      apply(sub) {
        release = toolsOf(sub).register({ name: 'manual_direct' })
      },
    })
    assert.equal(attribution.ownerOf('manual_direct'), 'direct-manual')
    release?.()
    assert.equal(attribution.ownerOf('manual_direct'), undefined)
    assert.equal(tools.tables.tools.has('manual_direct'), false)

    const auto = app.plugin({
      name: 'direct-auto',
      inject: ['tools'],
      apply(sub) {
        toolsOf(sub).register({ name: 'auto_direct' })
      },
    })
    await auto
    assert.equal(attribution.ownerOf('auto_direct'), 'direct-auto')
    await auto.dispose()
    assert.equal(tools.tables.tools.has('auto_direct'), false)
    assert.equal(attribution.ownerOf('auto_direct'), undefined)
  })

  test('reads active included sources live across later additions, removals, and throwing lookups', async () => {
    const { app } = trackedApp()
    const attribution = createToolAttribution(app)
    const registry = new SourceRegistry()
    await app.plugin({
      name: 'live-provider',
      inject: ['tools'],
      apply(sub) {
        toolsOf(sub).include(registry)
      },
    })

    assert.equal(attribution.ownerOf('added_later'), undefined, 'not offered yet')
    const remove = registry.register({ name: 'added_later' })
    assert.equal(attribution.ownerOf('added_later'), 'live-provider', 'late source additions are visible')
    remove()
    assert.equal(attribution.ownerOf('added_later'), undefined, 'late source removals are visible')

    const throwing = {
      get() {
        throw new Error('conflicting source')
      },
    }
    const hostileGet = { get: 42 }
    const throwingGetAccessor = Object.defineProperty({}, 'get', {
      get() {
        throw new Error('get accessor trap')
      },
    })
    await app.plugin({
      name: 'noisy-provider',
      inject: ['tools'],
      apply(sub) {
        toolsOf(sub).include(throwing)
        toolsOf(sub).include(hostileGet)
        toolsOf(sub).include(throwingGetAccessor)
      },
    })
    assert.equal(attribution.ownerOf('absent_tool'), undefined, 'source lookup and accessor failures never escape ownerOf')
  })

  test('tags live pre-existing global included tools unknown and drops the tag when their inclusion disposes', async () => {
    const { app, tools } = trackedApp()
    tools.tables.tools.set('boot_direct', {})
    tools.tables.includes.set(Symbol(), { get: 1 })
    tools.tables.includes.set(Symbol(), {
      get() {
        throw new Error('broken get')
      },
    })
    const bootSource = new SourceRegistry()
    for (const name of ['boot_inc', 'boot_claim', 'read', 'mcp__srv__t']) bootSource.register({ name })
    const claimSource = new SourceRegistry()
    claimSource.register({ name: 'boot_claim' })
    const removePre = tools.include(bootSource)
    tools.include(claimSource)
    const attribution = createToolAttribution(app, '0.3.0-rc.4')

    assert.equal(attribution.ownerOf('boot_inc'), UNKNOWN_TOOL_SOURCE)
    assert.equal(attribution.ownerOf('boot_direct'), UNKNOWN_TOOL_SOURCE)
    assert.equal(attribution.ownerOf('read'), '@deepseek-ai/dsh-tool-fs', 'pinned label beats unknown sentinel')
    assert.equal(attribution.ownerOf('mcp__srv__t'), 'mcp:srv', 'MCP namespace beats unknown sentinel')
    assert.equal(attribution.ownerOf('never_offered'), undefined)

    const removeLate = bootSource.register({ name: 'pre_late' })
    assert.equal(attribution.ownerOf('pre_late'), UNKNOWN_TOOL_SOURCE, 'late addition to a pre-existing inclusion is seen live')
    removeLate()
    assert.equal(attribution.ownerOf('pre_late'), undefined)

    await app.plugin({
      name: 'direct-owner',
      inject: ['tools'],
      apply(sub) {
        toolsOf(sub).register({ name: 'boot_claim' })
      },
    })
    assert.equal(attribution.ownerOf('boot_claim'), 'direct-owner', 'live direct registration beats pre-existing inclusion unknown')

    removePre()
    assert.equal(attribution.ownerOf('boot_inc'), undefined, 'disposed pre-existing inclusion no longer marks its names unknown')

    const sharedA = new SourceRegistry()
    const sharedB = new SourceRegistry()
    for (const name of ['shared_inc', 'read']) {
      sharedA.register({ name })
      sharedB.register({ name })
    }
    const mixApp = new Context()
    const mixTools = new IncludeTools(mixApp)
    const mixAttribution = createToolAttribution(mixApp)
    const releaseMixUnknown = mixTools.include(sharedA)
    assert.equal(mixAttribution.ownerOf('shared_inc'), UNKNOWN_TOOL_SOURCE, 'unattributable runtime inclusion uses unknown sentinel')
    assert.equal(mixAttribution.ownerOf('read'), '@deepseek-ai/dsh-tool-fs', 'unattributable inclusion does not beat pinned label')
    let releaseMixOwned: (() => void) | undefined
    await mixApp.plugin({
      name: 'mix-owner',
      inject: ['tools'],
      apply(sub) {
        releaseMixOwned = toolsOf(sub).include(sharedB)
      },
    })
    assert.equal(mixAttribution.ownerOf('shared_inc'), 'mix-owner', 'owned inclusion beats an earlier unowned inclusion')
    assert.equal(mixAttribution.ownerOf('read'), 'mix-owner', 'owned live inclusion attribution outranks pinned map like register')
    releaseMixOwned?.()
    assert.equal(mixAttribution.ownerOf('shared_inc'), UNKNOWN_TOOL_SOURCE, 'unowned inclusion remains after owned one disposes')
    releaseMixUnknown?.()
    assert.equal(mixAttribution.ownerOf('shared_inc'), undefined)
  })

  test('falls back to last reader and unknown sentinel for untraced includes', async () => {
    const { app, tools } = trackedApp()
    const attribution = createToolAttribution(app)
    const readerSource = new SourceRegistry()
    readerSource.register({ name: 'reader_inc_tool' })
    await app.plugin({
      name: 'reader-plugin',
      inject: ['tools'],
      apply(sub) {
        toolsOf(sub)
      },
    })
    tools.include(readerSource)
    assert.equal(attribution.ownerOf('reader_inc_tool'), 'reader-plugin', 'raw include uses lastReader like raw register')

    const bare = new Context()
    bare.provide('tools', { include: () => () => {} })
    const bareAttribution = createToolAttribution(bare)
    const bareSource = new SourceRegistry()
    bareSource.register({ name: 'unowned_inc' })
    const rawBare = bare.get('tools', false) as ToolsFace
    const release = rawBare.include(bareSource)
    assert.equal(bareAttribution.ownerOf('unowned_inc'), UNKNOWN_TOOL_SOURCE)
    release?.()
    assert.equal(bareAttribution.ownerOf('unowned_inc'), undefined)
  })

  test('wraps include even without register and clears non-disposable records on hook unload', async () => {
    const app = new Context()
    const seenArgs: unknown[][] = []
    const receivers: unknown[] = []
    const fake = {
      register: 42,
      include(this: unknown, ...args: unknown[]) {
        seenArgs.push(args)
        receivers.push(this)
      },
    }
    app.provide('tools', fake)
    let attribution!: ToolAttribution
    const fiber = app.plugin({
      name: 'dsh-context',
      apply(sub) {
        attribution = createToolAttribution(sub)
      },
    })
    await fiber

    const registry = new SourceRegistry()
    registry.register({ name: 'kept_without_disposer' })
    const nonGet = { getAll: () => [{ name: 'not_via_get' }] }
    await app.plugin({
      name: 'only-include',
      apply(sub) {
        const tools = toolsOf(sub)
        tools.include(registry, 'extra-option')
        tools.include(nonGet)
        tools.include(null)
        tools.include(7)
        tools.include(() => {})
      },
    })
    assert.deepEqual(seenArgs[0], [registry, 'extra-option'], 'include arguments are forwarded verbatim')
    assert.equal(receivers[0], fake, 'original include receiver is preserved')
    assert.equal(attribution.ownerOf('kept_without_disposer'), 'only-include')
    assert.equal(attribution.ownerOf('not_via_get'), undefined, 'lookup follows ToolSource.get contract')

    await fiber.dispose()
    assert.equal(attribution.ownerOf('kept_without_disposer'), undefined, 'hook unload releases retained inclusion records')

    const inactiveApp = new Context()
    inactiveApp.provide('tools', {
      ctx: {
        effect() {
          throw new Error('INACTIVE_EFFECT')
        },
      },
      include() {
        return () => {}
      },
    })
    const inactiveAttribution = createToolAttribution(inactiveApp)
    await inactiveApp.plugin({
      name: 'inactive-owner',
      apply(sub) {
        toolsOf(sub).include(registry)
      },
    })
    assert.equal(inactiveAttribution.ownerOf('kept_without_disposer'), 'inactive-owner')
  })

  test('leaves foreign-marked include wrappers untouched and tolerates non-function include', async () => {
    const foreignInclude = Object.assign(() => () => {}, { attributedOriginal: 42 })
    const app = new Context()
    app.provide('tools', { register() {}, include: foreignInclude })
    const attribution = createToolAttribution(app)
    await app.plugin({
      name: 'caller',
      inject: ['tools'],
      apply(sub) {
        const source = new SourceRegistry()
        source.register({ name: 'foreign_tool' })
        toolsOf(sub).include(source)
      },
    })
    assert.equal(Reflect.get(app.get('tools', false) as object, 'include'), foreignInclude)
    assert.equal(attribution.ownerOf('foreign_tool'), undefined)

    const nonFn = new Context()
    nonFn.provide('tools', { include: 42 })
    const nonFnAttribution = createToolAttribution(nonFn)
    await nonFn.plugin({
      name: 'caller',
      apply(sub) {
        toolsOf(sub)
      },
    })
    assert.equal(nonFnAttribution.ownerOf('anything'), undefined)
  })

  test('restores include on unload without clobbering a newer wrapper', async () => {
    const app = new Context()
    let calls = 0
    const fake = {
      register() {},
      include() {
        calls++
        return () => {}
      },
    }
    app.provide('tools', fake)
    const originalInclude = Reflect.get(fake, 'include') as unknown
    let first!: ToolAttribution
    let second!: ToolAttribution
    const older = app.plugin({
      name: 'older-hook',
      apply(sub) {
        first = createToolAttribution(sub)
      },
    })
    await older
    const wrappedOlder = Reflect.get(fake, 'include')
    assert.notEqual(wrappedOlder, originalInclude)
    const newer = app.plugin({
      name: 'newer-hook',
      apply(sub) {
        second = createToolAttribution(sub)
      },
    })
    await newer
    assert.notEqual(Reflect.get(fake, 'include'), wrappedOlder)

    await older.dispose()
    assert.notEqual(Reflect.get(fake, 'include'), originalInclude, 'older disposer leaves newer include wrapper installed')
    const source = new SourceRegistry()
    source.register({ name: 'surviving_inc' })
    await app.plugin({
      name: 'provider-inc',
      apply(sub) {
        toolsOf(sub).include(source)
      },
    })
    assert.equal(calls, 1, 'only one underlying include implementation ran')
    assert.equal(second.ownerOf('surviving_inc'), 'provider-inc')
    assert.equal(first.ownerOf('surviving_inc'), undefined)

    await newer.dispose()
    assert.equal(Reflect.get(fake, 'include'), originalInclude, 'newer disposer restores original include')
    Reflect.apply(originalInclude as (this: unknown, registry?: unknown) => unknown, fake, [source])
    assert.equal(second.ownerOf('surviving_inc'), undefined, 'post-unload raw includes are not recorded by dead hook')
  })

  test('tolerates missing or hostile global includes containers', () => {
    for (const layer of [
      {},
      { includes: null },
      { includes: 42 },
      { includes: {} },
      { includes: { values: 1 } },
      {
        includes: {
          values() {
            throw new Error('unreadable includes')
          },
        },
      },
      Object.defineProperty({}, 'includes', {
        get() {
          throw new Error('includes getter trap')
        },
      }),
      {
        includes: Object.defineProperty({}, 'values', {
          get() {
            throw new Error('values getter trap')
          },
        }),
      },
      {
        includes: {
          values: () => [
            null,
            undefined,
            0,
            'name',
            () => {},
            { get: 1 },
            {
              get() {
                throw new Error('x')
              },
            },
          ],
        },
      },
    ]) {
      const app = new Context()
      app.provide('tools', { layers: { global: layer } })
      const attribution = createToolAttribution(app)
      assert.equal(attribution.ownerOf('name'), undefined)
    }
  })
})
