import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { BalanceSource, PlatformBalanceEntry, PlatformBalances } from '../../shared/types'
import { balanceEntriesOf, readPlatformBalances } from '../balance'
import { IconCheck, IconChevronDown } from '../primitives'
import type { ContextSettings } from '../settings'
import type { ViewKit } from '../viewkit'
import { HIDDEN_PANEL, useAnchoredPanel } from './anchoredPanel'
import { useEscapeClose } from './escapeClose'

const USAGE_URL = 'https://platform.deepseek.com/usage'

const PANEL_ID = 'lc-bal-panel'

const SOURCES: readonly BalanceSource[] = ['account', 'api']

const LABELS: Record<BalanceSource, string> = { account: 'balance.account', api: 'balance.api' }

const ROWS = [
  ['balance.total', 'total'],
  ['balance.toppedUp', 'toppedUp'],
  ['balance.granted', 'granted'],
] as const

type BalanceField = (typeof ROWS)[number][1]

function symbolOf(currency: string): string {
  if (currency === 'CNY') return '¥'
  if (currency === 'USD') return '$'
  return `${currency} `
}

function floorFormat(fractionDigits: number): Intl.NumberFormat {
  return new Intl.NumberFormat('en-US', { useGrouping: false, minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits, roundingMode: 'floor' } as Intl.NumberFormatOptions)
}

const CENTS_FORMAT = floorFormat(2)
const SUB_CENT_FORMAT = floorFormat(20)

function scaledUnits(format: Intl.NumberFormat, amount: number): bigint {
  return BigInt(format.format(amount).replace('.', ''))
}

function centsOf(amount: number): number {
  return Number(scaledUnits(CENTS_FORMAT, amount))
}

const ONE_CENT = scaledUnits(SUB_CENT_FORMAT, 0.01)

function money(entry: PlatformBalanceEntry, field: BalanceField): string {
  const amount = entry[field]
  const cents = field === 'total' ? centsOf(entry.granted) + centsOf(entry.toppedUp) : centsOf(amount)
  const symbol = symbolOf(entry.currency)
  if (cents === 0 && amount > 0) {
    const fullCent = field === 'total' && scaledUnits(SUB_CENT_FORMAT, entry.granted) + scaledUnits(SUB_CENT_FORMAT, entry.toppedUp) >= ONE_CENT
    return `${fullCent ? '' : '<'}${symbol}0.01`
  }
  return `${symbol}${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`
}

function joinedMoney(entries: PlatformBalanceEntry[], field: BalanceField): string {
  return entries.map(entry => money(entry, field)).join(' + ')
}

interface SourceRow {
  source: BalanceSource
  entries: PlatformBalanceEntry[]
}

export function makeBalanceCapsule(kit: ViewKit, settings: ContextSettings): () => ReactElement | null {
  const { t } = kit
  const subscribeSettings = settings.store.subscribe.bind(settings.store)
  return function BalanceCapsule(): ReactElement | null {
    const [balances, setBalances] = useState<PlatformBalances | null>(() =>
      readPlatformBalances(v => {
        setBalances(v)
      }),
    )
    const configured = useSyncExternalStore(subscribeSettings, () => settings.balanceSource())
    const [picked, setPicked] = useState<BalanceSource | null>(null)
    const [open, setOpen] = useState(false)
    const triggerRef = useRef<HTMLButtonElement | null>(null)
    const panelRef = useRef<HTMLDivElement | null>(null)
    const close = (): void => {
      setOpen(false)
    }
    useEscapeClose(open, close)
    const spot = useAnchoredPanel(open, triggerRef, panelRef, close)
    const measured = spot !== null
    useEffect(() => {
      if (!open || !measured) return
      panelRef.current?.focus()
    }, [open, measured])

    const rows: SourceRow[] = []
    for (const source of SOURCES) {
      const entries = balanceEntriesOf(balances?.[source] ?? null)
      if (entries.length > 0) rows.push({ source, entries })
    }

    if (rows.length === 0) return null
    const preferred = picked ?? configured
    const current = rows.find(row => row.source === preferred) ?? rows[0]

    const select = (next: BalanceSource): void => {
      setPicked(next)
      setOpen(false)
      triggerRef.current?.focus()
      const state = settings.store.getSnapshot()
      if (state.status === 'ready' && state.writable) settings.set('balanceSource', next)
    }

    const toggle = (): void => {
      if (open) {
        setOpen(false)
        return
      }
      setOpen(true)
    }

    return (
      <div className="lc-bal">
        <button ref={triggerRef} type="button" className="lc-ov-balance" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? PANEL_ID : undefined} onClick={toggle}>
          {rows.length > 1 ? <IconChevronDown className={`lc-ov-balance-caret${open ? ' lc-ov-balance-caret-open' : ''}`} size={12} /> : null}
          <span className="lc-ov-balance-label">{t(LABELS[current.source])}</span>
          <span className="lc-ov-balance-value">{joinedMoney(current.entries, 'total')}</span>
        </button>
        {open
          ? createPortal(
              <div ref={panelRef} id={PANEL_ID} tabIndex={-1} className="lc-tip lc-bal-panel" role="dialog" aria-label={t('balance.title')} style={spot ?? HIDDEN_PANEL}>
                {rows.map(({ source, entries }) => (
                  <button
                    key={source}
                    type="button"
                    className={`lc-bal-option${source === current.source ? ' lc-bal-option-on' : ''}`}
                    aria-pressed={source === current.source}
                    onClick={() => {
                      select(source)
                    }}
                  >
                    <span className="lc-bal-option-head">
                      <span className="lc-bal-option-name">{t(LABELS[source])}</span>
                      {source === current.source ? <IconCheck className="lc-bal-option-check" size={12} /> : null}
                    </span>
                    <span className="lc-bal-rows">
                      {ROWS.map(([label, field]) => (
                        <span key={label} className="lc-bal-row">
                          <span className="lc-bal-row-label">{t(label)}</span>
                          <span className="lc-bal-row-value">{joinedMoney(entries, field)}</span>
                        </span>
                      ))}
                    </span>
                  </button>
                ))}
                <a className="lc-bal-usage" href={USAGE_URL} target="_blank" rel="noreferrer">
                  {t('balance.usage')}
                </a>
              </div>,
              document.body,
            )
          : null}
      </div>
    )
  }
}
