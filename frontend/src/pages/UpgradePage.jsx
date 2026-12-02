import { useState } from 'react'
import { dateOnly, intlLocale, t, useLocale } from '../i18n'
import {
  Badge,
  Card,
  CardTitle,
  HeroBand,
  Icon,
  TableShell,
  btnGhost,
  btnPrimary,
  thCls,
} from '../components/ui'
import heroPoster from '../assets/brand/nen1.jpg'
import heroVideo from '../assets/brand/video1.mp4'
import {
  DEMO_FREE_SESSIONS,
  DEMO_PRO_DAYS,
  DEMO_PRO_PRICE_VND,
  DEMO_USAGE_HISTORY,
  DEMO_USED_TODAY,
  DemoTag,
  PlanBadge,
  UpgradeDialog,
  UsageMeter,
  formatVnd,
  useDemoPlan,
} from '../demo/freePro'

const PLAN_FEATURES = {
  free: ['freeFeatureMode1', 'freeFeatureLimit', 'freeFeatureResults', 'freeFeatureSql'],
  pro: ['proFeatureMode2', 'proFeatureUnlimited', 'proFeatureSame', 'proFeatureResults'],
}

function PlanCard({ id, current, onUpgrade, onDowngrade }) {
  const pro = id === 'pro'
  const isCurrent = current === id
  return (
    <section
      aria-labelledby={`plan-${id}`}
      className={`surface-card relative flex flex-col rounded-2xl border p-6 ${pro ? 'border-violet-400/40' : 'border-edge'} ${isCurrent ? 'ring-2 ring-cyan-400/40' : ''}`}
    >
      {pro && (
        <span className="absolute right-5 top-5">
          <Badge tone="violet">{t('ui.demo.recommended')}</Badge>
        </span>
      )}
      <h2 id={`plan-${id}`} className="text-xl font-bold text-ink">
        {pro ? 'Pro' : 'Free'}
      </h2>
      <p className="mt-1 text-sm text-sub">{t(`ui.demo.${id}Description`)}</p>
      <p className="mt-5 flex items-baseline gap-1.5">
        <span className="text-3xl font-bold tabular-nums text-ink">
          {pro ? formatVnd(DEMO_PRO_PRICE_VND) : formatVnd(0)}
        </span>
        {pro && (
          <span className="text-sm text-mute">{t('ui.demo.perDays', { days: DEMO_PRO_DAYS })}</span>
        )}
      </p>
      <ul className="mt-5 flex-1 space-y-2.5 text-sm text-sub">
        {PLAN_FEATURES[id].map((key) => (
          <li key={key} className="flex items-start gap-2.5">
            <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
            <span>{t(`ui.demo.${key}`, { count: DEMO_FREE_SESSIONS })}</span>
          </li>
        ))}
      </ul>
      <div className="mt-6">
        {isCurrent ? (
          <p className="flex items-center justify-center gap-2 rounded-lg border border-edge bg-elev/60 px-4 py-2.5 text-sm font-semibold text-sub">
            <Icon name="check" className="h-4 w-4" />
            {t('ui.demo.currentPlan')}
          </p>
        ) : pro ? (
          <button type="button" className={`${btnPrimary} w-full`} onClick={onUpgrade}>
            <Icon name="spark" className="h-4 w-4" />
            {t('ui.demo.upgrade')}
          </button>
        ) : (
          <button type="button" className={`${btnGhost} w-full`} onClick={onDowngrade}>
            {t('ui.demo.switchToFree')}
          </button>
        )}
      </div>
    </section>
  )
}

export default function UpgradePage() {
  useLocale()
  const [plan, setPlan, meta] = useDemoPlan()
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const pro = plan === 'pro'
  const downgrade = () => {
    setPlan('free')
    setNotice(t('ui.demo.switchedToFree'))
  }
  return (
    <>
      <HeroBand
        wide
        eyebrow={t('ui.demo.eyebrow')}
        title={t('ui.demo.pageTitle')}
        subtitle={t('ui.demo.pageSubtitle')}
        videoSrc={heroVideo}
        videoPoster={heroPoster}
        aside={<DemoTag />}
      />
      <div className="content-wrap space-y-6 py-8">
        <Card>
          <CardTitle title={t('ui.demo.currentPlanTitle')}>
            <PlanBadge plan={plan} />
          </CardTitle>
          <div className="grid gap-5 p-5 sm:grid-cols-[1fr_minmax(0,18rem)] sm:items-center">
            <div className="space-y-1 text-sm">
              <p className="font-semibold text-ink">
                {pro
                  ? t('ui.demo.proPlan', {
                      price: DEMO_PRO_PRICE_VND.toLocaleString(intlLocale()),
                      days: DEMO_PRO_DAYS,
                    })
                  : t('ui.demo.freePlan', { count: DEMO_FREE_SESSIONS })}
              </p>
              {pro && meta ? (
                <p className="text-sub">
                  {t('ui.demo.validUntilLine', { date: dateOnly(meta.expiresAt) })} ·{' '}
                  <span className="font-mono text-xs">{meta.orderId}</span>
                </p>
              ) : (
                <p className="text-sub">{t('ui.demo.freeNotice', { count: DEMO_FREE_SESSIONS })}</p>
              )}
            </div>
            {pro ? (
              <p className="text-sm text-violet-200">{t('ui.demo.proUnlocked')}</p>
            ) : (
              <UsageMeter used={DEMO_USED_TODAY} limit={DEMO_FREE_SESSIONS} />
            )}
          </div>
        </Card>

        {notice && (
          <p
            role="status"
            className="rounded-md border border-edge bg-elev/60 p-3 text-sm text-sub"
          >
            {notice}
          </p>
        )}

        <div className="grid gap-5 md:grid-cols-2">
          <PlanCard id="free" current={plan} onDowngrade={downgrade} />
          <PlanCard
            id="pro"
            current={plan}
            onUpgrade={() => {
              setNotice('')
              setOpen(true)
            }}
          />
        </div>

        <Card className="overflow-hidden">
          <CardTitle title={t('ui.demo.usageTitle')}>
            <DemoTag />
          </CardTitle>
          <TableShell>
            <thead>
              <tr>
                <th className={`${thCls} px-4 py-2.5`}>{t('ui.demo.date')}</th>
                <th className={`${thCls} px-4 py-2.5`}>{t('ui.demo.mode')}</th>
                <th className={`${thCls} px-4 py-2.5 text-right`}>{t('ui.demo.sessions')}</th>
              </tr>
            </thead>
            <tbody>
              {DEMO_USAGE_HISTORY.map((row) => (
                <tr
                  key={`${row.date}-${row.mode}`}
                  className="border-b border-edge/60 last:border-0"
                >
                  <td className="px-4 py-2.5 text-sub">{dateOnly(row.date)}</td>
                  <td className="px-4 py-2.5 text-ink">
                    {row.mode === 'ai' ? t('ui.mode.aiTitle') : t('ui.mode.bankTitle')}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-ink">{row.sessions}</td>
                </tr>
              ))}
            </tbody>
          </TableShell>
          <p className="border-t border-edge/70 px-4 py-3 text-xs text-mute">
            {t('ui.demo.usageNote')}
          </p>
        </Card>

        <UpgradeDialog
          open={open}
          onClose={() => {
            setOpen(false)
          }}
        />
      </div>
    </>
  )
}
