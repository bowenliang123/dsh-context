// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {createElement as h, type ReactElement} from 'react'
import {describe, test} from 'vitest'
import {resetTimelineDetailStores, useTimelineSource} from '../../src/client/timelineSource'
import {detailOf} from '../../src/client/timelineWire'
import {timelineOf} from '../../src/client/wire'
import {RESERVE_POLICY_CURRENT} from '../reservePolicyFixtures'
import {detail, slimHead, stubDetailFetch} from './helpers/detailFixtures'
import {mount, until} from './helpers/kit'
import './timelineSourceHarness'

const validPolicy = RESERVE_POLICY_CURRENT

const base = {current: {system: 1, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, tool: 0, total: 1}, requests: [], events: [], nodes: [], archive: [], droppedNodes: 0}

function forceSlow(rp: unknown): Record<string, unknown> {
  return {...base, reservePolicy: rp, unsupported: {current: 'bad'}}
}

describe('timelineOf reservePolicy wire decoding', () => {
  test('preserves a valid reservePolicy on both the fast and slow paths', () => {
    const fast = timelineOf({...base, reservePolicy: validPolicy})
    assert.deepEqual(fast?.reservePolicy, validPolicy)
    assert.equal(timelineOf({...base, reservePolicy: undefined})?.reservePolicy, undefined)

    const withTokens = {
      thresholdRatio: 0.9,
      headroomTokens: 32_768,
      deductOutput: false,
      retainGuardTailOnly: true,
      retainTail: false,
      maxTokens: 65_536,
      minSummaryTokens: 16_384,
      summaryProviderSet: false,
      retainTokens: 1_000,
      autoEnabled: false,
    }
    const fastTokens = timelineOf({...base, reservePolicy: withTokens})
    assert.deepEqual(fastTokens?.reservePolicy, withTokens)
    assert.deepEqual(timelineOf(forceSlow(withTokens))?.reservePolicy, withTokens)

    const slow = timelineOf(forceSlow(validPolicy))
    assert.deepEqual(slow?.reservePolicy, validPolicy)
  })

  test('drops malformed or hostile reservePolicy alone on fast and slow paths while keeping the timeline', () => {
    const badList: unknown[] = [
      null,
      42,
      [],
      'x',
      {...validPolicy, thresholdRatio: 0},
      {...validPolicy, thresholdRatio: Number.NaN},
      {...validPolicy, thresholdRatio: '0.9'},
      {...validPolicy, headroomTokens: -1},
      {...validPolicy, headroomTokens: 1.5},
      {...validPolicy, deductOutput: 'false'},
      {...validPolicy, retainGuardTailOnly: 1},
      {...validPolicy, retainTail: null},
      {...validPolicy, maxTokens: 0},
      {...validPolicy, maxTokens: 3.5},
      {...validPolicy, minSummaryTokens: 0},
      {...validPolicy, summaryProviderSet: 'no'},
      {...validPolicy, retainRatio: -0.1},
      {...validPolicy, retainRatio: Number.POSITIVE_INFINITY},
      {...validPolicy, retainTokens: -5},
      {...validPolicy, retainTokens: 2.5},
      {...validPolicy, autoEnabled: 'false'},
    ]
    for (const rp of badList) {
      const fast = timelineOf({...base, reservePolicy: rp})
      assert.ok(fast !== null)
      assert.equal(fast.reservePolicy, undefined, `fast rejects ${JSON.stringify(rp)}`)
      const slow = timelineOf(forceSlow(rp))
      assert.ok(slow !== null)
      assert.equal(slow.reservePolicy, undefined, `slow rejects ${JSON.stringify(rp)}`)
    }
  })

  test('detailOf keeps a valid head reservePolicy and drops a hostile one', () => {
    const good = detailOf({rev: 3, head: slimHead(3, {reservePolicy: validPolicy})})
    assert.deepEqual(good?.head?.reservePolicy, validPolicy)
    const bad = detailOf({rev: 3, head: slimHead(3, {reservePolicy: {...validPolicy, maxTokens: -1}})})
    assert.equal(bad?.head !== undefined && 'reservePolicy' in bad.head, false)
  })
})

function PolicyProbe(props: {value?: unknown; sessionId?: string}): ReactElement {
  const source = useTimelineSource({sessionId: props.sessionId ?? 's1', useProjection: (key: string) => (key === 'contextTimeline' ? props.value : undefined)})
  return h('span', {'data-k': 'th'}, String(source.data?.reservePolicy?.thresholdRatio ?? 'none'))
}

describe('useTimelineSource reservePolicy merge', () => {
  test('merges detail.head.reservePolicy over base and keeps base when detail omits it', async () => {
    resetTimelineDetailStores()
    stubDetailFetch(() => ({body: {ok: true, value: detail(1, {head: slimHead(1, {reservePolicy: validPolicy})})}}))
    const m1 = await mount(h(PolicyProbe, {sessionId: 's-merge-a', value: slimHead(1, {reservePolicy: {...validPolicy, thresholdRatio: 0.8}})}))
    try {
      await until(() => m1.container.querySelector('[data-k="th"]')?.textContent === '0.9', 'detail reservePolicy overrides base').catch((err: unknown) => {
        throw new Error(`${String(err)} dom=${m1.container.innerHTML}`)
      })
    } finally {
      await m1.unmount()
    }

    resetTimelineDetailStores()
    stubDetailFetch(() => ({body: {ok: true, value: detail(2, {head: slimHead(2)})}}))
    const m2 = await mount(h(PolicyProbe, {sessionId: 's-merge-b', value: slimHead(2, {reservePolicy: {...validPolicy, thresholdRatio: 0.77}})}))
    try {
      await until(() => m2.container.querySelector('[data-k="th"]')?.textContent === '0.77', 'base reservePolicy survives when detail omits it').catch((err: unknown) => {
        throw new Error(`${String(err)} dom=${m2.container.innerHTML}`)
      })
    } finally {
      await m2.unmount()
    }
  })
})
