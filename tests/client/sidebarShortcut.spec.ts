// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { DICT_EN, DICT_ZH, type DictKey } from '../../src/client/i18n'
import { watchPlacement } from '../../src/client/placement'
import type { ShortcutCommandLike, SidebarTabDefinitionLike } from '../../src/client/services'
import { createContextSettings, type SettingsScopeLike } from '../../src/client/settings'
import { CONTEXT_SHORTCUT_ID, SIDEBAR_CONTEXT_KIND, watchSidebarContextTab } from '../../src/client/sidebar'
import { TestClientCtx, asClientCtx } from './helpers/harness'
import { makeTranslate } from './helpers/kit'

function tabsRegistry() {
  const rec = {
    definitions: [] as SidebarTabDefinitionLike[],
    disposed: 0,
    register(definition: SidebarTabDefinitionLike) {
      rec.definitions.push(definition)
      return () => {
        rec.disposed += 1
      }
    },
  }
  return rec
}

function shortcutService(options: { throwOnRegister?: boolean; nonFunctionDisposer?: boolean } = {}) {
  const state = { commands: [] as ShortcutCommandLike[], registerCalls: 0, offCalls: 0 }
  const service = {
    register(command: ShortcutCommandLike): () => void {
      state.registerCalls += 1
      if (options.throwOnRegister) throw new Error('Conflicting shortcut defaults')
      state.commands.push(command)
      if (options.nonFunctionDisposer) return undefined as unknown as () => void
      return () => {
        state.offCalls += 1
      }
    },
  }
  return { state, service }
}

function sidebarService() {
  const calls: { kind: string; target: unknown }[] = []
  const seenElements: (Element | null)[] = []
  let target: unknown = { tabId: 'tab-1', paneId: 'pane-1' }
  let failTarget = false
  let failOpen = false
  const service = {
    commandTarget(element: Element | null): unknown {
      seenElements.push(element)
      if (failTarget) throw new Error('stale screen')
      return target
    },
    openTabFromTarget(kind: string, next: unknown): void {
      if (failOpen) throw new Error('surface gone')
      calls.push({ kind, target: next })
    },
  }
  return {
    calls,
    seenElements,
    service,
    setTarget(next: unknown) {
      target = next
    },
    failCommandTarget() {
      failTarget = true
    },
    failOpenTab() {
      failOpen = true
    },
  }
}

function mountSidebar(ctx: TestClientCtx, t = makeTranslate('en')): () => void {
  return watchSidebarContextTab(asClientCtx(ctx), props => props, t, 'dsh-context')
}

function setupShortcut() {
  const ctx = new TestClientCtx()
  const tabs = tabsRegistry()
  const shortcuts = shortcutService()
  const sidebar = sidebarService()
  ctx.setService('sidebarRightTabs', tabs)
  ctx.setService('shortcuts', shortcuts.service)
  ctx.setService('sidebarRight', sidebar.service)
  return { ctx, tabs, shortcuts, sidebar }
}

function assertSidebarIntact(ctx: TestClientCtx, tabs: ReturnType<typeof tabsRegistry>): void {
  assert.equal(tabs.definitions.length, 1)
  assert.equal(tabs.disposed, 0, 'the sidebar type registration was not disposed')
  assert.equal(tabs.definitions[0].guide?.[0].commandId, CONTEXT_SHORTCUT_ID)
  assert.equal(ctx.slots.of('sidebar.right.pane.tab').length, 1)
  assert.equal(ctx.slots.of('sidebar.right.pane.tab.title').length, 1)
}

describe('sidebar shortcut — registration and command shape', () => {
  test('registers Win/Mac Web and Desktop defaults only with English aliases, links commandId, and localizes the label', () => {
    const tabs = tabsRegistry()
    const shortcuts = shortcutService()
    const sidebar = sidebarService()
    const ctx = new TestClientCtx({ locale: 'zh' })
    ctx.setService('sidebarRightTabs', tabs)
    ctx.setService('shortcuts', shortcuts.service)
    ctx.setService('sidebarRight', sidebar.service)
    let locale = 'zh'
    const t = (key: string): string => (locale === 'zh' ? DICT_ZH[key as DictKey] : DICT_EN[key as DictKey])
    mountSidebar(ctx, t)

    assertSidebarIntact(ctx, tabs)
    assert.equal(shortcuts.state.registerCalls, 1)
    const command = shortcuts.state.commands[0]
    assert.equal(command.id, CONTEXT_SHORTCUT_ID)
    assert.equal(command.label(), '打开上下文')
    locale = 'en'
    assert.equal(command.label(), 'Open context')

    assert.deepEqual(command.defaults, {
      'desktop:windows': { code: 'KeyX', modifiers: ['primary', 'alt'] },
      'web:windows': { code: 'KeyX', modifiers: ['primary', 'alt'] },
      'desktop:macos': { code: 'KeyX', modifiers: ['primary', 'alt'] },
      'web:macos': { code: 'KeyX', modifiers: ['primary', 'alt'] },
    })
    assert.deepEqual(command.regions, ['page', 'editable', 'terminal'])
    assert.deepEqual(command.modals, [])
    assert.deepEqual(command.aliases, ['context', 'open context', 'dsh-context'])
    ctx.dispose()
  })

  test('guide card mounts first with commandId even before shortcut services arrive, then shortcut arms once both faces exist', () => {
    const ctx = new TestClientCtx()
    const tabs = tabsRegistry()
    const shortcuts = shortcutService()
    const sidebar = sidebarService()
    ctx.setService('sidebarRightTabs', tabs)
    mountSidebar(ctx)

    assertSidebarIntact(ctx, tabs)
    assert.equal(shortcuts.state.registerCalls, 0)

    ctx.setService('sidebarRight', sidebar.service)
    assert.equal(shortcuts.state.registerCalls, 0, 'waits for shortcuts as well as sidebarRight')
    ctx.setService('shortcuts', shortcuts.service)
    assert.equal(shortcuts.state.registerCalls, 1)
    ctx.dispose()
    assert.equal(shortcuts.state.offCalls, 1)
  })
})

describe('sidebar shortcut — resolve and run behavior', () => {
  test('handled resolution runs openTabFromTarget with the context kind and captured target for the focused element', () => {
    const { ctx, shortcuts, sidebar } = setupShortcut()
    const target = { tabId: 'tab-focused', paneId: 'pane-2' }
    sidebar.setTarget(target)
    mountSidebar(ctx)

    const element = document.createElement('textarea')
    const resolution = shortcuts.state.commands[0].resolve({ target: element })
    assert.equal(resolution.status, 'handled')
    assert.deepEqual(sidebar.seenElements, [element], 'the live DOM target is passed to commandTarget at resolve time')
    assert.deepEqual(sidebar.calls, [], 'opening runs only inside run()')
    if (resolution.status === 'handled') resolution.run()
    assert.deepEqual(sidebar.calls, [{ kind: SIDEBAR_CONTEXT_KIND, target }])
    ctx.dispose()
  })

  test('no on-screen session surface (undefined or null target) passes the gesture through without opening', () => {
    const { ctx, shortcuts, sidebar } = setupShortcut()
    mountSidebar(ctx)
    const command = shortcuts.state.commands[0]

    for (const empty of [undefined, null]) {
      sidebar.setTarget(empty)
      assert.deepEqual(command.resolve({ target: null }), { status: 'pass' })
    }
    assert.deepEqual(sidebar.calls, [])
    ctx.dispose()
  })

  test('a throwing commandTarget passes the gesture through; a throwing openTabFromTarget is swallowed inside run', () => {
    const first = setupShortcut()
    first.sidebar.failCommandTarget()
    mountSidebar(first.ctx)
    assert.deepEqual(first.shortcuts.state.commands[0].resolve({ target: null }), { status: 'pass' })

    const second = setupShortcut()
    second.sidebar.failOpenTab()
    mountSidebar(second.ctx)
    const resolution = second.shortcuts.state.commands[0].resolve({ target: null })
    assert.equal(resolution.status, 'handled')
    assert.doesNotThrow(() => {
      if (resolution.status === 'handled') resolution.run()
    })
    first.ctx.dispose()
    second.ctx.dispose()
  })
})

describe('sidebar shortcut — optional seams, failures, and disposal', () => {
  test('absent or shapeless shortcuts faces keep the sidebar tab and seats intact without unwinding', () => {
    const withoutShortcuts = new TestClientCtx()
    const bareTabs = tabsRegistry()
    withoutShortcuts.setService('sidebarRightTabs', bareTabs)
    withoutShortcuts.setService('sidebarRight', sidebarService().service)
    assert.doesNotThrow(() => {
      mountSidebar(withoutShortcuts)
    })
    assertSidebarIntact(withoutShortcuts, bareTabs)
    withoutShortcuts.dispose()

    for (const face of [null, {}, 'shortcuts', 42, { register: 42 }]) {
      const ctx = new TestClientCtx()
      const tabs = tabsRegistry()
      ctx.setService('sidebarRightTabs', tabs)
      ctx.setService('sidebarRight', sidebarService().service)
      ctx.setService('shortcuts', face)
      assert.doesNotThrow(() => {
        mountSidebar(ctx)
      })
      assertSidebarIntact(ctx, tabs)
      assert.doesNotThrow(() => {
        ctx.dispose()
      })
    }
  })

  test('absent or shapeless sidebarRight faces leave the shortcut unregistered without disturbing the tab', () => {
    const withoutSidebar = new TestClientCtx()
    const bareTabs = tabsRegistry()
    const bareShortcuts = shortcutService()
    withoutSidebar.setService('sidebarRightTabs', bareTabs)
    withoutSidebar.setService('shortcuts', bareShortcuts.service)
    mountSidebar(withoutSidebar)
    assertSidebarIntact(withoutSidebar, bareTabs)
    assert.equal(bareShortcuts.state.registerCalls, 0)
    withoutSidebar.dispose()

    for (const face of [null, {}, { commandTarget: 1 }, { commandTarget: () => ({}) }, { openTabFromTarget: () => {} }]) {
      const ctx = new TestClientCtx()
      const tabs = tabsRegistry()
      const shortcuts = shortcutService()
      ctx.setService('sidebarRightTabs', tabs)
      ctx.setService('shortcuts', shortcuts.service)
      ctx.setService('sidebarRight', face)
      assert.doesNotThrow(() => {
        mountSidebar(ctx)
      })
      assertSidebarIntact(ctx, tabs)
      assert.equal(shortcuts.state.registerCalls, 0)
      assert.doesNotThrow(() => {
        ctx.dispose()
      })
      assert.equal(shortcuts.state.offCalls, 0)
    }
  })

  test('throwing getters on service properties never escape, latch the inner fiber, or unwind the sidebar tab', () => {
    const hostileShortcuts = {
      get register(): unknown {
        throw new Error('hostile register getter')
      },
    }
    const first = setupShortcut()
    first.ctx.setService('shortcuts', hostileShortcuts)
    assert.doesNotThrow(() => {
      mountSidebar(first.ctx)
    })
    assertSidebarIntact(first.ctx, first.tabs)
    first.ctx.dispose()

    const hostileSidebar = {
      get commandTarget(): unknown {
        throw new Error('hostile commandTarget getter')
      },
      openTabFromTarget: () => {},
    }
    const second = setupShortcut()
    second.ctx.setService('sidebarRight', hostileSidebar)
    assert.doesNotThrow(() => {
      mountSidebar(second.ctx)
    })
    assertSidebarIntact(second.ctx, second.tabs)
    assert.equal(second.shortcuts.state.registerCalls, 0)
    second.ctx.dispose()

    const third = setupShortcut()
    Object.defineProperty(third.ctx, 'shortcuts', {
      configurable: true,
      get() {
        throw new Error('hostile service getter')
      },
    })
    assert.doesNotThrow(() => {
      mountSidebar(third.ctx)
    })
    assertSidebarIntact(third.ctx, third.tabs)
    assert.equal(third.shortcuts.state.registerCalls, 0)
    third.ctx.dispose()
  })

  test('a throwing shortcuts.register (conflicting defaults) is isolated and never unwinds the sidebar tab', () => {
    const { ctx, tabs } = setupShortcut()
    ctx.setService('shortcuts', shortcutService({ throwOnRegister: true }).service)
    assert.doesNotThrow(() => {
      mountSidebar(ctx)
    })
    assertSidebarIntact(ctx, tabs)
    assert.doesNotThrow(() => {
      ctx.dispose()
    })
    assert.equal(tabs.disposed, 1)
    assert.deepEqual(ctx.slots.of('sidebar.right.pane.tab'), [])
  })

  test('a non-function disposer returned by register is tolerated on unload', () => {
    const ctx = new TestClientCtx()
    const shortcuts = shortcutService({ nonFunctionDisposer: true })
    ctx.setService('sidebarRightTabs', tabsRegistry())
    ctx.setService('shortcuts', shortcuts.service)
    ctx.setService('sidebarRight', sidebarService().service)
    const unmount = mountSidebar(ctx)
    assert.equal(shortcuts.state.registerCalls, 1)
    assert.doesNotThrow(() => {
      unmount()
    })
    assert.doesNotThrow(() => {
      ctx.dispose()
    })
  })

  test('calling the returned disposer unwinds tab, slots and shortcut idempotently', () => {
    const { ctx, tabs, shortcuts } = setupShortcut()
    const unmount = mountSidebar(ctx)

    assert.equal(shortcuts.state.registerCalls, 1)
    unmount()
    assert.equal(shortcuts.state.offCalls, 1)
    assert.equal(tabs.disposed, 1)
    assert.deepEqual(ctx.slots.of('sidebar.right.pane.tab'), [])
    unmount()
    ctx.dispose()
    assert.equal(shortcuts.state.offCalls, 1, 'no double dispose through repeated unload paths')
  })

  test('disposing while the inner shortcut inject is still pending cancels it so late services never register', () => {
    const ctx = new TestClientCtx()
    const shortcuts = shortcutService()
    ctx.setService('sidebarRightTabs', tabsRegistry())
    const unmount = mountSidebar(ctx)

    unmount()
    ctx.setService('shortcuts', shortcuts.service)
    ctx.setService('sidebarRight', sidebarService().service)
    assert.equal(shortcuts.state.registerCalls, 0, 'pending shortcut fiber was disposed before services arrived')
    ctx.dispose()
  })
})

describe('sidebar shortcut — placement lifecycle', () => {
  function scopeServing(placement: string): SettingsScopeLike & { emit(next: string): void } {
    let value = placement
    const listeners = new Set<() => void>()
    return {
      getSnapshot: () => ({ status: 'ready', value: { defaultPlacement: value }, writable: true }),
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      set: () => Promise.resolve(),
      emit(next) {
        value = next
        for (const listener of listeners) listener()
      },
    }
  }

  test('shortcut lives and dies with the sidebar surface across placement flips', () => {
    const { ctx, tabs, shortcuts } = setupShortcut()
    const settings = createContextSettings()
    const scope = scopeServing('all')
    settings.attach(scope)
    const t = makeTranslate('en')
    const stopPlacement = watchPlacement(settings, { tab: () => {}, sidebar: () => watchSidebarContextTab(asClientCtx(ctx), props => props, t, 'dsh-context') })

    assert.equal(shortcuts.state.registerCalls, 1)
    assert.equal(shortcuts.state.offCalls, 0)

    scope.emit('tab')
    assert.equal(shortcuts.state.offCalls, 1, 'switching to main-tab-only placement unregisters the shortcut')
    assert.equal(tabs.disposed, 1)

    scope.emit('sidebar')
    assert.equal(shortcuts.state.registerCalls, 2)
    assert.equal(shortcuts.state.offCalls, 1)

    scope.emit('hide')
    assert.equal(shortcuts.state.offCalls, 2)

    scope.emit('all')
    assert.equal(shortcuts.state.registerCalls, 3)
    stopPlacement()
    assert.equal(shortcuts.state.offCalls, 3)
    ctx.dispose()
    assert.equal(shortcuts.state.offCalls, 3)
  })
})
