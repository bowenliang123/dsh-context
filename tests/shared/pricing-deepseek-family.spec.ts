// @vitest-environment node

import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { deepSeekFamilyOf, isDeepSeekFamilyModel } from '../../src/shared/providers'
import { estimateSessionCost, priceResolutionOf, type ModelBook } from '../../src/shared/pricing'

const FLASH = { hit: 0.003, miss: 0.15, write: 0.15, out: 0.6 }
const PRO = { hit: 0.022, miss: 0.66, write: 0.66, out: 1.98 }
const OTHER = { hit: 1, miss: 2, write: 3, out: 4 }
const OTHER2 = { hit: 5, miss: 6, write: 7, out: 8 }
const M = 1_000_000

function bookOf(
  prices: ModelBook['prices'],
  canonicalIds: ModelBook['canonicalIds'] = {},
): ModelBook {
  return { prices, canonicalIds }
}

function bucket(cacheRead: number, uncached: number, cacheWrite: number, output: number) {
  return { cacheRead, uncached, cacheWrite, output }
}

const OFFICIAL = {
  deepseek: {
    'deepseek-flash': FLASH,
    'deepseek-v4-pro': PRO,
  },
  'reseller-a': { 'deepseek-v4.1-flash': OTHER },
  'reseller-b': { 'deepseek-v4.1-flash': OTHER2 },
}

const CANON = {
  deepseek: {
    'deepseek-flash': 'deepseek/deepseek-v4.1-flash-1214',
    'deepseek-v4-pro': 'deepseek/deepseek-v4-pro-0813',
  },
  'reseller-a': { 'deepseek-v4.1-flash': 'deepseek/deepseek-v4.1-flash' },
  'reseller-b': { 'deepseek-v4.1-flash': 'deepseek/deepseek-v4.1-flash-1214' },
}

describe('DeepSeek family fallback', () => {
  test('classifies only ids carrying both deepseek- and one family token', () => {
    assert.equal(deepSeekFamilyOf('DeepSeek-V4.1-Flash'), 'flash')
    assert.equal(deepSeekFamilyOf('dsh-opendesign-go/deepseek-v4-pro'), 'pro')
    assert.equal(deepSeekFamilyOf('deepseek-v4.1-flash-pro'), undefined)
    assert.equal(deepSeekFamilyOf('deepseek-v4'), undefined)
    assert.equal(deepSeekFamilyOf('other-flash'), undefined)
    assert.equal(isDeepSeekFamilyModel('deepseek-v4.1-flash-pro'), true)
    assert.equal(isDeepSeekFamilyModel('deepseek-v4-pro'), true)
    assert.equal(isDeepSeekFamilyModel('deepseek-v4'), false)
    assert.equal(isDeepSeekFamilyModel('other-flash'), false)
  })

  test('falls back to official Flash after ambiguous reseller quotes, preserving the official face', () => {
    assert.deepEqual(priceResolutionOf(bookOf(OFFICIAL, CANON), 'dsh-opendesign-go', 'deepseek-v4.1-flash'), {
      kind: 'priced',
      face: {
        pid: 'deepseek',
        mid: 'deepseek-flash',
        rate: FLASH,
        via: 'deepseek-family',
        confidence: 'low',
        canonical: 'deepseek/deepseek-v4.1-flash-1214',
      },
    })
  })

  test('falls back to Pro for another id, and uses the legacy Flash row when the current name is absent', () => {
    assert.equal(priceResolutionOf(bookOf(OFFICIAL, CANON), 'dsh-opendesign-go', 'deepseek-v5-pro').kind, 'priced')
    const legacy = bookOf({ deepseek: { 'deepseek-v4-flash': FLASH, 'deepseek-v4-pro': PRO } })
    assert.deepEqual(priceResolutionOf(legacy, 'dsh-opendesign-go', 'deepseek-v9-flash'), {
      kind: 'priced',
      face: { pid: 'deepseek', mid: 'deepseek-v4-flash', rate: FLASH, via: 'deepseek-family', confidence: 'low' },
    })
  })

  test('leaves ids with both family tokens or no official target unpriced', () => {
    const both = priceResolutionOf(bookOf(OFFICIAL, CANON), 'dsh-opendesign-go', 'deepseek-v4.1-flash-pro')
    assert.deepEqual(both, { kind: 'unpriced', miss: { reason: 'no-entry' } })
    const noBranch = priceResolutionOf(bookOf({}), 'dsh-opendesign-go', 'deepseek-v4.1-flash')
    assert.deepEqual(noBranch, { kind: 'unpriced', miss: { reason: 'no-entry' } })
    const noTarget = priceResolutionOf(bookOf({ deepseek: { 'deepseek-chat': OTHER } }), 'dsh-opendesign-go', 'deepseek-v4.1-flash')
    assert.deepEqual(noTarget, { kind: 'unpriced', miss: { reason: 'no-entry' } })
  })

  test('normal hits win and a known single-vendor model-unknown does not fall through', () => {
    const custom = priceResolutionOf(
      bookOf({ 'opencode-go': { 'deepseek-v9-flash': OTHER }, deepseek: { 'deepseek-flash': FLASH } }),
      'opencode-go',
      'deepseek-v9-flash',
    )
    assert.equal(custom.kind === 'priced' && custom.face.pid, 'opencode-go')
    assert.equal(custom.kind === 'priced' && custom.face.rate, OTHER)
    const explicit = priceResolutionOf(
      bookOf(OFFICIAL, CANON),
      'deepseek-official',
      'deepseek-v9-flash',
    )
    assert.deepEqual(explicit, { kind: 'unpriced', miss: { reason: 'model-unknown' } })
  })

  test('official DeepSeek family prices carry the peak multiplier and off-peak buckets do not', () => {
    const usage = {
      'dsh-opendesign-go': {
        'deepseek-v4.1-flash': {
          peak: bucket(0, M, 0, 0),
          off: bucket(0, M, 0, 0),
        },
      },
    }
    assert.equal(estimateSessionCost(usage, bookOf(OFFICIAL, CANON), 'usd'), FLASH.miss * 3)
  })
})
