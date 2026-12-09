// @vitest-environment node
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  AGENT_CARD_H,
  agentForestOf,
  barSegments,
  familyHue,
  layoutForest,
  neighborhoodOf,
  pressureColorOf,
  type AgentForest,
} from '../../src/client/agentTree'
import { row, snap } from './helpers/agentTreeFixtures'

const LEVEL = 180

describe('layoutForest', () => {
  const SLOT = 276

  function forestOf(ids: [string, string?][]): AgentForest {
    const nodes = ids.map(([id, parent], i) => ({
      id,
      label: id,
      ...(parent !== undefined ? { parentId: parent } : {}),
      depth: 0,
      family: 0,
      isCurrent: i === 0,
      running: id === 'b',
      completed: false,
      subagent: parent !== undefined,
      updatedAt: 0,
      head: null,
      requests: 0,
      billed: null,
      costUsage: null,
      durationMs: null,
      identity: null,
    }))
    for (const n of nodes) {
      let d = 0
      let cur = n
      while (cur.parentId !== undefined) {
        d++
        cur = nodes.find(m => m.id === cur.parentId) as typeof cur
      }
      n.depth = d
    }
    const levelOne = nodes.filter(n => n.depth === 1)
    for (const n of nodes) {
      let cur = n
      while (cur.depth > 1) cur = nodes.find(m => m.id === cur.parentId) as typeof cur
      n.family = cur.depth === 0 ? -1 : levelOne.indexOf(cur)
    }
    return {
      nodes,
      edges: ids.filter(pair => pair[1] !== undefined).map(([to, from]) => ({ from: from as string, to })),
      solo: ids.length === 1,
    }
  }

  test('single node: no links, minimal stage (even when a stage width is given)', () => {
    const layout = layoutForest(forestOf([['root']]), 500)
    assert.equal(layout.points.length, 1)
    assert.equal(layout.points[0].depth, 0)
    assert.equal(layout.links.length, 0)
    assert.equal(layout.width, SLOT)
    assert.equal(layout.height, 48 + AGENT_CARD_H + 24)
    assert.equal(layout.cardW, SLOT - 12)
  })

  test('levels follow depth, siblings claim leaf slots, parents center over children; a wide stage keeps the natural pitch', () => {
    const forest = forestOf([['root'], ['a', 'root'], ['b', 'root'], ['g', 'a']])
    const layout = layoutForest(forest)
    assert.equal(layoutForest(forest, 4000).width, 2 * SLOT, 'a wide stage keeps the natural pitch')
    const pointOf = new Map(layout.points.map(p => [p.id, p]))
    assert.equal(pointOf.get('g')?.x, SLOT / 2)
    assert.equal(pointOf.get('a')?.x, SLOT / 2)
    assert.equal(pointOf.get('b')?.x, SLOT / 2 + SLOT)
    assert.equal(pointOf.get('root')?.x, SLOT)
    assert.equal(pointOf.get('root')?.y, 48)
    assert.equal(pointOf.get('a')?.y, 48 + LEVEL)
    assert.equal(pointOf.get('g')?.y, 48 + 2 * LEVEL)
    const linkG = layout.links.find(l => l.to === 'g')
    assert.ok(linkG !== undefined)
    assert.equal(linkG.x1, pointOf.get('a')?.x)
    assert.equal(linkG.y1, (pointOf.get('a')?.y as number) + AGENT_CARD_H)
    assert.equal(linkG.x2, pointOf.get('g')?.x)
    assert.equal(linkG.y2, pointOf.get('g')?.y)
    assert.equal(linkG.running, false)
    assert.equal(layout.links.find(l => l.to === 'b')?.running, true)
    assert.equal(linkG.color, familyHue(0))
    assert.equal(layout.links.find(l => l.to === 'b')?.color, familyHue(1))
    assert.equal(layout.links.length, 3)
    assert.equal(layout.width, 2 * SLOT)
    assert.equal(layout.height, 48 + 2 * LEVEL + AGENT_CARD_H + 24)
  })

  test('responsive: a tighter stage compresses the pitch to fit exactly; a narrow stage folds into a single-column stack', () => {
    const forest = forestOf([['root'], ['a', 'root'], ['b', 'root'], ['c', 'root']])
    const tight = layoutForest(forest, 600)
    const slot = 600 / 3
    assert.equal(tight.width, 600)
    assert.equal(tight.cardW, slot - 12)
    const tightPoint = new Map(tight.points.map(p => [p.id, p]))
    assert.equal(tightPoint.get('a')?.x, slot / 2)
    assert.equal(tightPoint.get('b')?.x, slot * 1.5)
    assert.equal(tightPoint.get('root')?.x, slot * 1.5)

    const narrow = layoutForest(forestOf([['root'], ['a', 'root'], ['b', 'root']]), 180)
    assert.equal(narrow.width, 180)
    assert.equal(narrow.cardW, 180 - 12)
    const pointOf = new Map(narrow.points.map(p => [p.id, p]))
    assert.equal(pointOf.get('root')?.x, 90)
    assert.equal(pointOf.get('a')?.x, 90)
    assert.equal(pointOf.get('b')?.x, 90)
    assert.equal(pointOf.get('root')?.y, 48)
    assert.equal(pointOf.get('a')?.y, 48 + LEVEL)
    assert.equal(pointOf.get('b')?.y, 48 + 2 * LEVEL)
    assert.equal(narrow.height, 48 + 2 * LEVEL + AGENT_CARD_H + 24)
  })

  test('responsive: an over-wide level wraps into bands, and full bands at an intermediate pitch fit the stage exactly', () => {
    const layout = layoutForest(forestOf([['root'], ['a', 'root'], ['b', 'root'], ['c', 'root']]), 400)
    const pointOf = new Map(layout.points.map(p => [p.id, p]))
    assert.equal(pointOf.get('root')?.x, 200)
    assert.equal(pointOf.get('a')?.x, 100)
    assert.equal(pointOf.get('b')?.x, 100 + 200)
    assert.equal(pointOf.get('c')?.x, 200)
    assert.equal(pointOf.get('root')?.y, 48)
    assert.equal(pointOf.get('a')?.y, 48 + LEVEL)
    assert.equal(pointOf.get('c')?.y, 48 + 2 * LEVEL)
    const linkC = layout.links.find(l => l.to === 'c')
    assert.ok(linkC !== undefined)
    assert.equal(linkC.y1, 48 + AGENT_CARD_H)
    assert.equal(linkC.y2, 48 + 2 * LEVEL)
    assert.equal(linkC.color, familyHue(2))
    assert.equal(layout.links.find(l => l.to === 'a')?.color, familyHue(0))
    assert.equal(layout.width, 400)
    assert.equal(layout.height, 48 + 2 * LEVEL + AGENT_CARD_H + 24)
    assert.equal(layout.cardW, 200 - 12)

    const kids: [string, string?][] = [['root']]
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) kids.push([id, 'root'])
    const full = layoutForest(forestOf(kids), 400)
    const slot = 400 / 2
    const fullPoint = new Map(full.points.map(p => [p.id, p]))
    assert.equal(fullPoint.get('a')?.x, slot / 2)
    assert.equal(fullPoint.get('c')?.x, slot / 2)
    assert.equal(fullPoint.get('d')?.y, 48 + 2 * LEVEL)
    assert.equal(full.width, 400)
    assert.equal(full.links.length, 6)
    assert.equal(full.cardW, slot - 12)
  })

  test('responsive: child bands interleave with later parent bands; a partial band flushes before an overflowing sibling group', () => {
    const layout = layoutForest(forestOf([
      ['root'],
      ['p1', 'root'],
      ['p2', 'root'],
      ['p3', 'root'],
      ['k1', 'p1'],
      ['k2', 'p1'],
    ]), 400)
    const pointOf = new Map(layout.points.map(p => [p.id, p]))
    assert.equal(pointOf.get('root')?.y, 48)
    assert.equal(pointOf.get('p1')?.y, 48 + LEVEL)
    assert.equal(pointOf.get('k1')?.y, 48 + 2 * LEVEL)
    assert.equal(pointOf.get('p3')?.y, 48 + 3 * LEVEL)
    assert.ok((pointOf.get('k1')?.y as number) < (pointOf.get('p3')?.y as number))
    assert.equal(layout.links.find(l => l.to === 'k1')?.color, familyHue(0))
    assert.equal(layout.links.find(l => l.to === 'p3')?.color, familyHue(2))
    assert.equal(layout.width, 400)
    assert.equal(layout.height, 48 + 3 * LEVEL + AGENT_CARD_H + 24)

    const partial = layoutForest(forestOf([
      ['root'],
      ['p1', 'root'],
      ['p2', 'root'],
      ['k1', 'p1'],
      ['k2a', 'p2'],
      ['k2b', 'p2'],
    ]), 400)
    const partialPoint = new Map(partial.points.map(p => [p.id, p]))
    assert.equal(partialPoint.get('p1')?.y, 48 + LEVEL)
    assert.equal(partialPoint.get('k1')?.y, 48 + 2 * LEVEL)
    assert.equal(partialPoint.get('k2a')?.y, 48 + 3 * LEVEL)
    assert.equal(partialPoint.get('k2b')?.y, 48 + 3 * LEVEL)
    assert.equal(partial.links.length, 5)
    assert.equal(partial.links.find(l => l.to === 'k2a')?.color, familyHue(1))
    assert.equal(partial.links.find(l => l.to === 'k1')?.color, familyHue(0))
  })

  test('compact geometry tightens cards and links without changing parent centering or band placement', () => {
    const natural = layoutForest(forestOf([['root'], ['a', 'root'], ['b', 'root'], ['g', 'a']]), 0, true)
    const naturalPoint = new Map(natural.points.map(p => [p.id, p]))
    assert.equal(natural.width, 464)
    assert.equal(natural.cardW, 222)
    assert.equal(naturalPoint.get('root')?.x, 232)
    assert.equal(naturalPoint.get('a')?.x, 116)
    assert.equal(naturalPoint.get('b')?.x, 348)
    assert.equal(naturalPoint.get('root')?.y, 32)
    assert.equal(naturalPoint.get('a')?.y, 168)
    assert.equal(naturalPoint.get('g')?.y, 304)
    assert.equal(natural.links.find(l => l.to === 'g')?.y1, 260)
    assert.equal(natural.height, 420)

    const band = layoutForest(forestOf([['root'], ['a', 'root'], ['b', 'root'], ['c', 'root']]), 400, true)
    const bandPoint = new Map(band.points.map(p => [p.id, p]))
    assert.equal(band.cardW, 190)
    assert.equal(bandPoint.get('root')?.x, 200)
    assert.equal(bandPoint.get('a')?.x, 100)
    assert.equal(bandPoint.get('b')?.x, 300)
    assert.equal(bandPoint.get('c')?.x, 200)
    assert.equal(bandPoint.get('a')?.y, 168)
    assert.equal(bandPoint.get('c')?.y, 304)
    assert.equal(band.links.find(l => l.to === 'c')?.y1, 124)
    assert.equal(band.height, 420)
  })
})

describe('neighborhoodOf', () => {
  const forest = agentForestOf(snap({
    root: row({}),
    a: row({ parentId: 'root', origin: 'subagent' }),
    b: row({ parentId: 'root', origin: 'subagent' }),
    g: row({ parentId: 'a', origin: 'subagent' }),
  }), 'root')
  assert.ok(forest !== null)

  test('null or unknown id lights nothing', () => {
    assert.equal(neighborhoodOf(forest, null), null)
    assert.equal(neighborhoodOf(forest, 'ghost'), null)
  })

  test('lights the node with its parent and direct children only; a parentage cycle terminates', () => {
    assert.deepEqual([...neighborhoodOf(forest, 'g') ?? []].sort(), ['a', 'g'])
    assert.deepEqual([...neighborhoodOf(forest, 'root') ?? []].sort(), ['a', 'b', 'root'])
    assert.deepEqual([...neighborhoodOf(forest, 'a') ?? []].sort(), ['a', 'g', 'root'])
    const cycle = agentForestOf(snap({
      a: row({ parentId: 'b', origin: 'subagent' }),
      b: row({ parentId: 'a', origin: 'subagent' }),
    }), 'a')
    assert.ok(cycle !== null)
    assert.deepEqual([...neighborhoodOf(cycle, 'a') ?? []].sort(), ['a', 'b'])
  })
})

describe('barSegments', () => {
  test('no window: composition fills the whole bar (negatives excluded); no composition yields no segments', () => {
    assert.deepEqual(barSegments([], null, 'gray'), [])
    const segs = barSegments([
      { key: 'system', color: 'red', value: 1 },
      { key: 'user', color: 'green', value: -5 },
      { key: 'tool', color: 'blue', value: 3 },
    ], null, 'gray')
    assert.equal(segs.length, 2)
    assert.equal(segs[0].share, 0.25)
    assert.equal(segs[0].free, false)
    assert.equal(segs[1].share, 0.75)
  })

  test('a known window scales composition to the occupancy share and appends the free remainder', () => {
    const segs = barSegments([
      { key: 'system', color: 'red', value: 1 },
      { key: 'tool', color: 'blue', value: 3 },
    ], 50, 'gray')
    assert.equal(segs.length, 3)
    assert.equal(segs[0].share, 0.125)
    assert.equal(segs[1].share, 0.375)
    assert.equal(segs[2].free, true)
    assert.equal(segs[2].share, 0.5)
  })

  test('pressure-only rows draw one threshold-colored fill; zero occupancy, out-of-range pct, and negatives clamp', () => {
    const segs = barSegments([], 40, 'orange')
    assert.equal(segs.length, 2)
    assert.equal(segs[0].key, 'fill')
    assert.equal(segs[0].color, 'orange')
    assert.equal(segs[0].share, 0.4)
    assert.equal(segs[1].free, true)
    assert.equal(segs[1].share, 0.6)
    const zero = barSegments([{ key: 'system', color: 'red', value: 5 }], 0, 'gray')
    assert.equal(zero.length, 1)
    assert.equal(zero[0].free, true)
    assert.equal(zero[0].share, 1)
    const over = barSegments([{ key: 'system', color: 'red', value: 5 }], 150, 'gray')
    assert.equal(over.length, 1)
    assert.equal(over[0].share, 1)
    const neg = barSegments([], -5, 'gray')
    assert.equal(neg.length, 1)
    assert.equal(neg[0].free, true)
  })
})

describe('pressureColorOf and familyHue', () => {
  test('occupancy thresholds and the family hue wheel', () => {
    assert.equal(pressureColorOf(null), 'var(--dsw-alias-border-l1)')
    assert.equal(pressureColorOf(95), 'var(--color-red-500)')
    assert.equal(pressureColorOf(70), 'var(--color-amber-500)')
    assert.equal(pressureColorOf(12), 'var(--color-green-500)')
    assert.equal(familyHue(0), 'hsl(0 58% 52%)')
    assert.equal(familyHue(1), 'hsl(138 58% 52%)')
    assert.equal(familyHue(2), 'hsl(275 58% 52%)')
  })
})
