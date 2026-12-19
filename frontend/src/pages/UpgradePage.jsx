import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { dateOnly, intlLocale, t, useLocale } from '../i18n'
import { apiMessage } from '../api'
import {
  Badge,
  Card,
  CardTitle,
  ConfirmDialog,
  HeroBand,
  Icon,
  TableShell,
  btnGhost,
  btnPrimary,
  thCls,
} from '../components/ui'
import { Loading } from '../components/States'
import heroPoster from '../assets/brand/nen1.jpg'
import heroVideo from '../assets/brand/video1.mp4'
import { PlanBadge, PlanStatusLine, UpgradeDialog, formatVnd, planCredits, usePlan } from '../plan'

const PLAN_FEATURES = {
  free: [
    'freeFeatureMode1',
    'freeFeatureMonthly',
    'aiAllowance',
    'freeFeatureResults',
    'freeFeatureSql',
  ],
  pro: ['proFeatureMode2', 'aiAllowance', 'proFeatureSame', 'proFeatureResults'],
}

function PlanCard({ id, data, onUpgrade, onRenew, onDowngrade }) {
  const pro = id === 'pro'
  const isCurrent = data.plan === id
  let action
  if (isCurrent && pro && data.can_renew)
    action = (
      <button type="button" className={`${btnPrimary} w-full`} onClick={onRenew}>
        {t('ui.plan.renew')}
      </button>
    )
  else if (isCurrent)
    action = (
      <p className="flex items-center justify-center gap-2 rounded-lg border border-edge bg-elev/60 px-4 py-2.5 text-sm font-semibold text-sub">
        <Icon name="check" className="h-4 w-4" />
        {t('ui.plan.currentPlan')}
      </p>
    )
  else if (pro)
    action = (
      <button type="button" className={`${btnPrimary} w-full`} onClick={onUpgrade}>
        <Icon name="spark" className="h-4 w-4" />
        {t('ui.plan.upgrade')}
      </button>
    )
  else
    action = (
      <button type="button" className={`${btnGhost} w-full`} onClick={onDowngrade}>
        {t('ui.plan.switchToFree')}
      </button>
    )
  return (
    <section
      aria-labelledby={`plan-${id}`}
      className={`surface-card relative flex flex-col rounded-2xl border p-6 ${pro ? 'border-violet-400/40' : 'border-edge'} ${isCurrent ? 'ring-2 ring-cyan-400/40' : ''}`}
    >
      {pro && (
        <span className="absolute right-5 top-5">
          <Badge tone="violet">{t('ui.plan.recommended')}</Badge>
        </span>
      )}
      <h2 id={`plan-${id}`} className="text-xl font-bold text-ink">
        {pro ? 'Pro' : 'Free'}
      </h2>
      <p className="mt-1 text-sm text-sub">{t(`ui.plan.${id}Description`)}</p>
      <p className="mt-5 flex items-baseline gap-1.5">
        <span className="text-3xl font-bold tabular-nums text-ink">
          {formatVnd(pro ? data.price_vnd : 0)}
        </span>
        {pro && (
          <span className="text-sm text-mute">{t('ui.plan.perDays', { days: data.pro_days })}</span>
        )}
      </p>
      <ul className="mt-5 flex-1 space-y-2.5 text-sm text-sub">
        {PLAN_FEATURES[id].map((key) => (
          <li key={key} className="flex items-start gap-2.5">
            <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
            <span>
              {t(`ui.plan.${key}`, {
                limit: data.free_limit,
                ...planCredits(data, id),
              })}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-6">{action}</div>
      {isCurrent && pro && !data.can_renew && data.renew_opens_at && (
        <p className="mt-2 text-center text-xs text-mute">
          {t('ui.plan.renewOpens', { date: dateOnly(data.renew_opens_at) })}
        </p>
      )}
    </section>
  )
}

function PaymentHistory({ history }) {
  return (
    <Card className="overflow-hidden">
      <CardTitle title={t('ui.plan.historyTitle')} />
      {history.length === 0 ? (
        <p className="px-5 py-4 text-sm text-sub">{t('ui.plan.historyEmpty')}</p>
      ) : (
        <TableShell>
          <thead>
            <tr>
              <th className={`${thCls} px-4 py-2.5`}>{t('ui.plan.date')}</th>
              <th className={`${thCls} px-4 py-2.5`}>{t('ui.plan.change')}</th>
              <th className={`${thCls} px-4 py-2.5 text-right`}>{t('ui.plan.amount')}</th>
              <th className={`${thCls} px-4 py-2.5`}>{t('ui.plan.validUntil')}</th>
            </tr>
          </thead>
          <tbody>
            {history.map((row, index) => (
              <tr key={`${row.at}-${index}`} className="border-b border-edge/60 last:border-0">
                <td className="px-4 py-2.5 text-sub">{dateOnly(row.at)}</td>
                <td className="px-4 py-2.5 text-ink">{t(`ui.plan.kind.${row.kind}`)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-ink">
                  {formatVnd(row.amount_vnd)}
                </td>
                <td className="px-4 py-2.5 text-sub">
                  {row.pro_until ? dateOnly(row.pro_until) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </TableShell>
      )}
    </Card>
  )
}

export default function UpgradePage() {
  useLocale()
  const { status, data, reload, cancel } = usePlan()
  const [dialog, setDialog] = useState(null)
  const [confirmFree, setConfirmFree] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const cancelId = useRef(null)
  const sending = useRef(false)
  const switchToFree = async () => {
    if (sending.current) return
    sending.current = true
    setSwitching(true)
    setFailure('')
    try {
      await cancel(cancelId.current)
      setNotice(t('ui.plan.switchedToFree'))
      setConfirmFree(false)
    } catch (error) {
      setFailure(apiMessage(error))
      setConfirmFree(false)
    } finally {
      sending.current = false
      setSwitching(false)
    }
  }
  let body
  if (status === 'unavailable')
    body = (
      <Card className="p-5 text-sm text-sub">
        <p>{t('ui.plan.unavailable')}</p>
        <Link
          to="/dashboard"
          className="mt-3 inline-block font-medium text-cyan-300 hover:underline"
        >
          {t('nav.dashboard')}
        </Link>
      </Card>
    )
  else if (status === 'error')
    body = (
      <Card className="flex flex-wrap items-center gap-3 p-5 text-sm text-sub">
        {t('ui.plan.loadError')}
        <button type="button" className={btnGhost} onClick={reload}>
          {t('common.retry')}
        </button>
      </Card>
    )
  else if (status !== 'ready') body = <Loading label={t('common.loading')} />
  else
    body = (
      <>
        <Card>
          <CardTitle title={t('ui.plan.currentPlanTitle')}>
            <PlanBadge plan={data.plan} />
          </CardTitle>
          <div className="space-y-1 p-5 text-sm">
            <p className="font-semibold text-ink">
              {data.plan === 'pro'
                ? t('ui.plan.proPlan', {
                    price: data.price_vnd.toLocaleString(intlLocale()),
                    days: data.pro_days,
                  })
                : t('ui.plan.freePlan', { limit: data.free_limit })}
            </p>
            <p className="text-sub">
              <PlanStatusLine data={data} />
            </p>
          </div>
        </Card>

        {(notice || failure) && (
          <p
            role={failure ? 'alert' : 'status'}
            className={`rounded-md border p-3 text-sm ${failure ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : 'border-edge bg-elev/60 text-sub'}`}
          >
            {failure || notice}
          </p>
        )}

        <div className="grid gap-5 md:grid-cols-2">
          <PlanCard
            id="free"
            data={data}
            onDowngrade={() => {
              cancelId.current = crypto.randomUUID()
              setNotice('')
              setConfirmFree(true)
            }}
          />
          <PlanCard
            id="pro"
            data={data}
            onUpgrade={() => {
              setNotice('')
              setDialog('purchase')
            }}
            onRenew={() => {
              setNotice('')
              setDialog('renewal')
            }}
          />
        </div>

        <PaymentHistory history={data.history} />

        <UpgradeDialog
          open={dialog !== null}
          renewal={dialog === 'renewal'}
          onClose={() => setDialog(null)}
        />
        <ConfirmDialog
          open={confirmFree}
          title={t('ui.plan.switchConfirmTitle')}
          confirmLabel={t('ui.plan.switchToFree')}
          busy={switching}
          onConfirm={switchToFree}
          onCancel={() => setConfirmFree(false)}
        >
          {t('ui.plan.switchConfirmBody')}
        </ConfirmDialog>
      </>
    )
  return (
    <>
      <HeroBand
        wide
        eyebrow={t('ui.plan.eyebrow')}
        title={t('ui.plan.pageTitle')}
        subtitle={t('ui.plan.pageSubtitle')}
        videoSrc={heroVideo}
        videoPoster={heroPoster}
      />
      <div className="content-wrap space-y-6 py-8">{body}</div>
    </>
  )
}
