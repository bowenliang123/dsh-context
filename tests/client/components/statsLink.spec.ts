// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { describe, test } from 'vitest'
import { timingKeyOfToken, tokenKeyOfTiming, useStatsCardHover, useStatsCardLink } from '../../../src/client/components/statsLink'
import { click, mount, query } from '../helpers/kit'

describe('stats link mapping', () => {
  test('maps the three strong pairs in each direction and nothing else', () => {
    assert.equal(timingKeyOfToken(null), null)
    assert.equal(timingKeyOfToken('thinking'), 'reasoning')
    assert.equal(timingKeyOfToken('answers'), 'text')
    assert.equal(timingKeyOfToken('toolCalls'), 'tools')
    assert.equal(timingKeyOfToken('tools'), null, 'token tool schemas are not tool runs')
    assert.equal(timingKeyOfToken('system'), null)
    assert.equal(tokenKeyOfTiming(null), null)
    assert.equal(tokenKeyOfTiming('reasoning'), 'thinking')
    assert.equal(tokenKeyOfTiming('text'), 'answers')
    assert.equal(tokenKeyOfTiming('tools'), 'toolCalls')
    assert.equal(tokenKeyOfTiming('toolarg'), null)
    assert.equal(tokenKeyOfTiming('ttft'), null)
  })
})

function Probe() {
  const link = useStatsCardLink()
  const nodes = [
    h('span', { 'data-k': 'token' }, link.tokenLink ?? '-'),
    h('span', { 'data-k': 'timing' }, link.timingLink ?? '-'),
    h(
      'button',
      {
        'data-k': 'token-on',
        onClick: () => {
          link.onTokenHover('thinking')
        },
      },
      'to',
    ),
    h(
      'button',
      {
        'data-k': 'token-unknown',
        onClick: () => {
          link.onTokenHover('tools')
        },
      },
      'tu',
    ),
    h(
      'button',
      {
        'data-k': 'token-off',
        onClick: () => {
          link.onTokenHover(null)
        },
      },
      'tx',
    ),
    h(
      'button',
      {
        'data-k': 'timing-on',
        onClick: () => {
          link.onTimingHover('text')
        },
      },
      'mo',
    ),
    h(
      'button',
      {
        'data-k': 'timing-unknown',
        onClick: () => {
          link.onTimingHover('ttft')
        },
      },
      'mu',
    ),
    h(
      'button',
      {
        'data-k': 'timing-off',
        onClick: () => {
          link.onTimingHover(null)
        },
      },
      'mx',
    ),
  ]
  return h('div', null, ...nodes)
}

describe('useStatsCardLink', () => {
  test('relays each side hover key to the other card and clears both on leave', async () => {
    const m = await mount(h(Probe, null))
    const textOf = (key: string): string => query(m.container, `[data-k="${key}"]`).textContent ?? ''
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', '-'])

    await click(query(m.container, '[data-k="token-on"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', 'reasoning'])
    await click(query(m.container, '[data-k="token-unknown"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', '-'])
    await click(query(m.container, '[data-k="token-off"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', '-'])

    await click(query(m.container, '[data-k="timing-on"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['answers', '-'])
    await click(query(m.container, '[data-k="token-off"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['answers', '-'], 'a clear from the other side keeps the live link')
    await click(query(m.container, '[data-k="timing-unknown"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', '-'])
    await click(query(m.container, '[data-k="timing-off"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', '-'])

    await click(query(m.container, '[data-k="token-on"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', 'reasoning'])
    await click(query(m.container, '[data-k="timing-off"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', 'reasoning'], 'a clear from the other side keeps the live link')
    await click(query(m.container, '[data-k="token-off"]'))
    assert.deepEqual([textOf('token'), textOf('timing')], ['-', '-'])
    await m.unmount()
  })
})

interface HoverProbeProps {
  linkKey?: string | null
  onLink?: (key: string | null) => void
}

function HoverProbe(props: HoverProbeProps) {
  const hover = useStatsCardHover(props.linkKey, props.onLink)
  const nodes = [
    h('span', { 'data-k': 'active' }, hover.activeKey ?? '-'),
    h(
      'button',
      {
        'data-k': 'local-on',
        onClick: () => {
          hover.onHoverKey('thinking')
        },
      },
      'lo',
    ),
    h(
      'button',
      {
        'data-k': 'local-off',
        onClick: () => {
          hover.onHoverKey(null)
        },
      },
      'lx',
    ),
    h(
      'button',
      {
        'data-k': 'pointer-on',
        onClick: () => {
          hover.onPointerHover('answers')
        },
      },
      'po',
    ),
    h(
      'button',
      {
        'data-k': 'pointer-off',
        onClick: () => {
          hover.onPointerHover(null)
        },
      },
      'px',
    ),
  ]
  return h('div', null, ...nodes)
}

describe('useStatsCardHover', () => {
  test('the incoming link wins until it clears, local focus stays local, and pointer hover relay is optional', async () => {
    const calls: (string | null)[] = []
    const onLink = (key: string | null): void => {
      calls.push(key)
    }
    const m = await mount(h(HoverProbe, { linkKey: 'reasoning', onLink }))
    const active = (): string => query(m.container, '[data-k="active"]').textContent ?? ''
    assert.equal(active(), 'reasoning')
    await click(query(m.container, '[data-k="local-on"]'))
    assert.equal(active(), 'reasoning')
    assert.deepEqual(calls, [])
    await m.update(h(HoverProbe, { linkKey: null, onLink }))
    assert.equal(active(), 'thinking')
    await click(query(m.container, '[data-k="pointer-on"]'))
    assert.equal(active(), 'answers')
    assert.deepEqual(calls, ['answers'])
    await click(query(m.container, '[data-k="pointer-off"]'))
    assert.equal(active(), '-')
    assert.deepEqual(calls, ['answers', null])
    await m.unmount()

    const inert = await mount(h(HoverProbe, null))
    await click(query(inert.container, '[data-k="pointer-on"]'))
    assert.equal(query(inert.container, '[data-k="active"]').textContent, 'answers')
    await click(query(inert.container, '[data-k="local-off"]'))
    assert.equal(query(inert.container, '[data-k="active"]').textContent, '-')
    await inert.unmount()
  })
})
