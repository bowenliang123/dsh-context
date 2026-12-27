import {ContextIcon} from './icon'
import {modalStoreOf} from './modalStore'
import type {ClientCtx, InputTriggersFace, SessionsFace, TokenSpan} from './services'
import type {ViewKit} from './viewkit'

const COMMAND = 'context'
const LINE = `/${COMMAND}`

type ConsumeGuard = {kind: 'span'; span: TokenSpan} | {kind: 'bare-token'; token: string}

function consumeToken(ctx: ClientCtx, sessionId: string, guard: ConsumeGuard): void {
  const scope = (ctx.get('sessions') as SessionsFace | undefined)?.scope(sessionId)
  if (scope !== undefined) scope.bail(scope, 'slash/input-consume-token', {guard})
}

export function registerContextCommand(ctx: ClientCtx, kit: ViewKit): void {
  ctx.inject(['inputTriggers'], ictx => {
    const inputTriggers = (ictx as ClientCtx).get('inputTriggers') as InputTriggersFace | undefined
    if (inputTriggers === undefined || typeof inputTriggers.registerSource !== 'function') return
    ictx.effect(
      () =>
        inputTriggers.registerSource({
          trigger: '/',
          name: COMMAND,
          order: 1,
          candidates: (_session, req) => {
            if (req.position !== 'leading') return Promise.resolve([])
            const query = req.query.trim().toLowerCase()
            if (query !== '' && !COMMAND.startsWith(query)) return Promise.resolve([])
            return Promise.resolve([{name: COMMAND, label: kit.t('cmd.label'), icon: ContextIcon, section: kit.t('cmd.section'), description: kit.t('cmd.desc')}])
          },
          onPick: pick => {
            consumeToken(ctx, pick.session.sessionId, {kind: 'span', span: pick.span})
            modalStoreOf(pick.session.sessionId).set(true)
            return 'handled'
          },
          matchEnter: (session, line) => {
            if (line !== LINE) return Promise.resolve(undefined)
            consumeToken(ctx, session.sessionId, {kind: 'bare-token', token: LINE})
            modalStoreOf(session.sessionId).set(true)
            return Promise.resolve<'handled'>('handled')
          },
        }),
      'dsh-context: /context command',
    )
  })
}
