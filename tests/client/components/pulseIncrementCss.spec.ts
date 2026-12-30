import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {type CssRule, cssRulesOf, pulseContainerRules, pulseCss} from '../helpers/pulseCss'

function declValue(rule: CssRule | undefined, prop: string): string | undefined {
  if (rule === undefined) return undefined
  const entry = rule.body
    .split(';')
    .map(part => part.trim())
    .find(part => part.includes(':') && part.slice(0, part.indexOf(':')).trim() === prop)
  return entry === undefined ? undefined : entry.slice(entry.indexOf(':') + 1).trim()
}

function singleRuleOf(rules: readonly CssRule[], selector: string): CssRule | undefined {
  return rules.find(rule => rule.selectors.length === 1 && rule.selectors[0] === selector)
}

describe('PulseIncrement ledger CSS', () => {
  test('rows use 23px height and 11px name and value font sizes with no container height override', () => {
    const rules = cssRulesOf(pulseCss())
    assert.equal(declValue(singleRuleOf(rules, '.lc-inc-row'), 'height'), '23px')
    assert.equal(declValue(singleRuleOf(rules, '.lc-inc-row-name'), 'font-size'), '11px')
    assert.equal(declValue(singleRuleOf(rules, '.lc-inc-value'), 'font-size'), '11px')
    const overridden = pulseContainerRules(pulseCss()).some(entry => entry.rules.some(rule => rule.selectors.includes('.lc-inc-row') && declValue(rule, 'height') !== undefined))
    assert.equal(overridden, false)
  })

  test('minute valued rows carry hue background, full opacity, and primary text, deepening on hover', () => {
    const rules = cssRulesOf(pulseCss())
    const rowSel = '.lc-inc-side.is-minute .lc-inc-row:not(.is-zero)'
    assert.equal(declValue(singleRuleOf(rules, rowSel), 'background'), 'color-mix(in srgb, var(--lc-inc-hue) 9%, transparent)')
    assert.equal(declValue(singleRuleOf(rules, `${rowSel}.is-dim`), 'opacity'), '1')
    const hoverRule = rules.find(rule => rule.selectors.includes(`${rowSel}:hover`))
    assert.ok(hoverRule !== undefined)
    assert.deepEqual(hoverRule.selectors, [`${rowSel}:hover`, `${rowSel}.is-hover`, `${rowSel}.is-selected`])
    assert.equal(declValue(hoverRule, 'background'), 'color-mix(in srgb, var(--lc-inc-hue) 14%, transparent)')
    const textRule = rules.find(rule => rule.selectors.includes(`${rowSel} .lc-inc-row-name`))
    assert.ok(textRule !== undefined)
    assert.deepEqual(textRule.selectors, [`${rowSel} .lc-inc-row-name`, `${rowSel} .lc-inc-value`])
    assert.equal(declValue(textRule, 'color'), 'var(--dsw-alias-label-primary)')
  })

  test('minute column band is a non-interactive accent overlay', () => {
    const band = singleRuleOf(cssRulesOf(pulseCss()), '.lc-inc-minute-band')
    assert.equal(declValue(band, 'fill'), 'var(--lc-inc-accent)')
    assert.equal(declValue(band, 'fill-opacity'), '0.1')
    assert.equal(declValue(band, 'pointer-events'), 'none')
  })
})
