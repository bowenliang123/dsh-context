// @vitest-environment node

import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {describe, test} from 'vitest'

const stylesDir = join(process.cwd(), 'src/client/styles')
const cssCache = new Map<string, string>()

function cursorOf(file: string, selector: string): string | undefined {
  let css = cssCache.get(file)
  if (css === undefined) {
    css = readFileSync(join(stylesDir, file), 'utf8')
    cssCache.set(file, css)
  }
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const body = css.match(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'm'))?.[1]
  assert.ok(body !== undefined, `${file}: rule ${selector} exists`)
  return body.match(/(?:^|;)\s*cursor\s*:\s*([^;]+)/)?.[1].trim()
}

describe('cursor styles', () => {
  test('batch 1 cursor rules match headings, file rows, and disabled states', () => {
    const cases: Array<[string, string, string]> = [
      ['base.css', '.lc-card-title', 'default'],
      ['overview.css', '.lc-ov-pagetitle', 'default'],
      ['overview.css', '.lc-ov-list-title', 'default'],
      ['overview.css', '.lc-ov-list-count', 'default'],
      ['pulse.css', '.lc-pulse-eyebrow', 'default'],
      ['pulse.css', '.lc-pulse-title-row h2', 'default'],
      ['modal.css', '.lc-modal-title', 'default'],
      ['commandPanel.css', '.lc-cmd-rail-h', 'default'],
      ['settings.css', '.lc-settings-group-title', 'default'],
      ['pulseFiles.css', '.lc-pf-pop-title', 'default'],
      ['dateRange.css', '.lc-dp-month', 'default'],
      ['detailSections.css', '.lc-ts-card-head', 'default'],
      ['fileCard.css', '.lc-fa-row', 'pointer'],
      ['base.css', '.lc-gran-btn:disabled', 'default'],
      ['dateRange.css', '.lc-dp-navbtn:disabled', 'default'],
      ['overview.css', ".lc-ov-session[aria-disabled='true']", 'default'],
      ['overview.css', '.lc-ov-folding-action:disabled', 'progress'],
      ['dateRange.css', '.lc-dp-future', 'not-allowed'],
    ]
    for (const [file, selector, expected] of cases) assert.equal(cursorOf(file, selector), expected, `${file} ${selector}`)
  })
})
