// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h, useSyncExternalStore, type ReactElement} from 'react'
import {describe, test} from 'vitest'
import {conversationBySeqOf, conversationNodesOf, type UseChatLike} from '../../src/client/seats'
import {mount} from './helpers/kit'

describe('conversationNodesOf — ChatNodeStore reactivity contract', () => {
  test('a permanent store handle still notifies consumers when values() publishes a new array, and bails out on the same array', async () => {
    const n1 = {kind: 'assistant-step', data: {finalNode: {seq: 21, messageId: 'm-21'}, blocks: [{kind: 'text', text: 'one'}]}}
    const n2 = {kind: 'assistant-step', data: {finalNode: {seq: 22, messageId: 'm-22'}, blocks: [{kind: 'text', text: 'two'}]}}
    let raw: unknown[] = [n1]
    const permanentStore = {values: () => raw}
    const snapshot = {order: [], nodes: permanentStore}
    const listeners = new Set<() => void>()
    const useChat: UseChatLike = <T>(selector: (s: unknown) => T): T =>
      useSyncExternalStore(
        cb => {
          listeners.add(cb)
          return () => {
            listeners.delete(cb)
          }
        },
        () => selector(snapshot),
      )
    let lastSeen: readonly unknown[] | undefined
    function Probe(): ReactElement {
      const nodes = conversationNodesOf({useChat})
      lastSeen = nodes
      return h('span', null, `${nodes?.length ?? -1}:${nodes?.map(n => n.seq).join(',') ?? ''}`)
    }
    const m = await mount(h(Probe))
    assert.equal(m.container.textContent, '1:21')
    const firstMapped = lastSeen

    await act(async () => {
      raw = [n1, n2]
      for (const cb of [...listeners]) cb()
    })
    assert.equal(m.container.textContent, '2:21,22', 'selector returned new values() array so Object.is sees a change despite identical store handle')
    assert.notEqual(lastSeen, firstMapped)

    await act(async () => {
      for (const cb of [...listeners]) cb()
    })
    assert.equal(m.container.textContent, '2:21,22')
    assert.equal(lastSeen, conversationNodesOf({useChat: sel => sel(snapshot)}), 'mapped array memoized on values() reference')

    const storeVersionsBefore = lastSeen
    await act(async () => {
      await m.update(h(Probe))
    })
    assert.equal(lastSeen, storeVersionsBefore, 'parent re-render with unchanged values() array reuses cached mapping')

    await act(async () => {
      for (const cb of [...listeners]) cb()
    })
    await m.unmount()
    assert.equal(listeners.size, 0)
  })
})

describe('conversationBySeqOf', () => {
  test('skips null and undefined entries while keeping valid nodes', () => {
    const map = conversationBySeqOf([null, {kind: 'user', seq: 3}, undefined, {kind: 'user', seq: 7}])
    assert.deepEqual([...map.keys()], [3, 7])
  })
})
