// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { tokenTurnTicksOf } from '../../../src/client/components/tokenTurns'
import type { TokenSequenceModel } from '../../../src/client/tokenSequence'
import type { RequestRecord } from '../../../src/shared/types'
import { tokenRequest } from '../helpers/tokenFixtures'

const req = (turn: number | undefined): RequestRecord => tokenRequest(0, { turn })

const modelOf = (turnEnds: [number, number][]): TokenSequenceModel => ({ slices: [{ key: 'system', value: 1_000 }], turnEnds: new Map(turnEnds) })

describe('tokenTurnTicksOf', () => {
  test('maps turn ends to the cumulative token share in position order and counts steps', () => {
    const ticks = tokenTurnTicksOf(
      modelOf([
        [2, 400],
        [1, 200],
        [4, 1_000],
        [3, 600],
      ]),
      [req(1), req(1), req(2), req(3), req(4)],
      1_000,
    )
    assert.deepEqual(
      ticks.map(tick => [tick.turn, tick.steps]),
      [
        [1, 2],
        [2, 1],
        [3, 1],
      ],
    )
    assert.deepEqual(
      ticks.map(tick => tick.leftPct),
      [20, 40, 60],
    )
  })

  test('drops unusable turn metadata instead of inventing boundaries', () => {
    const model = modelOf([
      [1, 200],
      [2, 500],
    ])
    for (const requests of [undefined, [], [req(1)], [req(1), req(undefined)], [req(1), req(Number.NaN)]] as (RequestRecord[] | undefined)[])
      assert.deepEqual(tokenTurnTicksOf(model, requests, 1_000), [])
    assert.deepEqual(
      tokenTurnTicksOf(
        {
          slices: [],
          turnEnds: new Map([
            [1, 200],
            [2, 500],
          ]),
        },
        [req(1), req(2)],
        1_000,
      ),
      [],
    )
    assert.deepEqual(tokenTurnTicksOf(model, [req(1), req(2)], 0), [])
    assert.deepEqual(tokenTurnTicksOf(modelOf([[1, 500]]), [req(1), req(2)], 1_000), [])
  })

  test('skips boundaries at the strip start or end', () => {
    const ticks = tokenTurnTicksOf(
      modelOf([
        [1, 0],
        [2, 500],
        [3, 1_000],
        [4, 1_000],
      ]),
      [req(1), req(2), req(3), req(4)],
      1_000,
    )
    assert.deepEqual(
      ticks.map(tick => [tick.turn, tick.leftPct]),
      [[2, 50]],
    )
  })
})
