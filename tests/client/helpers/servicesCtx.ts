import type { ClientCtx } from '../../../src/client/services'

export const ctxWith = (services: Record<string, unknown>): ClientCtx => ({ get: (name: string) => services[name] }) as unknown as ClientCtx
