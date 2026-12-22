// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as h } from 'react'
import { afterEach, describe, test, vi } from 'vitest'
import { click, flush, mount, query, queryAll, assertElementCount } from '../helpers/kit'
import { fullHead, projectionsOf, section } from './contextPanelHarness'

afterEach(() => {
  vi.unstubAllGlobals()
})

function clippedOf(container: HTMLElement): boolean {
  return query(container, '.lc-psec-collapsible').classList.contains('lc-psec-collapsible-clip')
}

describe('ContextSection', () => {
  test('the footer arrow folds the chart, and the choice outlives a remount', async () => {
    localStorage.clear()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    const foldOf = (container: HTMLElement): HTMLElement => query(container, '.lc-psec-fold')
    const foldedOf = (container: HTMLElement): boolean => query(container, '.lc-psec').classList.contains('lc-psec-folded')
    assertElementCount(m.container, '.lc-psec-col', 2)
    assert.deepEqual(
      queryAll(m.container, '.lc-psec-arrow').map(icon => icon.getAttribute('height')),
      ['14', '14'],
      'the row chevrons use the activity icon size',
    )
    assert.equal(query(foldOf(m.container), 'svg').getAttribute('height'), '14', 'the fold chevron uses the activity icon size')
    assert.equal(foldedOf(m.container), false)
    assert.equal(clippedOf(m.container), false, 'an expanded section never clips its chart tooltip')
    assert.equal(foldOf(m.container).getAttribute('aria-expanded'), 'true')
    assert.equal(foldOf(m.container).getAttribute('title'), 'Collapse')
    await click(foldOf(m.container))
    assert.equal(foldedOf(m.container), true, 'the stylesheet collapses the bar, the composition row, and the chart')
    assert.equal(clippedOf(m.container), true, 'the moving row clips its content to the shrinking box')
    assertElementCount(m.container, '.lc-psec-current', 1, 'the headline stays')
    assertElementCount(m.container, '.lc-psec-stat', 4, 'the buttons stay mounted; only the stylesheet folds their text away')
    assert.equal(foldOf(m.container).getAttribute('aria-expanded'), 'false')
    assert.equal(foldOf(m.container).getAttribute('title'), 'Expand')
    await m.unmount()

    const reopened = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    assert.equal(foldOf(reopened.container).getAttribute('aria-expanded'), 'false', 'the choice outlives the unmount')
    assert.equal(foldedOf(reopened.container), true)
    await click(foldOf(reopened.container))
    assert.equal(foldOf(reopened.container).getAttribute('aria-expanded'), 'true')
    assert.equal(foldedOf(reopened.container), false)
    await reopened.unmount()
    localStorage.clear()
  })

  test('the fold motion clips only while the row animates, then releases the chart', async () => {
    localStorage.clear()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    const row = (): HTMLElement => query(m.container, '.lc-psec-collapsible')
    const clipped = (): boolean => clippedOf(m.container)
    const settle = async (target: HTMLElement): Promise<void> => {
      await act(async () => {
        target.dispatchEvent(new Event('transitionend', { bubbles: true }))
      })
    }
    await click(query(m.container, '.lc-psec-fold'))
    await settle(row())
    assert.equal(clipped(), true, 'a settled folded row stays clipped so the chart never paints over the headline')
    await click(query(m.container, '.lc-psec-fold'))
    assert.equal(clipped(), true, 'an unfolding row clips until it settles')
    await settle(query(m.container, '.lc-psec-collapsible-body'))
    assert.equal(clipped(), true, 'the content’s own fade never releases the row')
    await settle(row())
    assert.equal(clipped(), false, 'the settled expanded row leaves the chart tooltip unclipped')
    await m.unmount()
    localStorage.clear()
  })

  test('a row that never reports its transition still settles', async () => {
    localStorage.clear()
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    await click(query(m.container, '.lc-psec-fold'))
    await click(query(m.container, '.lc-psec-fold'))
    assert.equal(clippedOf(m.container), true, 'the unfolding row clips while it waits to settle')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 700))
    })
    assert.equal(clippedOf(m.container), false, 'the settle window releases the clip without a transitionend')
    await m.unmount()
    localStorage.clear()
  })

  test('reduced motion unfolds without a clipping window', async () => {
    localStorage.clear()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    await click(query(m.container, '.lc-psec-fold'))
    await click(query(m.container, '.lc-psec-fold'))
    assert.equal(clippedOf(m.container), false, 'a reduced-motion unfold needs no clipping window')
    await m.unmount()
    localStorage.clear()
  })

  test('a blocked storage starts unfolded and still folds for this mount', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    })
    const Section = section()
    const m = await mount(h(Section, { sessionId: 's1', useProjection: projectionsOf(fullHead()) }))
    await flush()
    const fold = (): HTMLElement => query(m.container, '.lc-psec-fold')
    assert.equal(fold().getAttribute('aria-expanded'), 'true')
    await click(fold())
    assert.equal(fold().getAttribute('aria-expanded'), 'false')
    assert.equal(query(m.container, '.lc-psec').classList.contains('lc-psec-folded'), true)
    await m.unmount()
  })

  test('the folded modifier collapses the chart row inside a clipped, animatable box', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/contextPanel.css'), 'utf8')
    assert.match(css, /\.lc-psec-collapsible\s*\{[^}]*grid-template-rows:\s*1fr;/, 'the expanded row is the natural content height')
    assert.match(css, /\.lc-psec-collapsible\s*\{[^}]*transition:\s*grid-template-rows[^}]*margin-top/, 'the row height and its fold gap animate together')
    assert.match(css, /\.lc-psec-folded \.lc-psec-collapsible\s*\{[^}]*grid-template-rows:\s*0fr[^}]*margin-top:\s*-5px;/, 'folding collapses the row and the gap it leaves behind')
    assert.match(css, /\.lc-psec-collapsible-body\s*\{[^}]*min-height:\s*0;/, 'the grid item may shrink under its content')
    assert.match(css, /\.lc-psec-collapsible-clip > \.lc-psec-collapsible-body\s*\{\s*overflow:\s*hidden;/, 'only the motion window clips')
    assert.match(css, /\.lc-psec-folded \.lc-psec-collapsible-body\s*\{[^}]*visibility:\s*hidden;/, 'a folded row leaves the tab order and the accessibility tree at rest')
    assert.match(css, /\.lc-psec-collapsible-body\s*\{[^}]*transition:[^}]*visibility/, 'the row hides only once it settles')
    assert.match(css, /\.lc-psec-foot-fold\s*\{[^}]*grid-template-rows:\s*1fr;[^}]*transition:\s*grid-template-rows/, 'the stats row animates its height')
    assert.match(css, /\.lc-psec-foot-body\s*\{[^}]*min-height:\s*0;/, 'the stats row may shrink under its content')
    assert.match(css, /\.lc-psec-foot-fold-clip\s*\{\s*overflow:\s*hidden;/, 'the stats row clips only while it moves')
    assert.match(css, /\.lc-psec-foot\s*\{[^}]*transition:[^}]*margin-top/, 'the stats row closes its own gap')
    assert.match(css, /\.lc-psec-folded \.lc-psec-foot\s*\{[^}]*margin-top:\s*-5px;/, 'the folded stats row takes no vertical space')
    assert.match(css, /\.lc-psec-folded \.lc-psec-foot-fold\s*\{[^}]*grid-template-rows:\s*0fr;/, 'the folded stats row collapses to zero height')
    assert.match(css, /\.lc-psec-foot-body\s*\{[^}]*transition:[^}]*visibility/, 'the stats row hides only once it settles')
    assert.match(css, /\.lc-psec-folded \.lc-psec-foot-body\s*\{[^}]*visibility:\s*hidden;/, 'a folded section hides its stat text')
    assert.match(css, /\.lc-psec-current\s*\{[^}]*align-items:\s*center;[^}]*min-height:\s*var\(--lc-psec-fold\);/, 'the headline row keeps one height and vertical alignment in both states')
    assert.match(css, /\.lc-psec-current\s*\{[^}]*transition:[^}]*margin-right[^}]*padding-right/, 'the headline row animates its lane width')
    assert.match(css, /\.lc-psec-folded \.lc-psec-current\s*\{[^}]*margin-right:\s*calc\(var\(--lc-psec-fold\) - var\(--lc-psec-rail\)\);/, 'the folded headline stops at the shifted chevron lane')
    assert.match(css, /\.lc-psec-folded \.lc-psec-current\s*\{[^}]*padding-right:\s*calc\(5px \+ var\(--lc-psec-rail\)\);/, 'the folded headline keeps its data where the expanded arrow gap put it')
    assert.match(css, /\.lc-psec-current \.lc-psec-arrow\s*\{[^}]*transition:[^}]*width[^}]*opacity[^}]*margin-left/, 'the headline chevron shrinks and fades during the fold')
    assert.match(css, /\.lc-psec-folded \.lc-psec-current \.lc-psec-arrow\s*\{[^}]*opacity:\s*0;/, 'the folded headline hides its own chevron')
    assert.match(css, /\.lc-psec-fold\s*\{[^}]*transition:[^}]*top[^}]*transform/, 'the fold button glides between the footer and the headline')
    assert.match(css, /\.lc-psec-folded \.lc-psec-fold\s*\{[^}]*top:\s*calc\(-1 \* var\(--lc-psec-fold\)\);[^}]*transform:\s*none;/, 'the folded button sits in the headline chevron lane')
    assert.match(css, /\.lc-psec-folded \.lc-psec-fold svg\s*\{\s*transform:\s*rotate\(180deg\);/, 'the arrow turns over as the row folds')
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.lc-psec-collapsible/, 'reduced motion drops the row transition')
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.lc-psec-foot-fold/, 'reduced motion drops the stats row transition')
  })
  test('the stats row keeps its separators at every width and anchors the fold arrow outside the flow', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/contextPanel.css'), 'utf8')
    const sepRules = [...css.matchAll(/\.lc-psec-sep[^{]*\{([^}]*)\}/g)].map(match => match[1])
    assert.ok(sepRules.length > 0, 'the separators keep a rule of their own')
    for (const body of sepRules) assert.doesNotMatch(body, /display\s*:/, 'no pane width may hide a separator')
    assert.match(css, /\.lc-psec-foot\s*\{[^}]*position:\s*relative/, 'the row is the arrow’s containing block')
    assert.match(css, /\.lc-psec-fold\s*\{[^}]*position:\s*absolute/, 'the arrow never takes a line of its own')
  })

  test('both row chevrons fill the fold button lane and share its right edge', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/styles/contextPanel.css'), 'utf8')
    assert.match(css, /\.lc-psec\s*\{[^}]*--lc-psec-fold:\s*24px;/, 'the section owns one chevron lane width')
    assert.match(css, /\.lc-psec\s*\{[^}]*--lc-psec-rail:\s*4px;/, 'the chevron lane overhangs the content edge to meet the session panel controls')
    assert.match(css, /\.lc-psec-arrow\s*\{[^}]*width:\s*var\(--lc-psec-fold\);/, 'each row chevron fills the lane')
    assert.match(css, /\.lc-psec-arrow\s*\{[^}]*transform:\s*translateX\(var\(--lc-psec-rail\)\);/, 'each row chevron lands on the session panel control column')
    assert.match(css, /\.lc-psec-arrow\s*\{[^}]*height:\s*14px;/, 'the glyph keeps the activity icon height inside the lane')
    assert.match(css, /\.lc-psec-fold\s*\{[^}]*right:\s*calc\(-1 \* var\(--lc-psec-rail\)\);/, 'the fold button shares the same control column')
    assert.match(css, /\.lc-psec-current\s*\{[^}]*margin:\s*0 -4px;\s*padding:\s*2px 4px;/, 'the headline row keeps its four-pixel content inset')
    assert.match(css, /\.lc-psec-steps\s*\{[^}]*margin:\s*0 -4px;\s*padding:\s*2px 4px;/, 'the timeline row keeps its four-pixel content inset')
    assert.match(css, /\.lc-psec-foot\s*\{[^}]*padding:\s*0 calc\(var\(--lc-psec-fold\) \+ 2px\) 0 4px;/, 'the foot reserves the same lane for the fold button')
  })
})
