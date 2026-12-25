// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import type { CommsRow, FleetDelegationRow } from '../../src/client/fleetDetail'
import type { IncrementRequest } from '../../src/client/fleetSeries'
import { agentUsageOf, buildPulseIncrement, compactSpanOf, elapsedLabel, flagEventPartiesOf, incrementTicksOf } from '../../src/client/pulseIncrementModel'

const request = (time: number, total: number): IncrementRequest => ({ time, total })

const delegation = (key: string, to: string, time: number): FleetDelegationRow => ({ key, from: 'root', to, time, seq: 1, mode: 'one-shot' })

const settled = (key: string, from: string, time: number): CommsRow => ({ key, to: 'root', from, time, seq: 1, kind: 'settled', text: 'done' })

describe('pulseIncrementModel', () => {
  test('labels and ticks adapt to the session span', () => {
    assert.equal(elapsedLabel(0), '0:00')
    assert.equal(elapsedLabel(61), '1:01')
    assert.deepEqual(incrementTicksOf(0), [])
    assert.deepEqual(incrementTicksOf(1), [0, 1])
    assert.deepEqual(incrementTicksOf(5), [0, 5])
    assert.deepEqual(incrementTicksOf(6), [0, 6])
    assert.deepEqual(incrementTicksOf(23), [0, 5, 10, 15, 20, 23])
    assert.deepEqual(incrementTicksOf(26), [0, 5, 10, 15, 20, 26])
    assert.deepEqual(incrementTicksOf(58), [0, 10, 20, 30, 40, 50, 58])
    assert.deepEqual(incrementTicksOf(81), [0, 15, 30, 45, 60, 75, 81])
    assert.deepEqual(incrementTicksOf(161), [0, 30, 60, 90, 120, 150, 161])
    assert.deepEqual(incrementTicksOf(6365), [0, 1440, 2880, 4320, 5760, 6365])
    assert.equal(incrementTicksOf(400000).length, 9)
    assert.equal(compactSpanOf(5), '5m')
    assert.equal(compactSpanOf(60), '1h')
    assert.equal(compactSpanOf(61), '1h1m')
    assert.equal(compactSpanOf(1440), '1d')
    assert.equal(compactSpanOf(1500), '1d 1h')
    assert.equal(compactSpanOf(6365), '4d 10h')
  })

  test('returns null without a current-agent series', () => {
    assert.equal(buildPulseIncrement({ currentId: 'root', series: new Map(), delegations: [], comms: [] }), null)
    assert.equal(buildPulseIncrement({ currentId: 'root', series: new Map([['root', []]]), delegations: [], comms: [] }), null)
    assert.equal(buildPulseIncrement({ currentId: 'root', series: new Map([['kid', [request(0, 1)]]]), delegations: [], comms: [] }), null)
    assert.equal(
      buildPulseIncrement({
        currentId: 'root',
        series: new Map([
          ['root', []],
          ['kid', [request(0, 1)]],
        ]),
        delegations: [],
        comms: [],
      }),
      null,
    )
  })

  test('buckets natural-time increments, keeps stacked totals, waves, and team flags', () => {
    const series = new Map<string, readonly IncrementRequest[]>([
      ['root', [request(0, 10), request(60_000, 25), request(120_000, 20)]],
      ['p1', [request(60_000, 6), request(240_000, 14)]],
      ['p2', [request(60_000, 4)]],
      ['p3', [request(180_000, 9)]],
    ])
    const delegations = [
      delegation('d1', 'p1', 120_000),
      delegation('d2', 'p1', 60_000),
      delegation('d3', 'p2', 70_000),
      delegation('d4', 'p3', 180_000),
      delegation('d5', 'p3', 240_000),
      delegation('d6', 'ghost', 60_000),
      delegation('d7', 'p2', -60_000),
      delegation('d8', 'p1', 600_000),
    ]
    const comms: CommsRow[] = [
      { ...settled('r1', 'p1', 240_000), text: 'done' },
      { ...settled('r2', 'p2', 180_000), text: 'done' },
      settled('r3', 'p3', 600_000),
      settled('r4', 'ghost', 180_000),
      { ...settled('r5', 'p1', 60_000), kind: 'relay' as const },
      { key: 'r6', to: 'root', seq: 7, time: 60_000, kind: 'settled', text: 'orphan' },
    ]
    const model = buildPulseIncrement({ currentId: 'root', series, delegations, comms })
    assert.ok(model !== null)
    assert.equal(model.activeAxis, false)
    assert.equal(model.bucketCount, 5)
    assert.equal(model.windowEndLabel, '0:05')
    assert.deepEqual(model.tickOffsets, [0, 5])
    assert.equal(model.current.id, 'root')
    assert.deepEqual(model.current.values, [10, 15, 0, 0, 0])
    assert.equal(model.current.total, 25)
    assert.equal(model.current.stepsCount, 3)
    assert.equal(model.current.peak, 15)
    assert.equal(model.current.firstIdx, 0)
    assert.equal(model.current.lastIdx, 2)
    assert.deepEqual(
      model.others.map(agent => agent.id),
      ['p1', 'p2', 'p3'],
    )
    const p1 = model.others.find(agent => agent.id === 'p1')!
    assert.deepEqual(p1.values, [0, 6, 0, 0, 8])
    assert.equal(p1.total, 14)
    assert.equal(p1.stepsCount, 2)
    assert.equal(p1.peak, 8)
    assert.deepEqual(model.minuteTotals, [0, 10, 0, 9, 8])
    assert.equal(model.currentMax, 15)
    assert.equal(model.otherMax, 10)
    assert.equal(model.currentTotal, 25)
    assert.equal(model.otherTotal, 27)
    assert.equal(model.totalSteps, 7)
    assert.deepEqual(
      model.waves.map(wave => ({ id: wave.id, index: wave.index, startIdx: wave.startIdx, endIdx: wave.endIdx, agentIds: wave.agentIds })),
      [
        { id: 'w1', index: 1, startIdx: 1, endIdx: 4, agentIds: ['p1', 'p2'] },
        { id: 'w2', index: 2, startIdx: 3, endIdx: 3, agentIds: ['p3'] },
      ],
    )
    assert.deepEqual(model.waves[0].startLabel, '0:01')
    assert.equal(model.waves[0].endLabel, '0:05')
    assert.equal(model.waves[1].startLabel, '0:03')
    assert.equal(model.waves[1].endLabel, '0:04')
    assert.deepEqual(
      model.flags.map(flag => ({ bucket: flag.bucket, events: flag.events.map(event => `${event.kind}:${event.agentId}`) })),
      [
        { bucket: 1, events: ['delegation:p1', 'delegation:p2'] },
        { bucket: 2, events: ['delegation:p1'] },
        { bucket: 3, events: ['delegation:p3', 'report:p2'] },
        { bucket: 4, events: ['delegation:p3', 'report:p1'] },
      ],
    )
    assert.equal(model.flags[0].events[0].key, 'd2')
    assert.equal(model.flags[0].events[0].kind === 'delegation' ? model.flags[0].events[0].delegation.to : '', 'p1')
    const report = model.flags[2].events[1]
    assert.equal(report.kind === 'report' ? report.row.from : '', 'p2')
  })

  test('an undelegated agent set still forms waves when first activity differs', () => {
    const series = new Map<string, readonly IncrementRequest[]>([
      ['root', [request(0, 1)]],
      ['p1', [request(60_000, 2)]],
      ['p2', [request(180_000, 3)]],
    ])
    const model = buildPulseIncrement({ currentId: 'root', series, delegations: [], comms: [] })
    assert.ok(model !== null)
    assert.deepEqual(
      model.waves.map(wave => wave.agentIds),
      [['p1'], ['p2']],
    )
    assert.equal(model.waves[0].startIdx, 1)
    assert.equal(model.waves[1].startIdx, 3)
    assert.deepEqual(model.flags, [])
  })

  test('a single cohort produces no wave bands', () => {
    const series = new Map<string, readonly IncrementRequest[]>([
      ['root', [request(0, 1)]],
      ['p1', [request(60_000, 2)]],
      ['p2', [request(60_000, 3)]],
    ])
    const model = buildPulseIncrement({ currentId: 'root', series, delegations: [delegation('d1', 'p1', 60_000), delegation('d2', 'p2', 60_000)], comms: [] })
    assert.ok(model !== null)
    assert.deepEqual(model.waves, [])
    assert.deepEqual(
      model.flags.map(flag => flag.bucket),
      [1],
    )
  })

  test('very long windows aggregate buckets to keep the chart bounded', () => {
    const last = 20_000 * 60_000
    const model = buildPulseIncrement({
      currentId: 'root',
      series: new Map<string, readonly IncrementRequest[]>([
        ['root', [request(0, 1), request(last, 2)]],
        ['p1', [request(last, 5)]],
      ]),
      delegations: [delegation('d1', 'p1', last)],
      comms: [],
    })
    assert.ok(model !== null)
    assert.equal(model.bucketSize, 2)
    assert.equal(model.bucketCount, 10_001)
    assert.equal(model.bucketLabels[0], '0:00')
    assert.equal(model.bucketLabels[1], '0:02')
    assert.equal(model.bucketLabels[10_000], '333:20')
    assert.equal(model.bucketEndLabels[10_000], '333:22')
    assert.equal(model.windowEndLabel, '333:22')
    assert.equal(model.current.values[10_000], 1)
    assert.equal(model.current.firstIdx, 0)
    assert.equal(model.current.lastIdx, 10_000)
    assert.equal(model.current.stepsCount, 2)
    assert.equal(model.others[0].values[10_000], 5)
    assert.equal(model.minuteTotals[10_000], 5)
    assert.equal(model.otherMax, 5)
    assert.deepEqual(
      model.flags.map(flag => flag.bucket),
      [10_000],
    )
    assert.deepEqual(model.waves, [])
  })

  test('per-agent usage matches the agent-card rule', () => {
    const usage = agentUsageOf([
      { id: 'root', billed: 2_600_000, costUsage: { p: { m: { peak: { uncached: 1, cacheRead: 2, cacheWrite: 3, output: 4 } } } } },
      { id: 'p1', billed: null, costUsage: { p: { m: { off: { uncached: 10, cacheRead: 20, cacheWrite: 30, output: 40 } } } } },
      { id: 'p2', billed: 0, costUsage: null },
    ])
    assert.deepEqual(
      [...usage],
      [
        ['root', 2_600_000],
        ['p1', 100],
      ],
    )
    assert.equal(agentUsageOf(null).size, 0)
    assert.equal(agentUsageOf(undefined).size, 0)
  })

  test('flag event parties resolve sender and recipient for delegations and reports', () => {
    const delegation: FleetDelegationRow = { key: 'd1', from: 'lead-a', to: 'worker-b', time: 10, seq: 1, mode: 'one-shot' }
    assert.deepEqual(flagEventPartiesOf({ key: 'd1', kind: 'delegation', time: 10, agentId: 'worker-b', delegation }), { fromId: 'lead-a', toId: 'worker-b' })
    const row: CommsRow = { key: 'r1', from: 'worker-c', to: 'lead-d', time: 20, seq: 2, kind: 'settled', text: 'done' }
    assert.deepEqual(flagEventPartiesOf({ key: 'r1', kind: 'report', time: 20, agentId: 'worker-c', row }), { fromId: 'worker-c', toId: 'lead-d' })
  })

  test('active steps compress globally idle gaps while other agents keep waiting windows', () => {
    const series = new Map<string, readonly IncrementRequest[]>([
      ['root', [request(0, 1), request(600_000, 2)]],
      ['p1', [request(300_000, 3)]],
      ['p2', [request(900_000, 4)]],
    ])
    const spans = new Map<string, readonly { start: number; end: number }[]>([
      [
        'root',
        [
          { start: -30_000, end: 30_000 },
          { start: 570_000, end: 630_000 },
        ],
      ],
      ['p1', [{ start: 270_000, end: 330_000 }]],
      ['p2', [{ start: 870_000, end: 930_000 }]],
    ])
    const model = buildPulseIncrement({
      currentId: 'root',
      series,
      spans,
      delegations: [delegation('d1', 'p1', 300_000), delegation('d2', 'p2', 900_000)],
      comms: [settled('r0', 'p1', -100_000), settled('r1', 'p1', 800_000)],
    })
    assert.ok(model !== null)
    assert.equal(model.activeAxis, true)
    assert.equal(model.bucketCount, 4)
    assert.equal(model.windowEndLabel, '0:04')
    assert.deepEqual(model.bucketLabels, ['0:00', '0:01', '0:02', '0:03'])
    assert.deepEqual(model.bucketEndLabels, ['0:01', '0:02', '0:03', '0:04'])
    assert.deepEqual(model.tickOffsets, [0, 4])
    assert.deepEqual(model.current.values, [1, 0, 1, 0])
    assert.deepEqual(
      model.others.map(agent => agent.values),
      [
        [0, 3, 0, 0],
        [0, 0, 0, 4],
      ],
    )
    assert.deepEqual(model.minuteTotals, [0, 3, 0, 4])
    assert.deepEqual(
      model.waves.map(wave => ({ startIdx: wave.startIdx, endIdx: wave.endIdx, startLabel: wave.startLabel, endLabel: wave.endLabel, agentIds: wave.agentIds })),
      [
        { startIdx: 1, endIdx: 1, startLabel: '0:01', endLabel: '0:02', agentIds: ['p1'] },
        { startIdx: 3, endIdx: 3, startLabel: '0:03', endLabel: '0:04', agentIds: ['p2'] },
      ],
    )
    assert.deepEqual(
      model.flags.map(flag => ({ bucket: flag.bucket, events: flag.events.map(event => `${event.kind}:${event.key}`) })),
      [
        { bucket: 0, events: ['report:r0'] },
        { bucket: 1, events: ['delegation:d1'] },
        { bucket: 3, events: ['report:r1', 'delegation:d2'] },
      ],
    )
  })

  test('a fractional active total rounds the axis down without leaving an extra bucket', () => {
    const model = buildPulseIncrement({
      currentId: 'root',
      series: new Map<string, readonly IncrementRequest[]>([['root', [request(0, 1), request(60_000, 2), request(200_000, 3), request(330_000, 4), request(600_000, 5)]]]),
      spans: new Map([
        [
          'root',
          [
            { start: 0, end: 120_000 },
            { start: 200_000, end: 340_000 },
            { start: 500_000, end: 500_000 },
          ],
        ],
      ]),
      delegations: [],
      comms: [],
    })
    assert.ok(model !== null)
    assert.equal(model.activeAxis, true)
    assert.equal(model.bucketCount, 4)
    assert.equal(model.windowEndLabel, '0:04')
    assert.deepEqual(model.tickOffsets, [0, 4])
    assert.deepEqual(model.current.values, [1, 1, 1, 2])
    assert.equal(model.current.total, 5)
    assert.equal(model.current.stepsCount, 5)
    assert.equal(model.current.firstIdx, 0)
    assert.equal(model.current.lastIdx, 3)
    assert.equal(model.current.peak, 2)
  })

  test('active spans with the same start merge by their end', () => {
    const model = buildPulseIncrement({
      currentId: 'root',
      series: new Map<string, readonly IncrementRequest[]>([
        ['root', [request(0, 1)]],
        ['p1', [request(-15_000, 2)]],
      ]),
      spans: new Map([
        ['root', [{ start: 0, end: 60_000 }]],
        ['p1', [{ start: 0, end: 30_000 }]],
      ]),
      delegations: [],
      comms: [],
    })
    assert.ok(model !== null)
    assert.equal(model.activeAxis, true)
    assert.equal(model.bucketCount, 1)
    assert.equal(model.windowEndLabel, '0:01')
    assert.deepEqual(model.current.values, [1])
    assert.deepEqual(
      model.others.map(agent => agent.values),
      [[2]],
    )
  })
})
