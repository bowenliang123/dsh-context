// @vitest-environment node

import assert from 'node:assert/strict'
import {readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {describe, test} from 'vitest'

const stylesDir = join(process.cwd(), 'src/client/styles')

interface StyleRule {
  file: string
  selector: string
  body: string
}

function loadRules(): StyleRule[] {
  const rules: StyleRule[] = []
  for (const file of readdirSync(stylesDir).filter(name => name.endsWith('.css'))) {
    const css = readFileSync(join(stylesDir, file), 'utf8')
    for (const match of css.matchAll(/((?:\.|body|\[)[^{}@]*)\{([^{}]*)\}/g)) {
      for (const selector of match[1].split(',').map(part => part.trim())) {
        rules.push({file, selector, body: match[2]})
      }
    }
  }
  return rules
}

const lightOnlySelector = ':not([data-ds-dark-theme])'

describe('title divider styles', () => {
  test('card and section title dividers are drawn in dark mode as well as light mode', () => {
    const rules = loadRules()
    const targets = [
      ['base.css', '.lc-card-title'],
      ['commandPanel.css', '.lc-cmd-rail-h'],
      ['stats.css', '.lc-ledger-head'],
      ['detailSections.css', '.lc-ts-card-head'],
      ['browser.css', '.lc-sys-document-head'],
    ]
    for (const [file, selector] of targets) {
      const own = rules.filter(rule => rule.file === file && rule.selector === selector)
      assert.ok(own.length > 0, `${file}: ${selector} rule exists`)
      const withBorder = own.filter(rule => {
        const decl = /(?:^|;)\s*border-bottom\s*:\s*([^;]+)/.exec(rule.body)?.[1]
        return decl !== undefined && !/^0(?:\s|$)/.test(decl.trim()) && decl.trim() !== 'none'
      })
      assert.ok(withBorder.length > 0, `${file}: ${selector} declares a non-zero border-bottom`)
      assert.ok(
        withBorder.some(rule => !rule.selector.includes(lightOnlySelector)),
        `${file}: ${selector} border-bottom is not restricted to light mode`,
      )
    }
  })

  test('no light-only rule hides or overrides card title dividers and line vars always carry dark fallbacks', () => {
    const rules = loadRules()
    const lightOnlyTitleBorders = rules.filter(
      rule => rule.selector.includes(lightOnlySelector) && /\.lc-card-title(?:$|[\s:.,])/.test(rule.selector) && /(?:^|;)\s*border(?:-bottom)?\s*:/.test(rule.body),
    )
    assert.deepEqual(lightOnlyTitleBorders, [], 'card title borders are never scoped to light mode only')
    const bareLineVars: string[] = []
    for (const rule of rules) {
      if (rule.selector.includes(lightOnlySelector)) continue
      for (const decl of rule.body.split(';')) {
        if (!/^\s*border(?:-(?:top|bottom))?(?:-(?:color|width|style))?\s*:/.test(decl)) continue
        for (const v of decl.matchAll(/var\(--lc-line-(?:fine|strong)\s*\)/g)) {
          bareLineVars.push(`${rule.file}: ${rule.selector} -> ${v[0]}`)
        }
      }
    }
    assert.deepEqual(bareLineVars, [], 'every border using --lc-line-* supplies a fallback for dark mode where the variable is undefined')
  })
})
