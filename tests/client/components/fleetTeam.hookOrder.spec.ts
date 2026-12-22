// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { act, createElement as h, useMemo, useSyncExternalStore, type ReactElement } from 'react'
import { describe, test } from 'vitest'
import { teamOfProjection } from '../../../src/client/fleetTeam'
import type { SessionStandardProps } from '../../../src/client/services'
import { mount } from '../helpers/kit'

const TEAM = { enabled: true, tasks: [] }

function catalogOf(size: number) {
  return Array.from({ length: size - 1 }, (_, index) => ({ id: `w${index + 1}`, name: `worker-${index + 1}`, mode: 'continuable', createdAt: index + 1 }))
}

function projectionSeat(values: Record<string, unknown>) {
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  const notify = async (): Promise<void> => {
    await act(async () => {
      for (const listener of listeners) listener()
    })
  }
  return {
    useProjection: (key: string): unknown => useSyncExternalStore(subscribe, () => values[key]),
    async set(key: string, value: unknown): Promise<void> {
      values[key] = value
      await notify()
    },
    async clear(key: string): Promise<void> {
      Reflect.deleteProperty(values, key)
      await notify()
    },
  }
}

function Probe(props: SessionStandardProps): ReactElement {
  const team = teamOfProjection(props, 'root')
  const size = useMemo(() => team?.members.length ?? -1, [team])
  return h('span', { 'data-size': String(size) })
}

function sizeOf(container: HTMLElement): string | null {
  return container.querySelector('span')?.getAttribute('data-size') ?? null
}

describe('teamOfProjection hook order', () => {
  test('keeps the hook sequence when the team projection disappears', async () => {
    const seat = projectionSeat({ agentTeam: TEAM, subagentCatalog: catalogOf(64) })
    const m = await mount(h(Probe, { sessionId: 'root', useProjection: seat.useProjection }))
    assert.equal(sizeOf(m.container), '64')
    await seat.clear('agentTeam')
    assert.equal(sizeOf(m.container), '-1')
    await m.unmount()
  })

  test('keeps the hook sequence when the team projection arrives', async () => {
    const seat = projectionSeat({ subagentCatalog: catalogOf(64) })
    const m = await mount(h(Probe, { sessionId: 'root', useProjection: seat.useProjection }))
    assert.equal(sizeOf(m.container), '-1')
    await seat.set('agentTeam', TEAM)
    assert.equal(sizeOf(m.container), '64')
    await seat.set('subagentCatalog', catalogOf(65))
    assert.equal(sizeOf(m.container), '65')
    await m.unmount()
  })
})
