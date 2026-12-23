import type { Translate } from './i18n'
import { ContextIcon, makeContextTabTitle } from './icon'
import type { ClientCtx, ContextViewProps, ShortcutsFace, SidebarCommandFace, SidebarTabsFace } from './services'

export const SIDEBAR_CONTEXT_ID = 'dsh-context'

export const SIDEBAR_CONTEXT_KIND = 'dsh-context'

export const CONTEXT_SHORTCUT_ID = 'dsh-context.open'

const GUIDE_ORDER = 20

function watchContextShortcut(ctx: ClientCtx, t: Translate): () => void {
  const fiber = ctx.inject(['shortcuts', 'sidebarRight'], raw => {
    try {
      const injected = raw as unknown as ClientCtx & { shortcuts?: ShortcutsFace | null; sidebarRight?: SidebarCommandFace | null }
      const shortcuts = injected.shortcuts
      const sidebar = injected.sidebarRight
      if (shortcuts === undefined || shortcuts === null || typeof shortcuts.register !== 'function') return
      if (sidebar === undefined || sidebar === null || typeof sidebar.commandTarget !== 'function' || typeof sidebar.openTabFromTarget !== 'function') return
      const off = shortcuts.register({
        id: CONTEXT_SHORTCUT_ID,
        label: () => t('shortcut.open'),
        aliases: ['context', 'open context', 'dsh-context'],
        defaults: {
          'desktop:windows': { code: 'KeyX', modifiers: ['primary', 'alt'] },
          'web:windows': { code: 'KeyX', modifiers: ['primary', 'alt'] },
          'desktop:macos': { code: 'KeyX', modifiers: ['primary', 'alt'] },
          'web:macos': { code: 'KeyX', modifiers: ['primary', 'alt'] },
        },
        regions: ['page', 'editable', 'terminal'],
        modals: [],
        resolve: ({ target: element }) => {
          let target: unknown
          try {
            target = sidebar.commandTarget(element)
          } catch {
            return { status: 'pass' }
          }
          if (target === undefined || target === null) return { status: 'pass' }
          return {
            status: 'handled',
            run: () => {
              try {
                sidebar.openTabFromTarget(SIDEBAR_CONTEXT_KIND, target)
              } catch {}
            },
          }
        },
      })
      if (typeof off !== 'function') return
      return () => {
        off()
      }
    } catch {}
  })
  const handle = fiber as { dispose?: () => unknown } | undefined
  return () => {
    void handle?.dispose?.()
  }
}

export function watchSidebarContextTab(ctx: ClientCtx, view: (props: ContextViewProps) => unknown, t: Translate, ns: string): () => void {
  const fiber = ctx.inject(['sidebarRightTabs'], raw => {
    const injected = raw as unknown as ClientCtx & { sidebarRightTabs?: SidebarTabsFace }
    const disposers: (() => void)[] = []
    const own = (result: unknown): void => {
      if (typeof result === 'function') disposers.push(result as () => void)
    }
    try {
      const tabs = injected.sidebarRightTabs
      if (tabs === undefined || typeof tabs.register !== 'function') return
      own(
        tabs.register({
          id: SIDEBAR_CONTEXT_ID,
          kind: SIDEBAR_CONTEXT_KIND,
          title: () => t('tab.context'),
          guide: [{ id: SIDEBAR_CONTEXT_ID, order: GUIDE_ORDER, title: () => t('tab.context'), description: () => t('sidebar.guideDescription'), icon: ContextIcon, commandId: CONTEXT_SHORTCUT_ID }],
        }),
      )
      own(
        injected.slots.inject('sidebar.right.pane.tab', () =>
          injected.slots.register({ name: 'sidebar.right.pane.tab', key: SIDEBAR_CONTEXT_ID, locale: ns }, (props: { sessionId?: string } & Record<string, unknown>) =>
            view({ ...props, host: 'sidebar' }),
          ),
        ),
      )
      own(injected.slots.inject('sidebar.right.pane.tab.title', () => injected.slots.register({ name: 'sidebar.right.pane.tab.title', key: SIDEBAR_CONTEXT_ID }, makeContextTabTitle(t))))
      own(watchContextShortcut(ctx, t))
    } catch {
      for (const dispose of disposers) dispose()
      return
    }
    return () => {
      for (const dispose of disposers) dispose()
    }
  })
  const handle = fiber as { dispose?: () => unknown } | undefined
  return () => {
    void handle?.dispose?.()
  }
}
