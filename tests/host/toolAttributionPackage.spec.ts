import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Context, Service} from '@deepseek-ai/cordis'
import {afterEach, describe, test} from 'vitest'
import {callerPackageFrom, createToolAttribution, loaderPackageFromContext, packageNameFrom} from '../../src/host/attribution'
import {UNKNOWN_TOOL_SOURCE} from '../../src/shared/types'

const ENTRY_KEY = Symbol.for('cordis.entry')
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

class PackageTools extends Service {
  readonly layers = {global: {tools: new Map<string, unknown>(), includes: new Map<symbol, unknown>()}}

  register(definition?: {name?: string}): () => void {
    if (definition?.name !== undefined) this.layers.global.tools.set(definition.name, definition)
    return () => {}
  }

  include(source?: unknown): () => void {
    const key = Symbol()
    this.layers.global.includes.set(key, source)
    return () => {
      this.layers.global.includes.delete(key)
    }
  }

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }
}

const toolFace = (ctx: Context): PackageTools => (ctx as unknown as {tools: PackageTools}).tools

function tempPackage(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-attr-pkg-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({name}))
  mkdirSync(join(dir, 'lib'))
  writeFileSync(join(dir, 'lib', 'index.js'), 'export {}\n')
  return dir
}

const cleanups: string[] = []

function trackedTemp(name: string): string {
  const dir = tempPackage(name)
  cleanups.push(dir)
  return dir
}

function trackedBareDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-attr-bare-'))
  cleanups.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of cleanups.splice(0)) rmSync(dir, {recursive: true, force: true})
})

function loaderCtx(parent: Context, name: unknown, baseUrl?: string): Context {
  return parent.extend({[ENTRY_KEY]: {options: {name}}, ...(baseUrl !== undefined ? {baseUrl} : {})})
}

describe('loaderPackageFromContext', () => {
  test('rejects non-context values, throwing proxies/getters, and non-entry shapes without throwing', () => {
    assert.equal(loaderPackageFromContext(undefined), undefined)
    assert.equal(loaderPackageFromContext(null), undefined)
    assert.equal(loaderPackageFromContext('ctx'), undefined)
    assert.equal(loaderPackageFromContext(7), undefined)
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('hostile get')
        },
      },
    )
    assert.equal(loaderPackageFromContext(hostile), undefined)
    const baseUrlThrow = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === ENTRY_KEY) return {options: {name: 'pkg'}}
          throw new Error('baseUrl denied')
        },
      },
    )
    assert.equal(loaderPackageFromContext(baseUrlThrow), undefined)
    const optsThrow = {
      get options(): unknown {
        throw new Error('options denied')
      },
    }
    assert.equal(loaderPackageFromContext(new Context().extend({[ENTRY_KEY]: optsThrow})), undefined)
    const plain = new Context()
    assert.equal(loaderPackageFromContext(plain), undefined)
    assert.equal(loaderPackageFromContext(plain.extend({[ENTRY_KEY]: 42})), undefined)
    assert.equal(loaderPackageFromContext(plain.extend({[ENTRY_KEY]: null})), undefined)
    assert.equal(loaderPackageFromContext(plain.extend({[ENTRY_KEY]: function entryFn() {}})), undefined)
    assert.equal(loaderPackageFromContext(plain.extend({[ENTRY_KEY]: {options: {name: 42}}})), undefined)
    assert.equal(loaderPackageFromContext(plain.extend({[ENTRY_KEY]: {options: {name: ''}}})), undefined)
    assert.equal(loaderPackageFromContext(plain.extend({[ENTRY_KEY]: {}})), undefined)
  })

  test('resolves bare npm specifiers to their package root', () => {
    const ctx = new Context()
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, '@deepseek-ai/dsh-tool-fs')), '@deepseek-ai/dsh-tool-fs')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, '@scope/pkg/sub')), '@scope/pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, '@scope/pkg')), '@scope/pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, '@scope')), '@scope')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, 'dsh-context')), 'dsh-context')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, 'plain-pkg/sub')), 'plain-pkg')
  })

  test('resolves file URLs, relative paths, and directory paths without guessing from cwd', () => {
    const dir = trackedTemp('@example/file-entry-pkg')
    const baseUrl = pathToFileURL(join(dir, 'cordis.patch.yml')).href
    const ctx = new Context()

    assert.equal(loaderPackageFromContext(loaderCtx(ctx, pathToFileURL(join(dir, 'lib', 'index.js')).href)), '@example/file-entry-pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, pathToFileURL(dir).href)), '@example/file-entry-pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, 'file://[bad')), undefined)

    assert.equal(loaderPackageFromContext(loaderCtx(ctx, './lib/index.js', baseUrl)), '@example/file-entry-pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, join(dir, 'lib', 'index.js'), 'http://127.0.0.1:3080/')), '@example/file-entry-pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, './lib/index.js', 'http://127.0.0.1:3080/')), undefined)
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, join(dir, 'lib', 'index.js'), 'not a url')), '@example/file-entry-pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, './lib/index.js', 'not a url')), undefined)
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, dir)), '@example/file-entry-pkg')
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, './lib/index.js', '')), undefined)
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, './lib/index.js')), undefined)
    assert.doesNotThrow(() => loaderPackageFromContext(loaderCtx(ctx, '\\nonexistent\\x.js', baseUrl)))
    const bareDir = trackedBareDir()
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, './x.js', pathToFileURL(join(bareDir, 'cordis.yml')).href)), undefined)
    assert.equal(loaderPackageFromContext(loaderCtx(ctx, join(bareDir, 'index.js'))), undefined)

    const fnCtx = Object.assign(() => {}, {[ENTRY_KEY]: {options: {name: 'fn-entry-pkg'}}})
    assert.equal(loaderPackageFromContext(fnCtx), 'fn-entry-pkg')
    const fnEntry = Object.assign(() => {}, {options: {name: 'fn-entry-value'}})
    assert.equal(loaderPackageFromContext(ctx.extend({[ENTRY_KEY]: fnEntry})), 'fn-entry-value')
  })

  test('directory entries check the leaf package.json before ancestor package.json', () => {
    const parent = trackedTemp('ancestor-host-pkg')
    const child = join(parent, 'node_modules', 'child-plugin')
    mkdirSync(child, {recursive: true})
    writeFileSync(join(child, 'package.json'), JSON.stringify({name: 'child-plugin'}))
    assert.equal(loaderPackageFromContext(loaderCtx(new Context(), child)), 'child-plugin')
    assert.equal(loaderPackageFromContext(loaderCtx(new Context(), join(child, 'index.js'))), 'child-plugin')
  })

  test('handles Windows drive-letter specifiers as paths rather than scoped package names', () => {
    const ctx = new Context()
    assert.notEqual(loaderPackageFromContext(loaderCtx(ctx, 'C:\\nonexistent-xyz\\lib\\index.js')), 'C:')
    assert.notEqual(loaderPackageFromContext(loaderCtx(ctx, 'C:/nonexistent-pkg-xyz/lib/index.js')), 'C:')
    assert.notEqual(loaderPackageFromContext(loaderCtx(ctx, 'C:/nonexistent-pkg-xyz/lib/index.js')), 'C:/nonexistent-pkg-xyz/lib/index.js')
  })

  test('skips sandbox runner contexts so dynamic plugins keep their own plugin names', () => {
    const plainSelfCycle: {parent?: {fiber?: unknown}} = {}
    plainSelfCycle.parent = {fiber: plainSelfCycle}
    assert.equal(loaderPackageFromContext({[ENTRY_KEY]: {options: {name: 'self-cycle-pkg'}}, fiber: plainSelfCycle}), 'self-cycle-pkg')
    const twoA: {parent?: {fiber?: unknown}} = {}
    const twoB: {parent?: {fiber?: unknown}} = {parent: {fiber: twoA}}
    twoA.parent = {fiber: twoB}
    const cycled = new Context().extend({[ENTRY_KEY]: {options: {name: 'cycle-pkg'}}}) as unknown as {fiber: unknown}
    cycled.fiber = twoA
    assert.equal(loaderPackageFromContext(cycled), 'cycle-pkg')
    const noParentCtx = {[ENTRY_KEY]: {options: {name: 'rootless-pkg'}}, fiber: {parent: null, runtime: null}}
    assert.equal(loaderPackageFromContext(noParentCtx), 'rootless-pkg')
  })
})

describe('callerPackageFrom framework skipping and packageNameFrom negative cache', () => {
  test('skips cordis, host-runner, and plugin-runner runtime frames to reach the plugin frame', () => {
    const cordisDir = trackedTemp('@deepseek-ai/cordis')
    const runnerDir = trackedTemp('@deepseek-ai/dsh-cordis-host-runner')
    const pluginDir = trackedTemp('real-plugin-pkg')
    const f = (d: string) => pathToFileURL(join(d, 'lib', 'index.js')).href
    const stack = ['Error', `  at w (${f(cordisDir)}:1:1)`, `  at s (${f(runnerDir)}:1:1)`, `  at p (${f(pluginDir)}:2:2)`].join('\n')
    assert.equal(callerPackageFrom(stack), 'real-plugin-pkg')
  })

  test('packageNameFrom caches negative lookups and stays bounded', () => {
    const dir = trackedBareDir()
    const file = join(dir, 'sub', 'a.js')
    assert.equal(packageNameFrom(file), undefined)
    writeFileSync(join(dir, 'package.json'), JSON.stringify({name: 'late-added-pkg'}))
    assert.equal(packageNameFrom(file), undefined, 'cached negative directory lookup is honored without re-statting')
  })
})

describe('createToolAttribution loader package labels', () => {
  test('uses loader package specifiers for register, child fibers, include, and lastReader instead of fiber names', async () => {
    const app = new Context()
    const tools = new PackageTools(app)
    const attribution = createToolAttribution(app, '0.4.0-rc.1')

    const fsPluginCtx = loaderCtx(app, '@deepseek-ai/dsh-tool-fs')
    await fsPluginCtx.plugin({
      name: 'tool-fs',
      apply(sub) {
        toolFace(sub).register({name: 'loader_read'})
        sub.plugin({
          name: 'nested-child-fiber',
          apply(nested) {
            toolFace(nested).register({name: 'child_nested_tool'})
          },
        })
      },
    })

    const thirdPartyCtx = loaderCtx(app, '@michengai/dsh-archive-manager')
    await thirdPartyCtx.plugin({
      name: 'scope',
      apply(sub) {
        toolFace(sub).register({name: 'archive_custom'})
      },
    })

    const inclCtx = loaderCtx(app, '@scope/inclusion-plugin')
    await inclCtx.plugin({
      name: 'short-include-fiber',
      apply(sub) {
        const reg = {get: (n: string) => (n === 'included_loader_tool' ? {} : undefined), getAll: () => []}
        toolFace(sub).include(reg)
      },
    })

    await fsPluginCtx.plugin({
      name: 'raw-register-after-get',
      apply(sub) {
        toolFace(sub)
      },
    })
    tools.register({name: 'raw_after_loader_read'})

    assert.equal(attribution.ownerOf('loader_read'), '@deepseek-ai/dsh-tool-fs')
    assert.equal(attribution.ownerOf('child_nested_tool'), '@deepseek-ai/dsh-tool-fs')
    assert.equal(attribution.ownerOf('archive_custom'), '@michengai/dsh-archive-manager')
    assert.equal(attribution.ownerOf('included_loader_tool'), '@scope/inclusion-plugin')
    assert.equal(attribution.ownerOf('raw_after_loader_read'), '@deepseek-ai/dsh-tool-fs', 'raw register after loader read uses lastReader package label')
    assert.ok(tools.layers.global.tools.has('loader_read'))
  })

  test('hostile receiver proxies never break register or attribution', async () => {
    const app = new Context()
    const tools = new PackageTools(app)
    const attribution = createToolAttribution(app, '0.4.0-rc.1')
    await app.plugin({
      name: 'safe-reader',
      apply(sub) {
        toolFace(sub)
      },
    })
    const traced = new Proxy(tools, {
      get(t, prop) {
        if (prop === CORDIS_ORIGINAL) return {}
        if (prop === 'ctx') throw new Error('ctx getter throws')
        return Reflect.get(t, prop, t) as unknown
      },
    })
    assert.doesNotThrow(() => {
      Reflect.apply(Reflect.get(tools, 'register') as (...args: unknown[]) => unknown, traced, [{name: 'hostile_receiver_tool'}])
    })
    assert.equal(attribution.ownerOf('hostile_receiver_tool'), 'safe-reader', 'hostile receiver ctx falls back to lastReader without throwing into register')
  })

  test('dynamic sandbox runner descendants fall back to their own plugin fiber name', async () => {
    const app = new Context()
    new PackageTools(app)
    const attribution = createToolAttribution(app, '0.4.0-rc.1')
    const runnerCtx = app.extend({[ENTRY_KEY]: {options: {name: '@deepseek-ai/dsh-cordis-host-runner'}}})
    const groupFiber = await runnerCtx.plugin({name: 'cordis-dynamic', apply() {}})
    await groupFiber.ctx.plugin({
      name: 'my-dynamic-plugin',
      apply(sub) {
        toolFace(sub).register({name: 'dynamic_tool_one'})
      },
    })
    assert.equal(loaderPackageFromContext(groupFiber.ctx), undefined)
    assert.equal(attribution.ownerOf('dynamic_tool_one'), 'my-dynamic-plugin')
  })

  test('keeps fiber name fallback for non-loader plugins and raw fallback reads after non-loader contexts', async () => {
    const app = new Context()
    const tools = new PackageTools(app)
    const attribution = createToolAttribution(app, '0.4.0-rc.1')

    await app.plugin({
      name: 'non-loader-fiber',
      apply(sub) {
        toolFace(sub)
      },
    })
    tools.register({name: 'raw_after_plain_read'})
    assert.equal(attribution.ownerOf('raw_after_plain_read'), 'non-loader-fiber')

    await loaderCtx(app, {bad: 1}).plugin({
      name: 'bad-entry-options',
      apply(sub) {
        toolFace(sub)
      },
    })
    tools.register({name: 'raw_after_bad_entry_read'})
    assert.equal(attribution.ownerOf('raw_after_bad_entry_read'), 'bad-entry-options')

    await app.plugin({
      name: 'root',
      apply(sub) {
        toolFace(sub).register({name: 'root_named_owner_tool'})
      },
    })
    assert.equal(attribution.ownerOf('root_named_owner_tool'), UNKNOWN_TOOL_SOURCE)

    assert.ok(tools.layers.global.tools.has('raw_after_plain_read'))
  })
})
