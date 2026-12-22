import type { Context } from '@deepseek-ai/cordis'
import { failure, mountPostRoute, readBody, reply } from './postRoute'
import { asRecord } from './record'

export const WATCH_ROUTE = '/api/dsh-context/watch'

export interface ShadowWatchFace {
  watch(id: string): void
}

export interface DetailWatchTargets {
  detail: ShadowWatchFace
  recent: ShadowWatchFace
}

export function watchDetailPresence(ctx: Context, targets: DetailWatchTargets): void {
  mountPostRoute({
    ctx,
    deps: ['connection'],
    path: WATCH_ROUTE,
    label: 'dsh-context: detail watch route',
    handler:
      () =>
      async (request: Request): Promise<Response> => {
        const read = await readBody(request)
        if (!read.ok) return read.response
        const body = asRecord(read.body)
        const sessionId = body?.sessionId
        const detail = body?.detail === true
        const recent = body?.recent === true
        if (typeof sessionId !== 'string' || sessionId === '' || (!detail && !recent)) return failure('dsh-context/bad-request', 'sessionId and a watch target are required')
        if (detail) targets.detail.watch(sessionId)
        if (recent) targets.recent.watch(sessionId)
        return reply({ ok: true, value: null })
      },
  })
}
