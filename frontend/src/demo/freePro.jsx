import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { dateOnly, intlLocale, t, useLocale } from '../i18n'
import { Badge, Card, CardTitle, Icon, Modal, btnGhost, btnPrimary } from '../components/ui'
import { ActionSpinner } from '../components/States'

// Free/Pro is a UI-only demo simulation (DECISIONS-FINAL: no backend route,
// table, migration or payment). Everything below is client state or static
// sample data, and every surface is labelled DEMO.

export const DEMO_FREE_SESSIONS = 5
export const DEMO_PRO_PRICE_VND = 99000
export const DEMO_PRO_DAYS = 30
export const DEMO_PLAN_KEY = 'dbcas_demo_plan'
export const DEMO_PLAN_META_KEY = 'dbcas_demo_plan_meta'
const DEMO_PROCESSING_MS = 900

// Static sample: monthly revenue and operating cost in VND.
export const DEMO_COST_SAMPLE = [
  { month: '2026-06', revenue: 99000, ai: 46000, hosting: 38000 },
  { month: '2026-07', revenue: 99000, ai: 58000, hosting: 38000 },
  { month: '2026-08', revenue: 198000, ai: 71000, hosting: 40000 },
  { month: '2026-09', revenue: 198000, ai: 82000, hosting: 42000 },
  { month: '2026-10', revenue: 297000, ai: 118000, hosting: 48000 },
  { month: '2026-11', revenue: 396000, ai: 131000, hosting: 51000 },
]

// Static sample: AI spend for the latest month split by feature.
export const DEMO_AI_COST_BY_FEATURE = [
  { key: 'grading', calls: 412, cost: 58000 },
  { key: 'generation', calls: 96, cost: 39000 },
  { key: 'explanations', calls: 238, cost: 21000 },
  { key: 'tagging', calls: 150, cost: 13000 },
]

// Static sample: plan distribution of demo accounts.
export const DEMO_PLAN_DISTRIBUTION = { free: 38, pro: 4 }

// Static sample: recent simulated orders (no real customers or payments).
export const DEMO_TRANSACTIONS = [
  { id: 'DEMO-2611-004', date: '2026-11-28', account: 'learner04@demo.invalid', plan: 'pro' },
  { id: 'DEMO-2611-003', date: '2026-11-19', account: 'learner03@demo.invalid', plan: 'pro' },
  { id: 'DEMO-2611-002', date: '2026-11-09', account: 'learner02@demo.invalid', plan: 'pro' },
  { id: 'DEMO-2611-001', date: '2026-11-02', account: 'learner01@demo.invalid', plan: 'pro' },
  { id: 'DEMO-2610-003', date: '2026-10-24', account: 'learner03@demo.invalid', plan: 'pro' },
  { id: 'DEMO-2610-002', date: '2026-10-12', account: 'learner02@demo.invalid', plan: 'pro' },
  { id: 'DEMO-2610-001', date: '2026-10-03', account: 'learner01@demo.invalid', plan: 'pro' },
]

// Static sample: the learner's recent usage shown on the plan page.
export const DEMO_USAGE_HISTORY = [
  { date: '2026-11-30', mode: 'bank', sessions: 2 },
  { date: '2026-11-29', mode: 'bank', sessions: 1 },
  { date: '2026-11-27', mode: 'ai', sessions: 1 },
  { date: '2026-11-25', mode: 'bank', sessions: 3 },
  { date: '2026-11-22', mode: 'bank', sessions: 1 },
]
export const DEMO_USED_TODAY = 2

// The cost report link lives with the demo, not in the six-item product
// administration navigation; the layout appends it while the flag is on.
export const DEMO_ADMIN_LINKS = [{ to: '/admin/costs', label: 'ui.demo.adminNav', icon: 'trend' }]

export function demoFreeProEnabled() {
  // The demo profile enables this by default; an explicit false disables it.
  return import.meta.env.VITE_DEMO_FREE_PRO !== 'false'
}

export function readDemoPlan() {
  try {
    return localStorage.getItem(DEMO_PLAN_KEY) === 'pro' ? 'pro' : 'free'
  } catch {
    return 'free'
  }
}

export function readDemoPlanMeta() {
  try {
    const value = JSON.parse(localStorage.getItem(DEMO_PLAN_META_KEY) || 'null')
    return value && typeof value.orderId === 'string' ? value : null
  } catch {
    return null
  }
}

function newOrderId(now) {
  const stamp = now.toISOString().slice(2, 10).replaceAll('-', '')
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `DEMO-${stamp}-${suffix}`
}

export function setDemoPlan(plan) {
  const value = plan === 'pro' ? 'pro' : 'free'
  let meta = null
  if (value === 'pro') {
    const now = new Date()
    meta = {
      orderId: newOrderId(now),
      activatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + DEMO_PRO_DAYS * 86_400_000).toISOString(),
    }
  }
  try {
    localStorage.setItem(DEMO_PLAN_KEY, value)
    if (meta) localStorage.setItem(DEMO_PLAN_META_KEY, JSON.stringify(meta))
    else localStorage.removeItem(DEMO_PLAN_META_KEY)
  } catch {
    /* plan still changes for this visit */
  }
  window.dispatchEvent(new CustomEvent('dbcas:demo-plan', { detail: { plan: value, meta } }))
  return value
}

export function useDemoPlan() {
  const [state, setState] = useState(() => ({ plan: readDemoPlan(), meta: readDemoPlanMeta() }))
  useEffect(() => {
    const listener = (event) =>
      setState({
        plan: event.detail?.plan === 'pro' ? 'pro' : 'free',
        meta: event.detail?.meta ?? null,
      })
    window.addEventListener('dbcas:demo-plan', listener)
    return () => window.removeEventListener('dbcas:demo-plan', listener)
  }, [])
  return [state.plan, setDemoPlan, state.meta]
}

export function formatVnd(value) {
  return `${Number(value).toLocaleString(intlLocale())} ₫`
}

export function DemoTag() {
  return (
    <Badge tone="teal" className="tracking-wide">
      DEMO
    </Badge>
  )
}

// Compact plan chip for headers and menus.
export function PlanBadge({ plan }) {
  useLocale()
  return plan === 'pro' ? (
    <Badge tone="violet">
      <Icon name="spark" className="h-3 w-3" />
      Pro
    </Badge>
  ) : (
    <Badge tone="gray">Free</Badge>
  )
}

// Simulated checkout: review → processing → receipt. No card details are
// requested and nothing leaves the browser.
export function UpgradeDialog({ open, onClose }) {
  useLocale()
  const [step, setStep] = useState('review')
  const [, upgrade, meta] = useDemoPlan()
  const timer = useRef(null)
  useEffect(() => {
    if (open) setStep('review')
    return () => clearTimeout(timer.current)
  }, [open])
  const confirm = () => {
    setStep('processing')
    timer.current = setTimeout(() => {
      upgrade('pro')
      setStep('done')
    }, DEMO_PROCESSING_MS)
  }
  const busy = step === 'processing'
  const price = formatVnd(DEMO_PRO_PRICE_VND)
  return (
    <Modal
      open={open}
      size="md"
      busy={busy}
      onClose={onClose}
      title={step === 'done' ? t('ui.demo.successTitle') : t('ui.demo.checkoutTitle')}
      description={
        step === 'done'
          ? t('ui.demo.successBody', { days: DEMO_PRO_DAYS })
          : t('ui.demo.checkoutBody')
      }
      footer={
        step === 'done' ? (
          <button type="button" className={btnPrimary} onClick={onClose}>
            {t('ui.demo.done')}
          </button>
        ) : (
          <>
            <button type="button" className={btnGhost} onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button type="button" className={btnPrimary} onClick={confirm} disabled={busy}>
              {busy && <ActionSpinner />}
              {busy ? t('ui.demo.processing') : t('ui.demo.confirmUpgrade', { price })}
            </button>
          </>
        )
      }
    >
      {step === 'done' && meta ? (
        <dl
          data-testid="demo-receipt"
          className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-emerald-400/30 bg-emerald-400/[0.06] p-4 text-sm"
        >
          <dt className="text-mute">{t('ui.demo.orderId')}</dt>
          <dd className="font-mono text-ink">{meta.orderId}</dd>
          <dt className="text-mute">{t('ui.demo.plan')}</dt>
          <dd className="text-ink">Pro · {price}</dd>
          <dt className="text-mute">{t('ui.demo.validUntil')}</dt>
          <dd className="text-ink">{dateOnly(meta.expiresAt)}</dd>
        </dl>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between rounded-lg border border-edge bg-elev/60 p-4">
            <div>
              <p className="text-sm font-semibold text-ink">Pro</p>
              <p className="text-xs text-mute">{t('ui.demo.proPeriod', { days: DEMO_PRO_DAYS })}</p>
            </div>
            <p className="text-lg font-bold tabular-nums text-ink">{price}</p>
          </div>
          <ul className="space-y-1.5 text-sm text-sub">
            {['proFeatureMode2', 'proFeatureUnlimited', 'proFeatureSame'].map((key) => (
              <li key={key} className="flex items-start gap-2">
                <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                {t(`ui.demo.${key}`)}
              </li>
            ))}
          </ul>
          <p className="flex items-start gap-2 rounded-md border border-amber-400/30 bg-amber-400/[0.07] p-2.5 text-xs text-amber-200">
            <Icon name="info" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t('ui.demo.noCharge')}
          </p>
        </div>
      )}
    </Modal>
  )
}

export function DemoPlanNotice() {
  useLocale()
  const [plan] = useDemoPlan()
  const [open, setOpen] = useState(false)
  if (!demoFreeProEnabled()) return null
  return (
    <div
      role="status"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm ${plan === 'pro' ? 'border-violet-400/30 bg-violet-400/[0.06]' : 'border-edge bg-elev/50'}`}
    >
      <span className="flex items-center gap-2 text-sub">
        <PlanBadge plan={plan} />
        {plan === 'pro'
          ? t('ui.demo.proUnlocked')
          : t('ui.demo.freeNotice', { count: DEMO_FREE_SESSIONS })}
      </span>
      {plan === 'free' && (
        <button
          type="button"
          className="font-semibold text-cyan-300 hover:underline"
          onClick={() => setOpen(true)}
        >
          {t('ui.demo.upgrade')}
        </button>
      )}
      <UpgradeDialog open={open} onClose={() => setOpen(false)} />
    </div>
  )
}

export function UsageMeter({ used, limit }) {
  useLocale()
  const pct = Math.min(100, Math.round((used / limit) * 100))
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs text-sub">
        <span>{t('ui.demo.usedToday')}</span>
        <span className="tabular-nums text-ink">
          {used}/{limit}
        </span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full bg-elev"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        aria-label={t('ui.demo.usedToday')}
      >
        <div className="h-full rounded-full bg-cyan-400" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export function DemoPlanPanel({ className = '' }) {
  useLocale()
  const [plan, , meta] = useDemoPlan()
  const [open, setOpen] = useState(false)
  if (!demoFreeProEnabled()) return null
  const pro = plan === 'pro'
  return (
    <section
      data-testid="demo-plan-panel"
      aria-label={t('ui.demo.planTitle')}
      className={`surface-card flex flex-wrap items-center gap-x-6 gap-y-4 rounded-xl border bg-panel px-5 py-4 ${pro ? 'border-violet-400/30' : 'border-cyan-400/25'} ${className}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          aria-hidden="true"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${pro ? 'bg-violet-400/15 text-violet-300' : 'bg-cyan-400/10 text-cyan-300'}`}
        >
          <Icon name="spark" className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
            {pro
              ? t('ui.demo.proPlan', {
                  price: DEMO_PRO_PRICE_VND.toLocaleString(intlLocale()),
                  days: DEMO_PRO_DAYS,
                })
              : t('ui.demo.freePlan', { count: DEMO_FREE_SESSIONS })}
            <DemoTag />
          </p>
          <p className="mt-0.5 text-xs text-mute">
            {pro && meta
              ? t('ui.demo.validUntilLine', { date: dateOnly(meta.expiresAt) })
              : t('ui.demo.uiOnly')}
          </p>
        </div>
      </div>
      {!pro && (
        <div className="w-full sm:w-56">
          <UsageMeter used={DEMO_USED_TODAY} limit={DEMO_FREE_SESSIONS} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {!pro && (
          <button type="button" className={btnPrimary} onClick={() => setOpen(true)}>
            {t('ui.demo.upgrade')}
          </button>
        )}
        <Link to="/upgrade" className={btnGhost}>
          {t('ui.demo.viewPlans')}
        </Link>
      </div>
      <UpgradeDialog open={open} onClose={() => setOpen(false)} />
    </section>
  )
}

export function demoCostTotals(rows = DEMO_COST_SAMPLE) {
  const latest = rows.at(-1)
  const previous = rows.at(-2)
  const balance = (row) => row.revenue - row.ai - row.hosting
  return {
    latest,
    previous,
    balance: balance(latest),
    previousBalance: previous ? balance(previous) : null,
  }
}

export function DemoCostsPanel({ isAdmin = false }) {
  useLocale()
  if (!demoFreeProEnabled() || !isAdmin) return null
  const { latest, balance } = demoCostTotals()
  const tiles = [
    ['revenue', latest.revenue],
    ['aiCost', latest.ai],
    ['hosting', latest.hosting],
    ['balance', balance],
  ]
  return (
    <div data-testid="demo-costs-panel">
      <Card>
        <CardTitle title={t('ui.demo.costsTitle')}>
          <DemoTag />
        </CardTitle>
        <div className="space-y-4 p-5 text-sm">
          <p className="text-xs text-mute">
            {t('ui.demo.sampleOnly')} · {latest.month}
          </p>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map(([key, value]) => (
              <div key={key} className="rounded-lg border border-edge bg-elev/50 p-3">
                <dt className="text-xs text-mute">{t(`ui.demo.${key}`)}</dt>
                <dd className="mt-1 text-base font-semibold tabular-nums text-ink">
                  {formatVnd(value)}
                </dd>
              </div>
            ))}
          </dl>
          <Link
            to="/admin/costs"
            className="inline-flex items-center gap-1.5 text-cyan-300 hover:underline"
          >
            {t('ui.demo.openReport')}
            <Icon name="arrowRight" className="h-4 w-4" />
          </Link>
        </div>
      </Card>
    </div>
  )
}
