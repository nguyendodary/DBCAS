import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import api, { apiMessage } from './api'
import { useAuth } from './auth'
import { dateOnly, intlLocale, t, useLocale } from './i18n'
import { Badge, Icon, Modal, btnGhost, btnPrimary, inputCls } from './components/ui'
import { ActionSpinner } from './components/States'

// Free/Pro plans. The API owns the price, the dates, the Free allowance and
// every plan change, and keeps each learner's plan in the database, so it
// follows the account to any browser. Nothing here decides a plan by itself. When the server has plans
// turned off (404 plan_unavailable) every plan control stays hidden and Mode 2
// stays open.

// status: idle | loading | ready | unavailable | error
let store = { accountId: null, status: 'idle', data: null }
const listeners = new Set()

function setStore(next) {
  store = { ...store, ...next }
  listeners.forEach((listener) => listener())
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

async function request(accountId, method, path, body) {
  const { data } = method === 'get' ? await api.get(path) : await api.post(path, body)
  if (store.accountId === accountId) setStore({ status: 'ready', data, fetchedAt: Date.now() })
  return data
}

export async function loadPlan(accountId) {
  const same = store.accountId === accountId
  setStore({
    accountId,
    status: same && store.data ? 'ready' : 'loading',
    data: same ? store.data : null,
  })
  try {
    await request(accountId, 'get', '/plan')
  } catch (error) {
    if (store.accountId !== accountId) return
    const code = error?.response?.data?.error?.code
    setStore({ status: code === 'plan_unavailable' ? 'unavailable' : 'error' })
  }
}

export function resetPlan() {
  setStore({ accountId: null, status: 'idle', data: null })
}

// The learner's plan; administrators and signed-out visitors get 'unavailable'.
export function usePlan() {
  const auth = useAuth()
  const accountId = auth?.account && auth.hasRole('Learner') ? auth.account.account_id : null
  const snapshot = useSyncExternalStore(subscribe, () => store)
  useEffect(() => {
    if (accountId == null) {
      if (store.accountId != null) resetPlan()
    } else if (store.accountId !== accountId || store.status === 'idle') {
      loadPlan(accountId)
    }
  }, [accountId])
  const current =
    accountId == null
      ? { status: 'unavailable', data: null }
      : snapshot.accountId === accountId
        ? snapshot
        : { status: 'loading', data: null }
  const change = (path) => (requestId) =>
    request(accountId, 'post', path, { request_id: requestId })
  return {
    status: current.status,
    available: current.status === 'ready',
    plan: current.data?.plan ?? 'free',
    data: current.data,
    reload: () => loadPlan(accountId),
    purchase: change('/plan/purchase'),
    renew: change('/plan/renew'),
    cancel: change('/plan/cancel'),
  }
}

// Mode 2 is open to Pro, and to everyone when the server has no plans.
export function useModeTwoAllowed() {
  const { status, plan } = usePlan()
  return status === 'unavailable' || plan === 'pro'
}

export function formatVnd(value) {
  return `${Number(value).toLocaleString(intlLocale())} ₫`
}

export const TEST_CARD_NUMBER = '4242424242424242'
const EMPTY_CARD = { number: '', expiry: '', cvc: '' }
// Shown while the payment is processed; not derived from what was typed.
const MASKED_CARD = { number: '•••• •••• •••• ••••', expiry: '••/••', cvc: '•••' }

export function luhnValid(digits) {
  if (!/^\d+$/.test(digits)) return false
  let sum = 0
  for (let i = 0; i < digits.length; i += 1) {
    let value = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1) {
      value *= 2
      if (value > 9) value -= 9
    }
    sum += value
  }
  return sum % 10 === 0
}

export function formatCardNumber(value) {
  return value
    .replace(/\D/g, '')
    .slice(0, 16)
    .replace(/(\d{4})(?=\d)/g, '$1 ')
}

export function formatExpiry(value) {
  const digits = value.replace(/\D/g, '').slice(0, 4)
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits
}

// Returns i18n keys (under ui.plan) for the fields that fail. The card is
// checked here only: it is never sent, stored or logged.
export function checkCard(card, now = new Date()) {
  const errors = {}
  const digits = card.number.replace(/\D/g, '')
  if (digits.length !== 16 || !luhnValid(digits)) errors.number = 'cardInvalid'
  else if (digits !== TEST_CARD_NUMBER) errors.number = 'cardDeclined'
  const expiry = /^(\d{2})\/(\d{2})$/.exec(card.expiry)
  const month = expiry ? Number(expiry[1]) : 0
  if (!expiry || month < 1 || month > 12) errors.expiry = 'expiryInvalid'
  else if (new Date(2000 + Number(expiry[2]), month, 1) <= now) errors.expiry = 'expiryPast'
  if (!/^\d{3}$/.test(card.cvc)) errors.cvc = 'cvcInvalid'
  return errors
}

function CardField({ label, value, onChange, error, placeholder, maxLength, disabled }) {
  const id = useId()
  const errorId = `${id}-error`
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-sub">
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        data-lpignore="true"
        data-1p-ignore="true"
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        readOnly={disabled}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={onChange}
        className={`${inputCls} font-mono tabular-nums`}
      />
      {error && (
        <p id={errorId} className="mt-1 text-xs text-rose-300">
          {t(`ui.plan.${error}`)}
        </p>
      )}
    </div>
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

export function planCredits(data, plan) {
  const limits = data?.ai_limits?.[plan]
  return {
    credits: limits?.daily ?? (plan === 'pro' ? 100 : 10),
    monthly: limits?.monthly ?? (plan === 'pro' ? 3000 : 100),
  }
}

function CreditBalance({ data }) {
  const { account } = useAuth()
  const accountId = account?.account_id
  const reset = data.ai_reset_at
  useEffect(() => {
    if (!accountId || !reset) return
    const refresh = () => {
      if (store.accountId === accountId) loadPlan(accountId)
    }
    const remaining = Date.parse(reset) - Date.now()
    // Reopening a plan panel after an assessment can reuse a stale store.
    if (Date.now() - store.fetchedAt > 5000) refresh()
    const timer = remaining > 0 ? setTimeout(refresh, remaining + 1000) : undefined
    window.addEventListener('focus', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [accountId, reset])
  if (data.ai_credits_remaining == null) return null
  const help =
    data.ai_monthly_remaining === 0
      ? 'ui.plan.monthExhausted'
      : data.ai_credits_remaining === 0
        ? 'ui.plan.exhausted'
        : 'ui.plan.creditHelp'
  return (
    <span className="mt-1 block text-sm text-sub">
      <strong className="font-semibold text-ink">
        {t('ui.plan.balance', {
          remaining: data.ai_credits_remaining,
          credits: data.ai_daily_credits,
        })}
      </strong>{' '}
      {data.ai_monthly_remaining != null && (
        <span className="block">
          {t('ui.plan.monthBalance', {
            remaining: data.ai_monthly_remaining,
            credits: data.ai_monthly_credits,
          })}
        </span>
      )}
      {t('ui.plan.reset')}
      <span className="block text-xs leading-relaxed">{t(help)}</span>
    </span>
  )
}

export function PlanStatusLine({ data }) {
  useLocale()
  if (!data) return null
  return (
    <>
      <PlanDescription data={data} />
      <CreditBalance data={data} />
    </>
  )
}

function PlanDescription({ data }) {
  useLocale()
  if (!data) return null
  if (data.plan === 'pro')
    return (
      <>
        {t('ui.plan.validUntilLine', { date: dateOnly(data.pro_until) })}{' '}
        {t('ui.plan.daysLeft', { count: data.days_left })}
      </>
    )
  const usage = t('ui.plan.freeNotice', { used: data.free_used, limit: data.free_limit })
  if (data.expired)
    return (
      <>
        {t('ui.plan.expiredNotice', { date: dateOnly(data.pro_until) })} {usage}
      </>
    )
  return usage
}

// Checkout for a purchase or a renewal: plan and card -> processing ->
// receipt. One request id per opened dialog, so a repeated or retried
// confirmation can never pay twice.
export function UpgradeDialog({ open, onClose, renewal = false }) {
  useLocale()
  const { data, purchase, renew } = usePlan()
  const [step, setStep] = useState('review')
  const [card, setCard] = useState(EMPTY_CARD)
  const [errors, setErrors] = useState({})
  const [failure, setFailure] = useState('')
  const [receipt, setReceipt] = useState(null)
  const requestId = useRef(null)
  const sending = useRef(false)
  useEffect(() => {
    if (open) {
      requestId.current = crypto.randomUUID()
      sending.current = false
      setStep('review')
      setCard(EMPTY_CARD)
      setErrors({})
      setFailure('')
      setReceipt(null)
    }
  }, [open])
  const close = () => {
    setCard(EMPTY_CARD)
    setErrors({})
    onClose()
  }
  const change = (field, format) => (event) => {
    const value = format(event.target.value)
    setCard((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }
  const confirm = async () => {
    // A second click can arrive before the disabled button renders.
    if (sending.current || step !== 'review') return
    const found = checkCard(card)
    setErrors(found)
    setFailure('')
    if (Object.keys(found).length) return
    // The card is not needed after the check: drop it before anything else.
    sending.current = true
    setCard(EMPTY_CARD)
    setStep('processing')
    try {
      const result = await (renewal ? renew : purchase)(requestId.current)
      setReceipt(result.receipt)
      setStep('done')
    } catch (error) {
      setFailure(apiMessage(error))
      setStep('review')
    } finally {
      sending.current = false
    }
  }
  const busy = step === 'processing'
  const shown = busy ? MASKED_CARD : card
  const price = formatVnd(data?.price_vnd ?? 0)
  const days = data?.pro_days ?? 0
  return (
    <Modal
      open={open}
      size="md"
      busy={busy}
      onClose={close}
      title={
        step === 'done'
          ? t(renewal ? 'ui.plan.renewedTitle' : 'ui.plan.successTitle')
          : t(renewal ? 'ui.plan.renewTitle' : 'ui.plan.checkoutTitle')
      }
      description={
        step === 'done'
          ? t('ui.plan.successBody', { date: dateOnly(receipt?.pro_until) })
          : renewal
            ? t('ui.plan.renewBody', { days })
            : t('ui.plan.checkoutBody')
      }
      footer={
        step === 'done' ? (
          <button type="button" className={btnPrimary} onClick={close}>
            {t('ui.plan.done')}
          </button>
        ) : (
          <>
            <button type="button" className={btnGhost} onClick={close} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button type="button" className={btnPrimary} onClick={confirm} disabled={busy}>
              {busy && <ActionSpinner />}
              {busy
                ? t('ui.plan.processing')
                : t(renewal ? 'ui.plan.confirmRenew' : 'ui.plan.confirmUpgrade', { price })}
            </button>
          </>
        )
      }
    >
      {step === 'done' && receipt ? (
        <dl
          data-testid="plan-receipt"
          className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border border-emerald-400/30 bg-emerald-400/[0.06] p-4 text-sm"
        >
          <dt className="text-mute">{t('ui.plan.plan')}</dt>
          <dd className="text-ink">Pro · {formatVnd(receipt.amount_vnd)}</dd>
          <dt className="text-mute">{t('ui.plan.validUntil')}</dt>
          <dd className="text-ink">{dateOnly(receipt.pro_until)}</dd>
        </dl>
      ) : (
        <div className="mt-4 space-y-4">
          {failure && (
            <p
              role="alert"
              className="rounded-md border border-rose-500/30 bg-rose-500/10 p-2.5 text-sm text-rose-300"
            >
              {failure}
            </p>
          )}
          <div className="flex items-center justify-between rounded-lg border border-edge bg-elev/60 p-4">
            <div>
              <p className="text-sm font-semibold text-ink">Pro</p>
              <p className="text-xs text-mute">{t('ui.plan.proPeriod', { days })}</p>
            </div>
            <p className="text-lg font-bold tabular-nums text-ink">{price}</p>
          </div>
          <ul className="space-y-1.5 text-sm text-sub">
            {['proFeatureMode2', 'aiAllowance', 'proFeatureSame'].map((key) => (
              <li key={key} className="flex items-start gap-2">
                <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                {t(`ui.plan.${key}`, planCredits(data, 'pro'))}
              </li>
            ))}
          </ul>
          <fieldset className="space-y-3 border-t border-edge pt-4" disabled={busy}>
            <legend className="sr-only">{t('ui.plan.cardDetails')}</legend>
            <p
              aria-hidden="true"
              className="flex items-center gap-2 text-sm font-semibold text-ink"
            >
              <Icon name="lock" className="h-4 w-4 text-mute" />
              {t('ui.plan.cardDetails')}
            </p>
            <CardField
              label={t('ui.plan.cardNumber')}
              value={shown.number}
              onChange={change('number', formatCardNumber)}
              error={errors.number}
              placeholder="4242 4242 4242 4242"
              maxLength={19}
              disabled={busy}
            />
            <div className="grid grid-cols-2 gap-3">
              <CardField
                label={t('ui.plan.cardExpiry')}
                value={shown.expiry}
                onChange={change('expiry', formatExpiry)}
                error={errors.expiry}
                placeholder="MM/YY"
                maxLength={5}
                disabled={busy}
              />
              <CardField
                label={t('ui.plan.cardCvc')}
                value={shown.cvc}
                onChange={change('cvc', (value) => value.replace(/\D/g, '').slice(0, 3))}
                error={errors.cvc}
                placeholder="123"
                maxLength={3}
                disabled={busy}
              />
            </div>
          </fieldset>
        </div>
      )}
    </Modal>
  )
}

function PlanLoadError({ onRetry }) {
  useLocale()
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-sub">
      {t('ui.plan.loadError')}
      <button
        type="button"
        className="font-semibold text-cyan-300 hover:underline"
        onClick={onRetry}
      >
        {t('common.retry')}
      </button>
    </p>
  )
}

// Shown when a Free learner has used this month's allowance.
export function FreeLimitNotice({ limit }) {
  useLocale()
  const [open, setOpen] = useState(false)
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/40 bg-amber-400/[0.08] p-4 text-sm"
    >
      <div className="min-w-0">
        <p className="font-semibold text-ink">{t('ui.plan.limitReachedTitle', { limit })}</p>
        <p className="mt-0.5 text-sub">{t('ui.plan.limitReachedBody')}</p>
      </div>
      <button type="button" className={btnPrimary} onClick={() => setOpen(true)}>
        {t('ui.plan.upgrade')}
      </button>
      <UpgradeDialog open={open} onClose={() => setOpen(false)} />
    </div>
  )
}

// One line above the practice setup: the plan and, on Free, the way to Pro.
export function PlanNotice() {
  useLocale()
  const { status, plan, data, reload } = usePlan()
  const [open, setOpen] = useState(false)
  if (status === 'error') return <PlanLoadError onRetry={reload} />
  if (status !== 'ready') return null
  return (
    <div
      role="status"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm ${plan === 'pro' ? 'border-violet-400/30 bg-violet-400/[0.06]' : 'border-edge bg-elev/50'}`}
    >
      <span className="flex items-center gap-2 text-sub">
        <PlanBadge plan={plan} />
        <span>
          {plan === 'pro' ? (
            <>
              {t('ui.plan.proUnlocked')}
              <CreditBalance data={data} />
            </>
          ) : (
            <PlanStatusLine data={data} />
          )}
        </span>
      </span>
      {plan === 'free' && (
        <button
          type="button"
          className="font-semibold text-cyan-300 hover:underline"
          onClick={() => setOpen(true)}
        >
          {t('ui.plan.upgrade')}
        </button>
      )}
      <UpgradeDialog open={open} onClose={() => setOpen(false)} />
    </div>
  )
}

export function PlanPanel({ className = '' }) {
  useLocale()
  const { status, plan, data, reload } = usePlan()
  const [dialog, setDialog] = useState(null)
  if (status === 'error') return <PlanLoadError onRetry={reload} />
  if (status !== 'ready') return null
  const pro = plan === 'pro'
  return (
    <section
      data-testid="plan-panel"
      aria-label={t('ui.plan.planTitle')}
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
              ? t('ui.plan.proPlan', {
                  price: data.price_vnd.toLocaleString(intlLocale()),
                  days: data.pro_days,
                })
              : t('ui.plan.freePlan', { limit: data.free_limit })}
          </p>
          <p className="mt-0.5 text-xs text-mute">
            <PlanStatusLine data={data} />
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {!pro && (
          <button type="button" className={btnPrimary} onClick={() => setDialog('purchase')}>
            {t('ui.plan.upgrade')}
          </button>
        )}
        {pro && data.can_renew && (
          <button type="button" className={btnPrimary} onClick={() => setDialog('renewal')}>
            {t('ui.plan.renew')}
          </button>
        )}
        <Link to="/upgrade" className={btnGhost}>
          {t('ui.plan.viewPlans')}
        </Link>
      </div>
      <UpgradeDialog
        open={dialog !== null}
        renewal={dialog === 'renewal'}
        onClose={() => setDialog(null)}
      />
    </section>
  )
}
