// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { createElement as h } from 'react'
import { describe, test } from 'vitest'
import { canOpenPathsOf, openPathVia, watchDesktopFiles, watchRemoteChild, type ClientCtx } from '../../src/client/services'
import { usePathPreview } from '../../src/client/useFileOpener'
import { asClientCtx, TestClientCtx } from './helpers/harness'
import { mount } from './helpers/kit'

describe('canOpenPathsOf / openPathVia', () => {
  const OK = (): Promise<unknown> => Promise.resolve({ ok: true, value: true })
  const GUARD = 'cannot get property "remote.desktopFiles" without inject'
  const withConn = (connection: unknown): TestClientCtx => {
    const ctx = new TestClientCtx()
    ctx.setService('connection', connection)
    return ctx
  }
  const legacyConn = (routes: Record<string, () => unknown>): Record<string, unknown> => ({
    isLoopback: true,
    rpc: { call: (_channel: string, endpoint: string) => Promise.resolve(routes[endpoint]?.()) },
  })
  const setFace = (ctx: TestClientCtx, face: unknown): void => {
    ctx.setService('remote', face === undefined ? {} : { desktopFiles: face })
    ctx.setService('remote.desktopFiles', face ?? {})
  }
  const captured = (face: unknown, connection: unknown = { isLoopback: true }): TestClientCtx => {
    const ctx = new TestClientCtx()
    ctx.setService('connection', connection)
    setFace(ctx, face)
    watchDesktopFiles(asClientCtx(ctx))
    return ctx
  }

  test('the legacy capability RPC stays loopback-gated and resolves false on hostile transports', async () => {
    const okConn = legacyConn({ 'session/canOpenWorkspacePath': () => ({ ok: true, value: true }) })
    assert.equal(await canOpenPathsOf(asClientCtx(withConn(okConn))), true)
    assert.equal(await canOpenPathsOf(asClientCtx(withConn(legacyConn({ 'session/canOpenWorkspacePath': () => ({ ok: true, value: false }) })))), false)
    assert.equal(await canOpenPathsOf(asClientCtx(withConn(legacyConn({ 'session/canOpenWorkspacePath': () => ({ ok: false }) })))), false)
    assert.equal(await canOpenPathsOf(asClientCtx(withConn(legacyConn({ 'session/canOpenWorkspacePath': () => 'garbage' })))), false)
    assert.equal(await canOpenPathsOf(asClientCtx(withConn({ isLoopback: false, rpc: okConn.rpc }))), false)
    assert.equal(await canOpenPathsOf(asClientCtx(new TestClientCtx())), false)
    const throwProp = (): never => {
      throw new Error('boom')
    }
    assert.equal(await canOpenPathsOf({ get: throwProp } as unknown as ClientCtx), false)
    assert.equal(
      await canOpenPathsOf(
        asClientCtx(
          withConn({
            isLoopback: true,
            rpc: {
              get call(): unknown {
                return throwProp()
              },
            },
          }),
        ),
      ),
      false,
    )
    assert.equal(
      await canOpenPathsOf(
        asClientCtx(
          withConn({
            get isLoopback(): boolean {
              return throwProp()
            },
            rpc: okConn.rpc,
          }),
        ),
      ),
      false,
    )
    assert.equal(await canOpenPathsOf(asClientCtx(withConn({ isLoopback: true, rpc: { call: 7 } }))), false)
    assert.equal(await canOpenPathsOf(asClientCtx(withConn({ isLoopback: true, rpc: { call: () => Promise.reject(new Error('offline')) } }))), false)
  })

  test('the legacy opener is fire-and-forget: it forwards the path and swallows failures', () => {
    const open = openPathVia(asClientCtx(withConn({ rpc: { call: () => Promise.reject(new Error('no desktop')) } })))
    assert.ok(open !== undefined)
    open('/repo/a.ts')
    const syncThrow = openPathVia(
      asClientCtx(
        withConn({
          rpc: {
            call: () => {
              throw new Error('sync')
            },
          },
        }),
      ),
    )
    syncThrow!('/repo/a.ts')
    const calls: { channel: string; endpoint: string; payload: unknown }[] = []
    const forwarding = openPathVia(
      asClientCtx(
        withConn({
          rpc: {
            call: (channel: string, endpoint: string, payload: unknown) => {
              calls.push({ channel, endpoint, payload })
              return Promise.resolve({ ok: true, value: { opened: true } })
            },
          },
        }),
      ),
    )
    forwarding!('/repo/a.ts')
    assert.deepEqual(calls, [{ channel: '/api', endpoint: 'session/openWorkspacePath', payload: { args: { request: { path: '/repo/a.ts' } } } }])
    assert.equal(openPathVia(asClientCtx(new TestClientCtx())), undefined, 'no connection = no opener')
  })

  test('the captured desktopFiles remote answers on the staged line without touching the retired session RPC', async () => {
    const answers: [unknown, boolean][] = [
      [() => Promise.resolve({ ok: true, value: true }), true],
      [() => Promise.resolve({ ok: true, value: false }), false],
      [() => Promise.resolve({ ok: false }), false],
      [() => Promise.resolve('garbage'), false],
      [() => Promise.reject(new Error('offline')), false],
      [
        () => {
          throw new Error('sync')
        },
        false,
      ],
    ]
    for (const [canOpen, expected] of answers) {
      const ctx = captured({ canOpen, open: () => Promise.resolve({ ok: true, value: { opened: true } }) })
      assert.equal(await canOpenPathsOf(asClientCtx(ctx)), expected)
      ctx.dispose()
    }
    const gated = captured({ canOpen: OK, open: () => Promise.resolve({ ok: true }) }, { isLoopback: false })
    assert.equal(await canOpenPathsOf(asClientCtx(gated)), false, 'the loopback fact gates the remote too')
    gated.dispose()
    for (const face of [undefined, { open: () => Promise.resolve({ ok: true }) }, { canOpen: OK }] as const) {
      const ctx = withConn(legacyConn({ 'session/canOpenWorkspacePath': () => ({ ok: true, value: true }) }))
      setFace(ctx, face)
      watchDesktopFiles(asClientCtx(ctx))
      assert.equal(await canOpenPathsOf(asClientCtx(ctx)), true, 'a partial or absent face falls back to the legacy RPC')
      ctx.dispose()
    }
    const hostile = new TestClientCtx()
    hostile.setService('connection', legacyConn({ 'session/canOpenWorkspacePath': () => ({ ok: true, value: true }) }))
    hostile.setService('remote', {
      get desktopFiles(): never {
        throw new Error(GUARD)
      },
    })
    hostile.setService('remote.desktopFiles', {
      get canOpen(): never {
        throw new Error(GUARD)
      },
    })
    watchDesktopFiles(asClientCtx(hostile))
    assert.equal(await canOpenPathsOf(asClientCtx(hostile)), true, 'a hostile face leaves the capture unset, so the legacy RPC answers')
    hostile.dispose()
    const seated = new TestClientCtx()
    let legacyCalls = 0
    seated.setService('connection', {
      isLoopback: true,
      rpc: {
        call: () => {
          legacyCalls += 1
          return Promise.resolve({ ok: true, value: true })
        },
      },
    })
    setFace(seated, { canOpen: OK, open: () => Promise.resolve({ ok: true }) })
    watchDesktopFiles(asClientCtx(seated))
    assert.equal(await canOpenPathsOf(asClientCtx(seated)), true)
    assert.equal(legacyCalls, 0, 'the remote answers, so the retired endpoint is never requested')
    seated.dispose()
    assert.equal(await canOpenPathsOf(asClientCtx(seated)), true, 'the disposed capture falls back to the legacy RPC')
    assert.equal(legacyCalls, 1)
  })

  test('the colon store key and internal/service lifecycle resolve and clear the desktopFiles capture', async () => {
    const ctx = withConn(legacyConn({ 'session/canOpenWorkspacePath': () => ({ ok: true, value: true }) }))
    ctx.setService('remote', {})
    watchDesktopFiles(asClientCtx(ctx))
    assert.equal(await canOpenPathsOf(asClientCtx(ctx)), true)
    ctx.setService('remote:desktopFiles', { canOpen: () => Promise.resolve({ ok: true, value: false }), open: () => Promise.resolve({ ok: true }) })
    assert.equal(await canOpenPathsOf(asClientCtx(ctx)), false, 'the colon store face answers after internal/service')
    ctx.removeService('remote:desktopFiles')
    assert.equal(await canOpenPathsOf(asClientCtx(ctx)), true, 'removing the colon face falls back to the legacy RPC')
    ctx.dispose()
  })

  test('watchRemoteChild contains publisher failures, filters unrelated service names, and unsubscribes on dispose', () => {
    const ctx = new TestClientCtx()
    ctx.setService('remote', {})
    const seen: unknown[] = []
    watchRemoteChild(asClientCtx(ctx), 'session', face => {
      seen.push(face)
      if (face !== undefined) throw new Error('publisher boom')
    })
    assert.deepEqual(seen, [undefined])
    assert.doesNotThrow(() => {
      ctx.setService('remote:session', { page: () => {} })
    })
    assert.equal(seen.length, 2, 'throwing publisher did not escape into setService')
    ctx.setService('unrelated.service', 1)
    assert.equal(seen.length, 2, 'unrelated service events are ignored')
    ctx.dispose()
    assert.equal(seen.length, 3)
    assert.equal(seen[seen.length - 1], undefined)
  })

  test('openPathVia hands the path to the captured desktopFiles remote and keeps the legacy RPC for older lines', () => {
    const opens: unknown[] = []
    const forwarding = captured({
      canOpen: OK,
      open: (request: { path: string }) => {
        opens.push(request)
        return Promise.reject(new Error('no desktop'))
      },
    })
    openPathVia(asClientCtx(forwarding))!('/repo/a.ts')
    assert.deepEqual(opens, [{ path: '/repo/a.ts' }])
    forwarding.dispose()
    for (const open of [
      () => null,
      () => ({ opened: false }),
      () => true,
      () => {
        throw new Error('sync')
      },
    ]) {
      const ctx = captured({ canOpen: OK, open })
      openPathVia(asClientCtx(ctx))!('/repo/a.ts')
      ctx.dispose()
    }
    const openless = captured({ canOpen: OK })
    assert.equal(openPathVia(asClientCtx(openless)), undefined, 'a face without open offers no opener')
    openless.dispose()
    const calls: { channel: string; endpoint: string; payload: unknown }[] = []
    const legacy = withConn({
      rpc: {
        call: (channel: string, endpoint: string, payload: unknown) => {
          calls.push({ channel, endpoint, payload })
          return Promise.resolve({ ok: true, value: { opened: true } })
        },
      },
    })
    openPathVia(asClientCtx(legacy))!('/repo/a.ts')
    assert.deepEqual(calls, [{ channel: '/api', endpoint: 'session/openWorkspacePath', payload: { args: { request: { path: '/repo/a.ts' } } } }])
  })
})

describe('usePathPreview', () => {
  function Probe(props: { ctx: ClientCtx; sessionId: string | undefined; workspace: string | undefined; onValue: (open: ((path: string) => boolean) | undefined) => void }): null {
    props.onValue(usePathPreview(props.ctx, props.sessionId, props.workspace))
    return null
  }

  async function readHook(ctx: ClientCtx, sessionId: string | undefined, workspace: string | undefined): Promise<((path: string) => boolean) | undefined> {
    let open: ((path: string) => boolean) | undefined
    const m = await mount(h(Probe, { ctx, sessionId, workspace, onValue: v => (open = v) }))
    await m.unmount()
    return open
  }

  test('offers an opener only with a sidebarRight resource face and non-empty session id', async () => {
    const face = { openResource: () => {} }
    assert.equal(await readHook({ get: () => {} } as unknown as ClientCtx, 's1', '/repo'), undefined)
    assert.equal(await readHook({ get: () => ({}) } as unknown as ClientCtx, 's1', '/repo'), undefined)
    assert.equal(await readHook({ get: () => face } as unknown as ClientCtx, undefined, '/repo'), undefined)
    assert.equal(await readHook({ get: () => face } as unknown as ClientCtx, '', '/repo'), undefined)
  })

  test('builds a session-scoped file address for absolute SKILL.md paths inside or outside the workspace and reports failures quietly', async () => {
    const addresses: string[] = []
    const ctx = {
      get: () => ({
        openResource: (address: string) => {
          addresses.push(address)
        },
      }),
    } as unknown as ClientCtx
    const open = await readHook(ctx, 's1', '/repo')
    assert.ok(open !== undefined)
    const abs = 'C:\\Users\\Administrator\\.agents\\skills\\dsh-doc\\SKILL.md'
    assert.equal(open(abs), true)
    assert.equal(addresses.length, 1)
    assert.deepEqual(parseFileAddress(addresses[0]), { scope: 'session', sessionId: 's1', path: 'C:/Users/Administrator/.agents/skills/dsh-doc/SKILL.md' })
    assert.equal(open('\uD800'), false, 'an unencodable path degrades to false')

    const throwing = {
      get: () => ({
        openResource: () => {
          throw new Error('unsupported')
        },
      }),
    } as unknown as ClientCtx
    const openFail = await readHook(throwing, 's1', '/repo')
    assert.ok(openFail !== undefined)
    assert.equal(openFail('/skills/a/SKILL.md'), false)
  })
})
