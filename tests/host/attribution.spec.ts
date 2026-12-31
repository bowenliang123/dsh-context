import assert from 'node:assert/strict'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {Context, Service} from '@deepseek-ai/cordis'
import {describe, test} from 'vitest'
import {callerPackageFrom, createToolAttribution, packageNameFrom, type ToolAttribution} from '../../src/host/attribution'
import {UNKNOWN_TOOL_SOURCE} from '../../src/shared/types'

describe('attribution', () => {
  const fileUrl = (file: string) => `file:///${file.replace(/\\/g, '/')}`

  const specFile = path.normalize(fileURLToPath(import.meta.url))

  const CORDIS_ORIGINAL = Symbol.for('cordis.original')

  interface ToolsFace {
    register(definition?: unknown, options?: unknown): () => void
  }

  type ProbeContext = {tools: ToolsFace; bench: {value: number}}

  const toolsOf = (ctx: Context): ToolsFace => (ctx as unknown as ProbeContext).tools

  const lookupToolsOf = (ctx: Context): ToolsFace => (ctx as unknown as {get(name: 'tools'): ToolsFace}).get('tools')

  const registerOf = <T extends {register: ToolsFace['register']}>(target: T): T['register'] => Reflect.get(target, 'register')

  class TrackedTools extends Service {
    constructor(ctx: Context) {
      super(ctx, 'tools')
    }
    register(_definition?: {name?: unknown}) {
      return () => {}
    }
  }
  describe('createToolAttribution', () => {
    test('labels unknown names uniformly without guessing from a static tool-name table', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      assert.equal(attribution.ownerOf('read'), UNKNOWN_TOOL_SOURCE)
      assert.equal(attribution.ownerOf('bash'), UNKNOWN_TOOL_SOURCE)
      assert.equal(attribution.ownerOf('grep'), UNKNOWN_TOOL_SOURCE)
      assert.equal(attribution.ownerOf('mcp__github__get_issue'), 'mcp:github')
      assert.equal(attribution.ownerOf('unknown_tool'), UNKNOWN_TOOL_SOURCE)
      app.provide('bench', {value: 1})
      await app.plugin({
        name: 'probe',
        apply(sub) {
          const probe = sub as unknown as ProbeContext
          assert.equal(probe.bench.value, 1, 'a non-tools read leaves attribution untouched')
        },
      })
      assert.equal(attribution.ownerOf('grep'), UNKNOWN_TOOL_SOURCE)
    })

    test('labels run_code by its versioned PTC package when no live registration owns it', () => {
      assert.equal(createToolAttribution(new Context(), '0.2.0-rc.2').ownerOf('run_code'), '@deepseek-ai/dsh-tools')
      assert.equal(createToolAttribution(new Context(), '0.2.2-alpha.2').ownerOf('run_code'), '@deepseek-ai/dsh-tool-executor-ptc')
      assert.equal(createToolAttribution(new Context(), '0.4.0-rc.1').ownerOf('run_code'), '@deepseek-ai/dsh-tool-registry-ptc')
    })

    test('attributes tools to the plugin that read ctx.tools and registered them', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      const fake: ToolsFace = {
        register() {
          return () => {}
        },
      }
      app.provide('tools', fake)
      let release: () => void = () => {}
      await app.plugin({
        name: 'provider-a',
        apply(sub) {
          const tools = toolsOf(sub)
          assert.equal(tools, fake, 'a wrapped instance is returned as-is')
          release = tools.register({name: 'alpha'})
          tools.register({name: 'beta'})
        },
      })
      assert.equal(attribution.ownerOf('alpha'), 'provider-a')
      assert.equal(attribution.ownerOf('beta'), 'provider-a')
      release()
      assert.equal(attribution.ownerOf('alpha'), UNKNOWN_TOOL_SOURCE, 'the disposer forgets the tool')
      assert.equal(attribution.ownerOf('beta'), 'provider-a')
    })

    const trackedApp = () => {
      const app = new Context()
      const tools = new TrackedTools(app)
      return {app, tools, attribution: createToolAttribution(app)}
    }

    test('a held traced handle keeps the use site that obtained it', async () => {
      const {app, tools, attribution} = trackedApp()
      let held!: TrackedTools
      await app.plugin({
        name: 'provider-a',
        inject: ['tools'],
        apply(sub) {
          held = toolsOf(sub) as unknown as TrackedTools
        },
      })
      await app.plugin({
        name: 'provider-b',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub)
        },
      })
      held.register({name: 'held_tool'})
      assert.equal(attribution.ownerOf('held_tool'), 'provider-a', 'a later reader does not take over the held handle')
      tools.register({name: 'raw_tool'})
      assert.equal(attribution.ownerOf('raw_tool'), 'provider-b', 'a raw-instance call keeps the last-reader fallback')
    })

    test('a root-context traced call does not inherit the last reader', async () => {
      const {app, attribution} = trackedApp()
      await app.plugin({
        name: 'provider-b',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub)
        },
      })
      toolsOf(app).register({name: 'root_tool'})
      assert.notEqual(attribution.ownerOf('root_tool'), 'provider-b', 'a root use site skips the stale reader')
    })

    test('ctx.get registrations take their use site, immediate or held', async () => {
      const {app, attribution} = trackedApp()
      await app.plugin({
        name: 'first-getter',
        apply(sub) {
          lookupToolsOf(sub).register({name: 'first_tool'})
        },
      })
      assert.equal(attribution.ownerOf('first_tool'), 'first-getter', 'no prior ctx.tools reader is needed')
      let heldCtx!: Context
      await app.plugin({
        name: 'holder',
        apply(sub) {
          heldCtx = sub
        },
      })
      await app.plugin({
        name: 'late-reader',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub)
        },
      })
      lookupToolsOf(heldCtx).register({name: 'held_get_tool'})
      assert.equal(attribution.ownerOf('held_get_tool'), 'holder', 'a held ctx.get handle keeps its acquiring use site')
    })

    test('a receiver without a use-site fiber keeps the last-reader fallback', async () => {
      const {app, tools, attribution} = trackedApp()
      await app.plugin({
        name: 'provider-b',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub)
        },
      })
      const receivers = [{}, {ctx: {}}, {ctx: {fiber: {}}}, {ctx: {fiber: {name: 42}}}]
      for (const [index, receiver] of receivers.entries()) {
        Reflect.apply(registerOf(tools), {[CORDIS_ORIGINAL]: receiver}, [{name: `foreign_${index}`}])
        assert.equal(attribution.ownerOf(`foreign_${index}`), 'provider-b', 'no use-site fiber still falls back to the last reader')
      }
    })

    test('forwards registration options and keeps the disposer attribution', async () => {
      const app = new Context()
      const seen: unknown[][] = []
      const receiverRef: {value: unknown} = {value: undefined}
      const fake = {
        register(this: unknown, ...args: unknown[]) {
          receiverRef.value = this
          seen.push(args)
          return () => {}
        },
      }
      app.provide('tools', fake)
      const attribution = createToolAttribution(app)
      const when = () => true
      let release: (() => void) | undefined
      await app.plugin({
        name: 'gated-provider',
        apply(sub) {
          release = toolsOf(sub).register({name: 'gated'}, {when})
        },
      })
      assert.deepEqual(seen, [[{name: 'gated'}, {when}]], 'the definition and its registration options both reach the original')
      assert.equal(receiverRef.value, fake, 'the original register keeps its receiver')
      assert.equal(attribution.ownerOf('gated'), 'gated-provider')
      release?.()
      assert.equal(attribution.ownerOf('gated'), UNKNOWN_TOOL_SOURCE, 'the forwarded call still returns the wrapped disposer')
    })

    test('falls back to the caller stack when no tools read happened', async () => {
      const app = new Context()
      const fake = {
        register() {
          return () => {}
        },
      }
      app.provide('tools', fake)
      const attribution = createToolAttribution(app)
      const {registerBlind} = await import('./fixtures/anon-plugin/index.js')
      const tools = app.get('tools', false) as {register(def?: unknown): () => void}
      const release = registerBlind(tools)
      assert.equal(attribution.ownerOf('blind_tool'), 'anon-plugin', 'no reader → the caller stack wins')
      release()
      assert.equal(attribution.ownerOf('blind_tool'), UNKNOWN_TOOL_SOURCE, 'the disposer forgets the tool')
    })

    test('root and self reader slots fall back to the caller stack', async () => {
      const app = new Context()
      const fake = {
        register() {
          return () => {}
        },
      }
      app.provide('tools', fake)
      const {registerBlind} = await import('./fixtures/anon-plugin/index.js')
      let attribution!: ToolAttribution
      await app.plugin({
        name: 'dsh-context',
        inject: ['tools'],
        apply(sub) {
          attribution = createToolAttribution(sub)
          registerBlind(toolsOf(sub))
        },
      })
      await app.plugin({
        apply(sub) {
          registerBlind(toolsOf(sub))
        },
      })
      assert.equal(attribution.ownerOf('blind_tool'), 'anon-plugin', 'self/root slots are never taken as-is')
    })

    test('tolerates falsy, non-object, frozen, and register-less tools values', async () => {
      for (const value of [
        undefined,
        null,
        42,
        {register: 42},
        {},
        Object.freeze({
          register() {
            return () => {}
          },
        }),
        new Proxy(
          {
            register() {
              return () => {}
            },
          },
          {
            set() {
              throw new Error('set trap')
            },
          },
        ),
      ]) {
        const app = new Context()
        const attribution = createToolAttribution(app)
        app.provide('tools', value)
        await app.plugin({
          name: 'probe',
          apply(sub) {
            toolsOf(sub)
          },
        })
        assert.equal(attribution.ownerOf('x'), UNKNOWN_TOOL_SOURCE)
      }
    })

    test('wraps pre-existing functions that return non-function disposers and forwards their return', async () => {
      const app = new Context()
      const foreign = () => 'not-a-disposer'
      const fake = {register: foreign} as unknown as ToolsFace
      app.provide('tools', fake)
      const attribution = createToolAttribution(app)
      let returned: unknown
      await app.plugin({
        name: 'probe',
        apply(sub) {
          returned = toolsOf(sub).register({name: 'wrapped_foreign'})
        },
      })
      assert.equal(returned, 'not-a-disposer', 'non-function original return reaches the caller unchanged')
      assert.notEqual(registerOf(fake), foreign)
      assert.equal(attribution.ownerOf('wrapped_foreign'), 'probe')
      assert.equal(attribution.ownerOf('mcp__github__x'), 'mcp:github')
    })

    test('ignores registrations without a string tool name or a disposer', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      app.provide('tools', {register() {}})
      await app.plugin({
        name: 'weird',
        apply(sub) {
          const tools = toolsOf(sub)
          tools.register()
          tools.register()
          tools.register({name: 42})
          const hostileDef = new Proxy(
            {},
            {
              get() {
                throw new Error('name getter trap')
              },
            },
          )
          tools.register(hostileDef)
          tools.register({name: 'sticky'})
        },
      })
      assert.equal(attribution.ownerOf('sticky'), 'weird', 'records even without a disposer')
      assert.equal(attribution.ownerOf('42'), UNKNOWN_TOOL_SOURCE, 'non-string tool names are not recorded')
    })

    test('live registrations outrank the unknown sentinel while name-derived MCP labels outrank live records', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      const fake = {
        register() {
          return () => {}
        },
      }
      app.provide('tools', fake)
      await app.plugin({
        name: 'third-party',
        apply(sub) {
          const tools = toolsOf(sub)
          tools.register({name: 'bash'})
          tools.register({name: 'mcp__github__x'})
          tools.register({name: 'brand_new_tool'})
        },
      })
      assert.equal(attribution.ownerOf('bash'), 'third-party', 'a post-boot registration is the truth, even under a first-party name')
      assert.equal(attribution.ownerOf('mcp__github__x'), 'mcp:github', 'the name-derived MCP label names the actual provider')
      assert.equal(attribution.ownerOf('brand_new_tool'), 'third-party', 'live record fills the gap')
    })

    test('re-installing or re-applying the hook reuses one wrapper without stacking', async () => {
      const app = new Context()
      let calls = 0
      app.provide('tools', {
        register() {
          calls++
          return () => {}
        },
      })
      createToolAttribution(app)
      const second = createToolAttribution(app)
      await app.plugin({
        name: 'provider-b',
        apply(sub) {
          toolsOf(sub).register({name: 'reload_tool'})
        },
      })
      assert.equal(calls, 1, 'the original register ran once, through one wrapper only')
      assert.equal(second.ownerOf('reload_tool'), 'provider-b', 'the fresh hook records the registration')

      const reapplied = new Context()
      let reCalls = 0
      reapplied.provide('tools', {
        register() {
          reCalls++
          return () => {}
        },
      })
      let attribution!: ToolAttribution
      const plugged = reapplied.plugin({
        name: 'dsh-context',
        apply(sub) {
          createToolAttribution(sub)
        },
      })
      await plugged
      await plugged.dispose()
      const replugged = reapplied.plugin({
        name: 'dsh-context',
        apply(sub) {
          attribution = createToolAttribution(sub)
        },
      })
      await replugged
      await reapplied.plugin({
        name: 'provider-d',
        apply(sub) {
          toolsOf(sub).register({name: 'reloaded_tool'})
        },
      })
      assert.equal(reCalls, 1, 'the original register ran once, through one wrapper only')
      assert.equal(attribution.ownerOf('reloaded_tool'), 'provider-d', 'the re-applied hook records the registration')
    })

    test('keeps one persistent wrapper and shared provenance across overlapping hooks and hook unload', async () => {
      const app = new Context()
      let calls = 0
      const fake = {
        register() {
          calls++
          return () => {}
        },
      }
      app.provide('tools', fake)
      const original = registerOf(fake)
      let first!: ToolAttribution
      let second!: ToolAttribution
      const older = app.plugin({
        name: 'older-hook',
        apply(sub) {
          first = createToolAttribution(sub)
        },
      })
      await older
      const wrappedOnce = registerOf(fake)
      assert.notEqual(wrappedOnce, original)
      const newer = app.plugin({
        name: 'newer-hook',
        apply(sub) {
          second = createToolAttribution(sub)
        },
      })
      await newer
      assert.equal(registerOf(fake), wrappedOnce, 'a second attribution on the same instance never stacks wrappers')
      await older.dispose()
      assert.equal(registerOf(fake), wrappedOnce, 'unloading the first hook leaves the shared wrapper installed')
      await app.plugin({
        name: 'provider-c',
        apply(sub) {
          toolsOf(sub).register({name: 'late_tool'})
        },
      })
      assert.equal(calls, 1, 'the original register ran exactly once through one wrapper')
      assert.equal(first.ownerOf('late_tool'), 'provider-c')
      assert.equal(second.ownerOf('late_tool'), 'provider-c')
      await newer.dispose()
      assert.equal(registerOf(fake), wrappedOnce, 'the wrapper remains for HMR reload continuity')
      assert.equal(second.ownerOf('late_tool'), 'provider-c', 'shared records stay readable without stale hook state')
    })

    test('a traced service is wrapped once on its stable raw instance across hook unload', async () => {
      const app = new Context()
      const tools = new TrackedTools(app)
      const original = registerOf(tools)
      let attribution!: ToolAttribution
      const fiber = app.plugin({
        name: 'dsh-context',
        apply(sub) {
          attribution = createToolAttribution(sub)
        },
      })
      await fiber
      assert.notEqual(registerOf(tools), original, 'the hook wrapped the tracked instance at apply')
      const wrappedOnce = registerOf(tools)
      await app.plugin({
        name: 'agent-scope',
        apply(sub) {
          const first = (sub as unknown as {tools: TrackedTools & Record<symbol, unknown>}).tools
          const second = (sub as unknown as {tools: TrackedTools & Record<symbol, unknown>}).tools
          assert.notEqual(first, second, 'cordis hands out a fresh traced proxy per read')
          assert.equal(first[CORDIS_ORIGINAL], tools, 'the proxy peels to the underlying service')
          assert.equal(second[CORDIS_ORIGINAL], tools)
          assert.equal(registerOf(tools), wrappedOnce, 'repeated reads never re-wrap the stable instance')
          first.register({name: 'scoped_tool'})
        },
      })
      assert.equal(attribution.ownerOf('scoped_tool'), 'agent-scope', 'the hook still attributes scoped registrations')
      await fiber.dispose()
      assert.equal(registerOf(tools), wrappedOnce, 'unload keeps the stable wrapper for reload continuity')
      const orphan = tools.register({name: 'orphan_tool'})
      assert.equal(typeof orphan, 'function')
      orphan()
      assert.equal(attribution.ownerOf('scoped_tool'), 'agent-scope')
    })

    test('labels pre-hook unrecorded tools unknown until a live registration supplies an owner', async () => {
      const app = new Context()
      const fake = {
        register() {
          return () => {}
        },
      }
      app.provide('tools', fake)
      const attribution = createToolAttribution(app)
      assert.equal(attribution.ownerOf('claim_files'), UNKNOWN_TOOL_SOURCE)
      assert.equal(attribution.ownerOf('read'), UNKNOWN_TOOL_SOURCE)
      assert.equal(attribution.ownerOf('nope'), UNKNOWN_TOOL_SOURCE)

      await app.plugin({
        name: 'claim-like',
        apply(sub) {
          toolsOf(sub).register({name: 'claim_files'})
        },
      })
      assert.equal(attribution.ownerOf('claim_files'), 'claim-like', 'a later live record supplies the real owner')
    })

    test('resolves root-named local-link plugins through the register call stack', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      const fake = {
        register() {
          return () => {}
        },
      }
      app.provide('tools', fake)
      const {registerTool} = await import('./fixtures/local-plugin/index.js')
      await app.plugin({
        apply(sub) {
          registerTool(toolsOf(sub))
        },
      })
      assert.equal(attribution.ownerOf('local_tool'), 'local-plugin')
    })

    test('survives HMR reload with pre-existing preset tools remembered and gap registrations captured', async () => {
      const app = new Context()
      class RegistryTools extends Service {
        readonly defs = new Map<string, unknown>()
        constructor(ctx: Context) {
          super(ctx, 'tools')
        }
        register(def?: {name?: string}) {
          const name = def?.name
          if (name !== undefined) this.defs.set(name, def)
          const dispose = this.ctx.effect(() => () => {
            if (name !== undefined) this.defs.delete(name)
          })
          return () => {
            void dispose()
          }
        }
      }
      new RegistryTools(app)
      const entryCtx = (pkg: string) => app.extend({[Symbol.for('cordis.entry')]: {options: {name: pkg}}})

      const toolFor = (name: string) => ({name, execute: async () => ({})})
      let a1!: ToolAttribution
      const h1 = await app.plugin({
        name: 'dsh-context',
        apply(sub) {
          a1 = createToolAttribution(sub)
        },
      })

      for (const [pkg, names] of [
        ['@deepseek-ai/dsh-tool-subagent-control', ['list_agents', 'wait_agent']],
        ['@deepseek-ai/dsh-timeline', ['timeline_tasks', 'timeline_pull', 'timeline_tree']],
        ['@deepseek-ai/dsh-tool-cordis', ['cordis_inspect']],
      ] as const) {
        await entryCtx(pkg).plugin({
          name: pkg,
          inject: ['tools'],
          apply(sub) {
            for (const n of names) toolsOf(sub).register(toolFor(n))
          },
        })
      }
      assert.equal(a1.ownerOf('wait_agent'), '@deepseek-ai/dsh-tool-subagent-control')
      assert.equal(a1.ownerOf('list_agents'), '@deepseek-ai/dsh-tool-subagent-control')
      assert.equal(a1.ownerOf('timeline_tasks'), '@deepseek-ai/dsh-timeline')
      assert.equal(a1.ownerOf('cordis_inspect'), '@deepseek-ai/dsh-tool-cordis')

      await h1.dispose()
      await entryCtx('@example/during-gap').plugin({
        name: 'gap-plugin',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub).register(toolFor('registered_in_gap'))
        },
      })

      let a2!: ToolAttribution
      const h2 = await app.plugin({
        name: 'dsh-context',
        apply(sub) {
          a2 = createToolAttribution(sub)
        },
      })
      assert.equal(a2.ownerOf('wait_agent'), '@deepseek-ai/dsh-tool-subagent-control', 'registrations survive hook HMR reload')
      assert.equal(a2.ownerOf('timeline_tasks'), '@deepseek-ai/dsh-timeline')
      assert.equal(a2.ownerOf('registered_in_gap'), '@example/during-gap', 'registrations made during the hook reload gap are captured')

      await app.plugin({
        name: 'late-pkg-owner',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub).register({name: 'run_code'})
        },
      })
      assert.equal(a2.ownerOf('run_code'), 'late-pkg-owner', 'a live registration outranks the run_code package fallback')
      await h2.dispose()
    })

    test('isolates same-named tools across scopes and forgets only the disposed definition', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      app.provide('tools', {
        register() {
          return () => {}
        },
      })
      let relA!: () => void
      let relB!: () => void
      await app.plugin({
        name: 'scope-a',
        inject: ['tools'],
        apply(sub) {
          relA = toolsOf(sub).register({name: 'shared_scoped_tool'})
        },
      })
      await app.plugin({
        name: 'scope-b',
        inject: ['tools'],
        apply(sub) {
          relB = toolsOf(sub).register({name: 'shared_scoped_tool'})
        },
      })
      assert.equal(attribution.ownerOf('shared_scoped_tool'), 'scope-b', 'most recent live scope owner wins an unscoped lookup')
      relB()
      assert.equal(attribution.ownerOf('shared_scoped_tool'), 'scope-a', 'disposing scope B reveals still-registered scope A')
      relB()
      assert.equal(attribution.ownerOf('shared_scoped_tool'), 'scope-a', 'double disposer is idempotent')
      relA()
      assert.equal(attribution.ownerOf('shared_scoped_tool'), UNKNOWN_TOOL_SOURCE)

      const def = {name: 'same_object_twice'}
      let d1!: () => void
      let d2!: () => void
      await app.plugin({
        name: 'ref-owner',
        inject: ['tools'],
        apply(sub) {
          d1 = toolsOf(sub).register(def)
          d2 = toolsOf(sub).register(def)
        },
      })
      assert.equal(attribution.ownerOf('same_object_twice'), 'ref-owner')
      d1()
      assert.equal(attribution.ownerOf('same_object_twice'), 'ref-owner', 'refcount keeps a doubly-registered definition alive')
      d2()
      assert.equal(attribution.ownerOf('same_object_twice'), UNKNOWN_TOOL_SOURCE)

      const sharedDef = {name: 'shared_object_across_pkgs'}
      let ra!: () => void
      let rb!: () => void
      await app.plugin({
        name: 'pkg-a',
        inject: ['tools'],
        apply(sub) {
          ra = toolsOf(sub).register(sharedDef)
        },
      })
      await app.plugin({
        name: 'pkg-b',
        inject: ['tools'],
        apply(sub) {
          rb = toolsOf(sub).register(sharedDef)
        },
      })
      assert.equal(attribution.ownerOf('shared_object_across_pkgs'), 'pkg-b')
      rb()
      assert.equal(attribution.ownerOf('shared_object_across_pkgs'), 'pkg-a', 'each register call keeps its own owner for a shared definition object')
      ra()
      assert.equal(attribution.ownerOf('shared_object_across_pkgs'), UNKNOWN_TOOL_SOURCE)
    })

    test('does not mistake static tool names for a package override and prefers live package names', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      app.provide('tools', {
        register() {
          return () => {}
        },
      })
      await app.plugin({
        name: 'custom-editor-pkg',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub).register({name: 'edit'})
          toolsOf(sub).register({name: 'grep'})
        },
      })
      assert.equal(attribution.ownerOf('edit'), 'custom-editor-pkg')
      assert.equal(attribution.ownerOf('grep'), 'custom-editor-pkg')
    })

    test('tracks a tools service provided after createToolAttribution as its primary state', async () => {
      const app = new Context()
      const attribution = createToolAttribution(app)
      assert.equal(attribution.ownerOf('absent_everywhere'), UNKNOWN_TOOL_SOURCE)
      const fake = {
        register() {
          return () => {}
        },
      }
      app.provide('tools', fake)
      await app.plugin({
        name: 'late-tools-owner',
        apply(sub) {
          toolsOf(sub).register({name: 'from_late_service'})
        },
      })
      assert.equal(attribution.ownerOf('from_late_service'), 'late-tools-owner')
      assert.equal(attribution.ownerOf('absent_everywhere'), UNKNOWN_TOOL_SOURCE)
    })

    test('rejects self and selfPackage owners when tracing a plugin fiber with no stack package', async () => {
      const app = new Context()
      class BareTools extends Service {
        constructor(ctx: Context) {
          super(ctx, 'tools')
        }
        register() {
          return () => {}
        }
      }
      new BareTools(app)
      const attribution = createToolAttribution(app)
      await app.plugin({
        name: 'dsh-context',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub).register({name: 'named_after_self_package'})
        },
      })
      assert.equal(attribution.ownerOf('named_after_self_package'), UNKNOWN_TOOL_SOURCE)
    })

    test('watchCleanup tolerates non-object ctx, non-function effect, non-function effect return, and throwing effect', () => {
      for (const ctxValue of [
        undefined,
        42,
        {},
        {effect: 1},
        {effect: () => 123},
        {
          effect() {
            throw new Error('INACTIVE')
          },
        },
      ]) {
        const app = new Context()
        const fake = {
          register() {
            return () => {}
          },
        }
        app.provide('tools', fake)
        const attribution = createToolAttribution(app)
        const wrapped = Reflect.get(fake, 'register') as (this: unknown, def: unknown) => unknown
        const dispose = Reflect.apply(wrapped, {ctx: ctxValue}, [{name: 'cleanup_probe'}])
        assert.equal(typeof dispose, 'function')
        if (typeof dispose === 'function') (dispose as () => void)()
        assert.equal(attribution.ownerOf('cleanup_probe'), UNKNOWN_TOOL_SOURCE)
      }
    })

    test('prefers call-site stack package over a misleading scope-entry receiver and walks traced/raw fallbacks cleanly', async () => {
      const app = new Context()
      app.provide('tools', {
        register() {
          return () => {}
        },
      })
      const attribution = createToolAttribution(app)
      const wrapped = (app.get('tools', false) as {register: (this: unknown, def?: unknown) => unknown}).register
      const ORIGINAL = Symbol.for('cordis.original')
      const ENTRY = Symbol.for('cordis.entry')
      const tracedWith = (ctx: unknown) => ({[ORIGINAL]: {}, ctx})

      await app.plugin({
        name: 'reader-plugin',
        apply(sub) {
          toolsOf(sub)
        },
      })

      const {registerBlind} = await import('./fixtures/anon-plugin/index.js')
      registerBlind({register: (def?: unknown) => Reflect.apply(wrapped, tracedWith({[ENTRY]: {options: {name: '@deepseek-ai/dsh-agent-loop'}}, fiber: {name: 'scope'}}), [def]) as () => void})
      assert.equal(attribution.ownerOf('blind_tool'), 'anon-plugin', 'call-site package wins over an agent-loop entry inherited by a scope context')

      const entryDisp = Reflect.apply(wrapped, tracedWith({[ENTRY]: {options: {name: '@scope/from-entry-pkg'}}, fiber: {name: 'loader-fiber'}}), [{name: 't_entry'}])
      assert.equal(typeof entryDisp, 'function')
      assert.equal(attribution.ownerOf('t_entry'), '@scope/from-entry-pkg', 'loader entry on traced receiver resolves when stack has no external package')

      Reflect.apply(wrapped, tracedWith({[ENTRY]: {options: {name: ''}}, fiber: {name: 'clean-fiber-owner'}}), [{name: 't_fiber'}])
      assert.equal(attribution.ownerOf('t_fiber'), 'clean-fiber-owner')

      Reflect.apply(wrapped, tracedWith({fiber: {name: 'root'}}), [{name: 't_root_ctx'}])
      assert.equal(attribution.ownerOf('t_root_ctx'), UNKNOWN_TOOL_SOURCE, 'known root use site never borrows stale lastReader')

      Reflect.apply(wrapped, tracedWith({}), [{name: 't_last_reader'}])
      assert.equal(attribution.ownerOf('t_last_reader'), 'reader-plugin', 'missing fiber name on traced ctx falls back to lastReader')

      Reflect.apply(wrapped, {}, [{name: 't_raw_untraced'}])
      assert.equal(attribution.ownerOf('t_raw_untraced'), 'reader-plugin', 'untraced raw receiver also uses lastReader when stack is unknown')

      Reflect.apply(wrapped, tracedWith({fiber: {name: '<anonymous>'}}), [{name: 't_anon_placeholder'}])
      assert.equal(attribution.ownerOf('t_anon_placeholder'), UNKNOWN_TOOL_SOURCE, '<anonymous> fiber placeholder is never rendered as a package')

      Reflect.apply(wrapped, tracedWith({fiber: {name: 'scope'}}), [{name: 't_scope_placeholder'}])
      assert.equal(attribution.ownerOf('t_scope_placeholder'), UNKNOWN_TOOL_SOURCE, 'scope fiber placeholder is never rendered as a package')
    })

    test('switches to a replacement tools instance and wraps it via internal/service before ctx.get calls', async () => {
      const app = new Context()
      let releaseFirst: (() => unknown) | undefined
      await app.plugin({
        name: 'tools-v1-provider',
        apply(sub) {
          releaseFirst = sub.provide('tools', {
            register() {
              return () => {}
            },
          })
        },
      })
      const attribution = createToolAttribution(app)
      app.provide('bench', {value: 1})
      await app.plugin({
        name: 'first-tools-owner',
        inject: ['tools'],
        apply(sub) {
          toolsOf(sub).register({name: 'from_first_instance'})
        },
      })
      const firstTools = app.get('tools', false) as {register(def?: unknown): unknown}
      firstTools.register({name: 'old_only_tool'})
      assert.equal(attribution.ownerOf('from_first_instance'), 'first-tools-owner')

      await releaseFirst?.()
      await app.plugin({
        name: 'tools-v2-provider',
        apply(sub) {
          sub.provide('tools', {
            register() {
              return () => {}
            },
          })
        },
      })
      assert.equal(attribution.ownerOf('old_only_tool'), UNKNOWN_TOOL_SOURCE, 'ownerOf switched off the replaced instance state')
      assert.equal(attribution.ownerOf('from_first_instance'), 'first-tools-owner', 'injected dependents re-registered on the new tools instance are attributed')

      const {registerBlind} = await import('./fixtures/anon-plugin/index.js')
      registerBlind(app.get('tools', false) as {register(def?: unknown): () => void})
      assert.equal(attribution.ownerOf('blind_tool'), 'anon-plugin', 'ctx.get-only registrations on the replacement instance are already wrapped')
    })
  })

  describe('callerPackageFrom and packageNameFrom', () => {
    test('callerPackageFrom resolves the registering package from a stack', () => {
      const anon = path.normalize(fileURLToPath(new URL('./fixtures/anon-plugin/index.js', import.meta.url)))
      const local = path.normalize(fileURLToPath(new URL('./fixtures/local-plugin/index.js', import.meta.url)))
      assert.equal(callerPackageFrom(undefined), undefined)
      assert.equal(callerPackageFrom('no frames here'), undefined)
      assert.equal(callerPackageFrom(`Error\n  note\n  at ${local}:1:2`), 'local-plugin')
      assert.equal(callerPackageFrom('Error\n    at x (file:///D:/no-position.js)\n    at y (file:///D:/has-position.js:1:2)'), undefined)
      assert.equal(callerPackageFrom(`Error\n    at ${local}:1:2\n    at ${specFile}:3:4`), 'local-plugin')
      assert.equal(callerPackageFrom(`Error\n    at registerBlind (${fileUrl(anon)}:1:2)\n    at run (${fileUrl(specFile)}:3:4)`), 'anon-plugin')
      assert.equal(callerPackageFrom(`Error\n    at ${specFile}:1:2\n    at ${local}:3:4`), 'local-plugin')
      const attributionFile = path.normalize(fileURLToPath(new URL('../../src/host/attribution.ts', import.meta.url)))
      assert.equal(callerPackageFrom(`Error\n    at ${attributionFile}:1:2\n    at ${local}:3:4`), 'local-plugin')
      assert.equal(callerPackageFrom(`Error\n    at x (file:///D:/bad%2Ffile.js:1:2)\n    at y (${fileUrl(local)}:3:4)`), 'local-plugin')
      assert.equal(callerPackageFrom(`Error\n    at ModuleJob.run (node:internal/modules/esm/module_job.js:346:20)\n    at y (${fileUrl(local)}:3:4)`), 'local-plugin')
      assert.equal(callerPackageFrom(`Error\n    at async fn (${fileUrl(anon)}:1:2)`), 'anon-plugin')
    })

    test('packageNameFrom walks up to the nearest readable package.json', () => {
      const local = fileURLToPath(new URL('./fixtures/local-plugin/index.js', import.meta.url))
      assert.equal(packageNameFrom(local), 'local-plugin')
      assert.equal(packageNameFrom(local), 'local-plugin', 'results are cached per directory')
      const malformed = fileURLToPath(new URL('./fixtures/bad-pkg/index.js', import.meta.url))
      assert.equal(packageNameFrom(malformed), 'dsh-context', 'a malformed package.json is skipped, the walk continues upward')
      const rootless = path.join(path.parse(process.cwd()).root, '__dsh_context_nonexistent__', 'file.js')
      assert.equal(packageNameFrom(rootless), undefined, 'no readable boundary up to the filesystem root')
      const deep = path.join(path.parse(process.cwd()).root, ...Array.from({length: 13}, (_, i) => `__dsh_ctx_l${i}__`), 'file.js')
      assert.equal(packageNameFrom(deep), undefined, 'the walk-depth cap returns undefined before reaching the root')
    })
  })
})
