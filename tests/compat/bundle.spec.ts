import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { runInThisContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import React from 'react'
import ReactDOM from 'react-dom'
import * as jsxRuntime from 'react/jsx-runtime'
import semver from 'semver'
import { beforeAll, describe, test } from 'vitest'
import { BASELINE_DSH_VERSION, meetsBaseline } from '../../src/shared/version'
import { BASELINES } from '../baselines'
import * as staging from './staging'

describe('bundle', () => {
  test('module-table requires are scraped from both the lean and the minified wrapper', () => {
    assert.deepEqual(staging.moduleRequiresOf('window.__ModuleLoader__.load({ id: "dsh-context", factory: (require) => {\n  require("react");\n  require("react");\n} });'), ['react'])
    assert.deepEqual(staging.moduleRequiresOf('window.__ModuleLoader__.load({id:`dsh-context`,factory:e=>{e("react"),e("react-dom")}})'), ['react', 'react-dom'])
    assert.deepEqual(staging.moduleRequiresOf('require("react")'), ['react'])
  })

  type MetaStylesheets = Record<string, { text(context: { asset(reference: string): string }): string }>
  interface StyleMeta {
    stylesheets?: MetaStylesheets
  }

  describe.skipIf(staging.artifactsMissing())('bundle smoke — the built lib/client.js', () => {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { pretendToBeVisual: true })
    const globals = globalThis as { window?: unknown; document?: unknown }

    let handoff: { id: string; factory: (require: (spec: string) => unknown) => unknown; meta?: () => StyleMeta } | null = null
    const state: {
      plugin?: { name: string; inject: string[]; apply(ctx: unknown): void }
      dicts: Map<string, Record<string, Record<string, string>>>
      slots: [string, { name?: string; order?: number; id?: string; label?: () => string; key?: string; inject?: (sessionId?: string) => unknown }][]
      sources: { trigger: string }[]
      disposers: (() => void)[]
    } = { dicts: new Map(), slots: [], sources: [], disposers: [] }

    const styleTags = (): HTMLElement[] => [...dom.window.document.head.querySelectorAll<HTMLElement>('style[data-plugin="dsh-context"]')]

    beforeAll(() => {
      globals.window = dom.window
      globals.document = dom.window.document

      const inert = (name: string) => {
        const C = (): null => null
        ;(C as { displayName?: string }).displayName = name
        return C
      }
      const moduleTable = (spec: string): unknown => {
        if (spec === 'react') return React
        if (spec === 'react/jsx-runtime') return jsxRuntime
        if (spec === 'react-dom') return ReactDOM
        if (spec === '@deepseek-ai/dsh-client-ui-primitives') return new Proxy({}, { get: (_t, key) => (typeof key === 'string' ? inert(key) : undefined) })
        throw new Error(`bundle required a non-platform module: ${spec}`)
      }

      ;(dom.window as unknown as { __ModuleLoader__: unknown }).__ModuleLoader__ = {
        load: (h: typeof handoff) => {
          handoff = h
        },
      }
      runInThisContext(readFileSync(join(staging.REPO, 'lib', 'client.js'), 'utf8'))
      assert.ok(handoff !== null, 'bundle must register through __ModuleLoader__.load')

      const removeFrom =
        <T>(list: T[]) =>
        (item: T) =>
        () => {
          const i = list.indexOf(item)
          if (i >= 0) list.splice(i, 1)
        }
      const ctx: Record<string, unknown> = {
        get(name: string) {
          if (name === 'inputTriggers')
            return {
              registerSource: (s: { trigger: string }) => {
                state.sources.push(s)
                return removeFrom(state.sources)(s)
              },
            }
          if (name === 'sessions') return { scope: () => {} }
        },
        inject(_deps: string[], cb: (c: unknown) => void) {
          cb(ctx)
        },
        effect(fn: () => (() => void) | void) {
          const d = typeof fn === 'function' ? fn() : undefined
          if (typeof d === 'function') state.disposers.push(d)
          return d
        },
        locale: {
          register: (ns: string, d: Record<string, Record<string, string>>) => {
            state.dicts.set(ns, d)
            return () => state.dicts.delete(ns)
          },
          bind: (ns: string) => (key: string, vars?: Record<string, string | number>) => {
            let s = state.dicts.get(ns)?.zh[key] ?? key
            if (vars) for (const k in vars) s = s.replace(`{${k}}`, String(vars[k]))
            return s
          },
        },
        slots: {
          inject: (_name: string, fn: () => unknown) => fn(),
          register: (opts: (typeof state.slots)[number][1]) => {
            state.slots.push([opts.name ?? '', opts])
            return () => {
              const i = state.slots.findIndex(entry => entry[1] === opts)
              if (i >= 0) state.slots.splice(i, 1)
            }
          },
        },
      }
      const plugin = handoff.factory(moduleTable) as NonNullable<typeof state.plugin>
      state.plugin = plugin
      plugin.apply(ctx)
    })

    test('handoff: the bundle registers as dsh-context with the factory closure', () => {
      assert.ok(handoff !== null, 'bundle must register through __ModuleLoader__.load')
      assert.equal(handoff.id, 'dsh-context', 'handoff id is the package name')
      assert.equal(state.plugin?.name, 'dsh-context')
      assert.deepEqual(state.plugin?.inject, ['slots', 'locale'])
    })

    test('CSS channel: plugin-owned style tags, one per sheet, minified', () => {
      assert.ok(styleTags().length > 1, 'plugin-owned <style data-plugin> tags injected at factory execution')
      const tagIds = styleTags().map(tag => tag.dataset.pluginCss)
      assert.ok(
        tagIds.every(id => typeof id === 'string' && id.startsWith('dsh-context/')),
        'official data-plugin-css tag ids',
      )
      assert.equal(new Set(tagIds).size, tagIds.length, 'one tag per stylesheet, no duplicate tag ids')
      const css = styleTags()
        .map(tag => tag.textContent)
        .join('\n')
      for (const marker of ['.lc-root', '.lc-br-elem-row', '.lc-stacked-seg', '.lc-bar-tip-on', '.lc-stat-tip', '.lc-occupied-box-on']) assert.ok(css.includes(marker), `styles carry ${marker}`)
      assert.ok(!css.includes('120ms ease'), 'lightningcss minified the sheet')
    })

    test('command lists chain their scrolling to the page', () => {
      const css = styleTags()
        .map(tag => tag.textContent)
        .join('\n')
      for (const selector of ['.lc-cmd-list', '.lc-cmd-progs-list']) {
        assert.ok(css.includes(`${selector}{`), `styles carry a ${selector} rule`)
        const contained = new RegExp(`${selector.replaceAll('.', '\\.')}[^{}]*\\{[^{}]*overscroll-behavior`)
        assert.ok(!contained.test(css), `${selector} does not contain its scrolling`)
      }
    })

    test('below-fold list rows keep their laid-out height, so a repaint cannot move the page anchor', () => {
      const css = styleTags()
        .map(tag => tag.textContent)
        .join('\n')
      const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => [match[1], match[2]] as const)
      for (const className of ['.lc-event', '.lc-fa-row', '.lc-cmd-row']) {
        const owner = new RegExp(`${className.replaceAll('.', '\\.')}(?![-\\w])`)
        const touching = rules.filter(([selector]) => owner.test(selector))
        assert.ok(
          touching.some(([, body]) => body.includes('display:flex')),
          `styles carry the ${className} row rule`,
        )
        for (const [selector, body] of touching) assert.ok(!body.includes('content-visibility'), `${selector.trim()} never skips its layout`)
      }
    })

    test('CSS metadata: meta.stylesheets carries the same minified CSS per src-relative path as fallback tags', () => {
      assert.ok(handoff?.meta !== undefined, 'registration exposes deferred meta')
      const stylesheets = handoff.meta().stylesheets ?? {}
      const entries = Object.entries(stylesheets)
      assert.equal(entries.length, styleTags().length, 'one metadata entry per plugin stylesheet')
      assert.ok(entries.length > 1)
      for (const [path, descriptor] of entries) {
        assert.ok(path.startsWith('src/client/styles/') && path.endsWith('.css'), `package-relative stylesheet path: ${path}`)
        const ownTag = styleTags().find(el => el.dataset.pluginCss === `dsh-context/${path}`)
        assert.ok(ownTag !== undefined, `fallback tag for ${path}`)
        assert.equal(descriptor.text({ asset: reference => reference }), ownTag.textContent, `meta CSS matches tag CSS for ${path}`)
      }
      assert.ok('src/client/styles/tailwind.css' in stylesheets, 'tailwind entry sheet is published')
    })

    test('registrations: bilingual dictionaries, seven slots, the /context trigger source', () => {
      const dicts = state.dicts.get('dsh-context')
      assert.ok(dicts !== undefined && Object.keys(dicts.zh).length > 0 && Object.keys(dicts.en).length > 0, 'bilingual dictionaries registered')
      assert.equal(state.slots.length, 7, 'view tabs + assistant action + Session panel section + input overlay + insight page and sidebar entry slots')
      assert.equal(state.slots[0]?.[0], 'conversation.view')
      assert.equal(state.slots[0]?.[1].order, 20)
      assert.equal(state.slots[0]?.[1].label?.(), '上下文', 'tab label localized')
      assert.equal(state.slots[1]?.[0], 'conversation.view')
      assert.equal(state.slots[1]?.[1].order, 30, 'the Fleet tab follows the Context tab')
      assert.equal(state.slots[1]?.[1].label?.(), '编队', 'fleet tab label localized')
      assert.equal(state.slots[2]?.[0], 'conversation.chat.assistant-actions')
      assert.equal(state.slots[2]?.[1].id, 'context-jump', 'jump action rides its own slot id')
      assert.equal(state.slots[3]?.[0], 'conversation.session.panel.section')
      assert.equal(state.slots[3]?.[1].id, 'dsh-context', 'the section uses the plugin id')
      assert.equal(state.slots[3]?.[1].order, 10, 'the section sits below Environment')
      assert.equal(state.slots[3]?.[1].label?.(), '上下文', 'section title localized')
      assert.equal(state.slots[4]?.[0], 'conversation.input.overlay')
      const overlayInject = state.slots[4]?.[1].inject
      const overlayHooks = overlayInject?.('s1') as { hooks: { contextModal: { getSnapshot: unknown } } } | undefined
      assert.equal(typeof overlayHooks?.hooks.contextModal.getSnapshot, 'function', 'overlay hooks carry the modal store')
      assert.equal(state.slots[5]?.[0], 'main', "the insight page rides the layout's keyed main seat")
      assert.equal(state.slots[5]?.[1].key, 'dsh-context', 'the page panel key is the plugin id')
      assert.equal(state.slots[6]?.[0], 'sidebar.panellist', 'the insight entry rides the sidebar panel list')
      assert.equal(state.slots[6]?.[1].id, 'dsh-context', 'the entry id addresses the main panel')
      assert.equal(state.slots[6]?.[1].label?.(), '上下文洞察', 'the entry label localized')
      assert.equal(state.sources.length, 1, '/context trigger source registered')
      assert.equal(state.sources[0]?.trigger, '/', 'trigger is the slash')
    })

    test('HMR safety: fiber dispose removes every registration; the style tags survive it', () => {
      for (const d of state.disposers) d()
      assert.equal(state.dicts.size, 0, 'dictionaries unregistered on dispose')
      assert.equal(state.sources.length, 0, 'trigger source removed on dispose')
      assert.ok(styleTags().length > 0, 'style tags survive fiber dispose (the HMR receiver claims them)')
    })
  })

  describe.skipIf(staging.artifactsMissing())('bundle CSS ownership across host generations', () => {
    function runHost(modulesFace: unknown, check: (dom: JSDOM, apply: () => void, metaStylesheets: MetaStylesheets) => void): void {
      const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { pretendToBeVisual: true })
      const globals = globalThis as { window?: unknown; document?: unknown }
      const prevWindow = globals.window
      const prevDocument = globals.document
      const disposers: (() => void)[] = []
      try {
        globals.window = dom.window
        globals.document = dom.window.document
        type Registration = { factory: (require: (spec: string) => unknown) => { apply(ctx: unknown): void }; meta?: () => StyleMeta }
        const box: { handoff: Registration | null } = { handoff: null }
        ;(dom.window as unknown as { __ModuleLoader__: unknown }).__ModuleLoader__ = {
          load: (h: Registration) => {
            box.handoff = h
          },
        }
        runInThisContext(readFileSync(join(staging.REPO, 'lib', 'client.js'), 'utf8'))
        assert.ok(box.handoff !== null)
        const loaded: Registration = box.handoff
        const moduleTable = (spec: string): unknown => {
          if (spec === 'react') return React
          if (spec === 'react/jsx-runtime') return jsxRuntime
          if (spec === 'react-dom') return ReactDOM
          if (spec === '@deepseek-ai/dsh-client-ui-primitives') return new Proxy({}, { get: () => () => null })
          throw new Error(`unexpected require: ${spec}`)
        }
        const plugin = loaded.factory(moduleTable)
        const ctx: Record<string, unknown> = {
          get(name: string) {
            if (name === 'modules') return modulesFace
            if (name === 'inputTriggers') return { registerSource: () => () => {} }
            if (name === 'sessions') return { scope: () => {} }
            return null
          },
          inject(_deps: string[], cb: (c: unknown) => void) {
            cb(ctx)
          },
          effect(fn: () => (() => void) | void) {
            const d = typeof fn === 'function' ? fn() : undefined
            if (typeof d === 'function') disposers.push(d)
            return d
          },
          locale: { register: () => () => {}, bind: () => (key: string) => key },
          slots: { inject: (_name: string, fn: () => unknown) => fn(), entries: () => [], register: () => () => {} },
        }
        plugin.apply(ctx)
        const metaStylesheets = loaded.meta?.().stylesheets ?? {}
        check(
          dom,
          () => {
            plugin.apply(ctx)
          },
          metaStylesheets,
        )
      } finally {
        for (const d of disposers) d()
        globals.window = prevWindow
        globals.document = prevDocument
      }
    }

    test('native DocumentStyles host: apply injects no style tags and defers every sheet to meta', () => {
      runHost({ subscribeModules: () => () => {}, activeRecords: () => [] }, (dom, _apply, metaStylesheets) => {
        assert.equal(dom.window.document.head.querySelectorAll('style').length, 0, 'no factory/apply-owned style tags on a DocumentStyles host')
        const sheets = Object.entries(metaStylesheets)
        assert.ok(sheets.length > 20, `expected all plugin stylesheets in meta, got ${sheets.length}`)
        for (const [path, descriptor] of sheets) {
          const text = descriptor.text({ asset: reference => reference })
          assert.ok(text.length > 0 && path.startsWith('src/client/styles/'), `non-empty CSS for ${path}`)
        }
      })
    })

    test('legacy 0.2.x host: apply installs data-plugin tags once per sheet and survives removeOwnedStyles-style HMR', () => {
      runHost(undefined, (dom, apply, metaStylesheets) => {
        const ownTags = (): HTMLStyleElement[] => [...dom.window.document.head.querySelectorAll<HTMLStyleElement>('style[data-plugin="dsh-context"]')]
        const initialCount = ownTags().length
        assert.ok(initialCount > 20)
        assert.ok(ownTags().every(tag => (tag.dataset.pluginCss ?? '').startsWith('dsh-context/')))
        assert.equal(Object.keys(metaStylesheets).length, initialCount, 'legacy build still ships meta ignored by the old loader')
        apply()
        assert.equal(ownTags().length, initialCount, 'repeated apply on a legacy host stays idempotent')
        for (const tag of ownTags()) tag.remove()
        assert.equal(ownTags().length, 0)
        apply()
        assert.equal(ownTags().length, initialCount, 'after loader removeOwnedStyles cleanup a fresh apply reinstalls every sheet')
      })
    })
  })

  describe.skipIf(staging.artifactsMissing())('published declarations', () => {
    test('types entry exists under files and every declaration import resolves without devDependencies', () => {
      const manifest = JSON.parse(readFileSync(join(staging.REPO, 'package.json'), 'utf8')) as {
        types?: string
        exports?: Record<string, string | { types?: string }>
        dependencies?: Record<string, string>
        peerDependencies?: Record<string, string>
        optionalDependencies?: Record<string, string>
        files?: string[]
      }
      const prodDeps = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})])
      const typesEntry = manifest.types ?? ''
      assert.ok(typesEntry !== '' && existsSync(join(staging.REPO, typesEntry)), `package types entry exists: ${typesEntry}`)
      const dot = manifest.exports?.['.']
      assert.equal(typeof dot === 'object' && dot !== null ? dot.types : undefined, `./${typesEntry}`, 'exports["."].types matches top-level types')
      assert.ok(
        (manifest.files ?? []).some(entry => typesEntry === entry || typesEntry.startsWith(`${entry}/`)),
        'types entry is inside published files',
      )

      const typesDir = join(staging.REPO, 'lib', 'types')
      const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]))
      const files = walk(typesDir).filter(file => file.endsWith('.d.ts'))
      assert.ok(files.length > 0)
      for (const file of files) {
        const text = readFileSync(file, 'utf8')
        for (const match of text.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
          const spec = match[1]
          if (isBuiltin(spec) || spec.startsWith('node:')) continue
          if (spec.startsWith('.')) {
            const resolved = resolvePath(dirname(file), spec)
            const candidates = resolved.endsWith('.js') ? [`${resolved.slice(0, -3)}.d.ts`] : [resolved, `${resolved}.d.ts`, join(resolved, 'index.d.ts')]
            assert.ok(
              candidates.some(candidate => existsSync(candidate)),
              `${file} resolves relative import ${spec}`,
            )
          } else {
            const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
            assert.ok(prodDeps.has(pkg), `${file} imports only production/peer dependency "${pkg}" (specifier ${spec})`)
          }
        }
        for (const match of text.matchAll(/\bdeclare\s+module\s+['"]([^'"]+)['"]/g)) {
          const target = match[1]
          if (target.startsWith('.')) continue
          const pkg = target.startsWith('@') ? target.split('/').slice(0, 2).join('/') : target.split('/')[0]
          assert.ok(prodDeps.has(pkg), `${file} augments only local or production/peer module "${target}"`)
        }
      }
    })
  })
})

describe('manifest', () => {
  const REPO = new URL('../..', import.meta.url)
  const read = (path: string): string => readFileSync(new URL(path, REPO), 'utf8')

  interface Manifest {
    engines: { dsh: string }
    peerDependencies: Record<string, string>
    devDependencies: Record<string, string>
    dsh: { compatibility: { dshReleases: Record<string, string> } }
  }
  const manifest = JSON.parse(read('package.json')) as Manifest
  const versions = BASELINES.map(baseline => baseline.version)
  const floorOf = (term: string): string => {
    const match = />=([^ ]+)/.exec(term.trim())
    if (match === null) throw new Error(`range term carries no floor: ${term}`)
    return match[1]
  }
  const floorsOf = (range: string): string[] => range.split('||').map(floorOf)
  const satisfies = (version: string, range: string): boolean => semver.satisfies(version, range, { includePrerelease: true })

  describe('supported-set lockstep', () => {
    test('dshReleases, baselines and the CI tag fetches name the same staged releases', () => {
      assert.deepEqual(manifest.dsh.compatibility.dshReleases, Object.fromEntries(versions.map(version => [`${version}+`, 'compatible'])))
      for (const artifact of ['.github/workflows/pr-checks.yml', '.github/workflows/release.yml']) {
        const tags = [...read(artifact).matchAll(/refs\/tags\/(dsh-v[0-9a-z.-]+)/gi)].map(match => match[1])
        assert.deepEqual([...new Set(tags)].sort(), BASELINES.map(baseline => baseline.tag).sort(), artifact)
      }
    })

    test('engines.dsh and the dsh peer floors admit every floor release and its line finals, and refuse the dropped 0.1.7 line', () => {
      const finals = versions.map(version => version.replace(/-(?:alpha|beta|rc)(?:\.\d+)?$/, ''))
      for (const range of [manifest.engines.dsh, ...['@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-session'].map(name => manifest.peerDependencies[name])]) {
        for (const version of [...versions, ...finals, '0.2.2-alpha.3', '0.3.0-alpha.1']) assert.ok(satisfies(version, range), `${version} inside ${range}`)
        for (const refused of ['0.1.7', '0.1.7-rc.2', '0.2.0-rc.1']) assert.equal(satisfies(refused, range), false, `${refused} outside ${range}`)
      }
    })

    test('the React peer admits each supported shell major', () => {
      for (const name of ['react', 'react-dom'] as const) {
        const range = manifest.peerDependencies[name]
        for (const version of ['18.3.1', '19.3.1']) assert.ok(satisfies(version, range), `${version} inside ${range}`)
        for (const refused of ['17.0.2', '20.0.0']) assert.equal(satisfies(refused, range), false, `${refused} outside ${range}`)
        assert.equal(satisfies('19.3.1', manifest.devDependencies[name]), false, `the ${name} test tree stays on 18`)
      }
    })

    test('the runtime floor is the lowest engines floor and the compiled dsh pins', () => {
      const floors = floorsOf(manifest.engines.dsh)
      const lowest = floors.reduce((min, floor) => (meetsBaseline(floor, min) ? min : floor))
      assert.equal(BASELINE_DSH_VERSION, lowest)
      for (const name of [
        '@deepseek-ai/dsh-client-store',
        '@deepseek-ai/dsh-client-ui-primitives',
        '@deepseek-ai/dsh-session',
        '@deepseek-ai/dsh-session-projection',
        '@deepseek-ai/dsh-util-code-language',
        '@deepseek-ai/dsh-util-workspace-path',
      ])
        assert.equal(manifest.devDependencies[name], lowest, `${name} is pinned to the floor surface`)
    })
  })
})
