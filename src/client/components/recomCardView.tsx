import { useId, useState, type ReactElement } from 'react'
import type { RecomRead, RecomText } from '../../shared/recoms'
import { IconShare } from '../primitives'
import type { ClientCtx, LocaleService } from '../services'
import type { ViewKit } from '../viewkit'

type IconStatus = 'loading' | 'loaded' | 'failed'

export function RecomCardView({ kit, ctx, read }: { kit: ViewKit; ctx: ClientCtx; read: RecomRead }): ReactElement {
  const { t } = kit
  kit.useLocaleTick()
  const localeSvc = ctx.locale as LocaleService | undefined
  const locale = typeof localeSvc?.getLocale === 'function' && localeSvc.getLocale().active === 'zh' ? 'zh' : 'en'
  const [loaded, setLoaded] = useState<{ read: RecomRead; status: IconStatus } | null>(null)
  const iconState: IconStatus = loaded !== null && loaded.read === read ? loaded.status : 'loading'
  const tooltipId = useId()
  const { recom, degraded } = read
  const text = (value: RecomText): string => value[locale]
  return (
    <a className={`lc-card lc-recom${degraded ? ' lc-recom-degraded' : ''}`} href={recom.url} target="_blank" rel="noreferrer" aria-describedby={tooltipId}>
      <div className="lc-recom-link">
        <span className="lc-recom-sponsor">{t('recom.sponsor')}</span>
        <div className="lc-recom-main">
          <div className={`lc-recom-mark${iconState === 'loaded' ? ' lc-recom-mark-loaded' : ''}`}>
            <span className="lc-recom-fallback" aria-hidden="true">
              {recom.name.charAt(0).toUpperCase()}
            </span>
            {iconState !== 'failed' ? (
              <img
                src={recom.icon}
                alt=""
                onLoad={() => {
                  setLoaded({ read, status: 'loaded' })
                }}
                onError={() => {
                  setLoaded({ read, status: 'failed' })
                }}
              />
            ) : null}
          </div>
          <div className="lc-recom-copy">
            <div className="lc-recom-brand">
              <span>{recom.name}</span>
            </div>
            <div className="lc-recom-slogan">{text(recom.slogan)}</div>
          </div>
        </div>
        <div className="lc-recom-promo">
          <span className="lc-recom-spark" aria-hidden="true">
            ✦
          </span>
          <span>{text(recom.promotion)}</span>
        </div>
        <IconShare size={14} className="lc-recom-arrow" />
      </div>
      <div className="lc-recom-tooltip" role="tooltip" id={tooltipId}>
        {text(recom.tooltip)}
      </div>
    </a>
  )
}
