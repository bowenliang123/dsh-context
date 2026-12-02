import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import { shiftDayKey } from '../../../src/shared/days'
import {
  TODAY, calendarDay, panelSummaryRaw as summaryRaw, panelSummaryValue as summaryValueFor, stubPanelRoutes,
} from '../overview.fixtures'
import { click, query, queryAll, settle } from '../helpers/kit'
import { makeCtx, openPanel } from './overviewPanelHarness'

describe('OverviewPanel host day axis', () => {
  test('the day axis follows the host day key, not the browser date', async () => {
    const hostToday = shiftDayKey(TODAY, 1)
    assert.ok(hostToday !== null)
    const hostFrom = shiftDayKey(hostToday, -6)
    assert.ok(hostFrom !== null)
    stubPanelRoutes({
      summary: (body) => ({
        ...summaryValueFor(body),
        summary: summaryRaw({ window: { start: 0, end: null, from: hostFrom, to: hostToday } }),
      }),
      days: () => ({
        revision: 'rev-host-day',
        pricingReady: true,
        today: hostToday,
        days: [
          { key: TODAY, tokens: 30, sessions: 1, costUsd: null },
          { key: hostToday, tokens: 40, sessions: 1, costUsd: null },
        ],
      }),
    })
    const { m } = await openPanel(makeCtx())
    await settle(5)
    const columns = queryAll(m.container, '.lc-ov-usage-col')
      .map(el => (el.getAttribute('data-lc-tip') ?? '').split('\n')[0])
    assert.equal(columns[columns.length - 1], hostToday, 'the chart ends on the host day')
    const plotted = queryAll(m.container, '.lc-ov-usage-value').reduce((sum, el) => sum + Number(el.textContent), 0)
    assert.equal(plotted, 70, 'the host day bucket is plotted')
    assert.deepEqual(
      queryAll(m.container, '.lc-dp-half').map(el => el.textContent),
      [hostFrom, hostToday],
      'the pill names the same host window the chart plots',
    )
    assert.ok(
      queryAll<HTMLButtonElement>(m.container, 'button.lc-heat-cell')
        .some(cell => cell.getAttribute('aria-label')?.startsWith(hostToday)),
      'the heatmap offers the host day',
    )
    await click(query(m.container, '.lc-dp-trigger'))
    const hostCell = calendarDay(hostToday)
    assert.ok(!hostCell.className.includes('lc-dp-future'), 'the picker lets the host day through')
    assert.ok(hostCell.className.includes('lc-dp-today'), 'the host day is the picker’s today')
    await m.unmount()
  })
})
