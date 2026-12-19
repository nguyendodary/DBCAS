import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import api from '../api'
import { useAuth } from '../auth'
import { resources } from '../i18n'
import {
  FreeLimitNotice,
  PlanNotice,
  PlanPanel,
  checkCard,
  formatCardNumber,
  formatExpiry,
  luhnValid,
  resetPlan,
  useModeTwoAllowed,
} from '../plan'
import UpgradePage from '../pages/UpgradePage'

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  apiMessage: (error) => error?.response?.data?.error?.code ?? 'failed',
}))
vi.mock('../auth', () => ({ useAuth: vi.fn() }))

const DAY = 86_400_000
const iso = (days) => new Date(Date.now() + days * DAY).toISOString()
const entry = (kind, days) => ({
  kind,
  amount_vnd: kind === 'cancel' ? 0 : 99_000,
  at: iso(0),
  pro_until: kind === 'cancel' ? null : iso(days),
})
const free = (over = {}) => ({
  plan: 'free',
  pro_until: null,
  expired: false,
  days_left: 0,
  can_renew: false,
  renew_opens_at: null,
  price_vnd: 99_000,
  pro_days: 30,
  history: [],
  receipt: null,
  free_limit: 10,
  free_used: 0,
  free_remaining: 10,
  ...over,
})
const pro = (days, over = {}) =>
  free({
    plan: 'pro',
    pro_until: iso(days),
    days_left: days,
    can_renew: days <= 7,
    renew_opens_at: iso(days - 7),
    history: [entry('purchase', days)],
    ...over,
  })
const learner = (id) => ({ account: { account_id: id }, hasRole: (role) => role === 'Learner' })
const unavailable = { response: { status: 404, data: { error: { code: 'plan_unavailable' } } } }
const TEST_CARD = '4242 4242 4242 4242'

function ModeTwo() {
  return <p>{useModeTwoAllowed() ? 'mode 2 open' : 'mode 2 locked'}</p>
}

const inRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>)

async function fillCard(user, dialog, number = TEST_CARD) {
  await user.type(within(dialog).getByLabelText('Card number'), number)
  await user.type(within(dialog).getByLabelText('Expiry date'), '1239')
  await user.type(within(dialog).getByLabelText('CVC'), '123')
}

// Everything the browser keeps after a checkout.
function storedText() {
  const keep = []
  for (const store of [localStorage, sessionStorage])
    for (let i = 0; i < store.length; i += 1) keep.push(store.key(i), store.getItem(store.key(i)))
  return keep.join('\n')
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  resetPlan()
  useAuth.mockReturnValue(learner(7))
})

describe('Free/Pro plans', () => {
  it('shows server credit limits and the bank alternative when exhausted', async () => {
    api.get.mockResolvedValue({
      data: pro(12, { ai_daily_credits: 80, ai_credits_remaining: 0, ai_reset_at: iso(1) }),
    })
    inRouter(<PlanNotice />)
    expect(await screen.findByText('0/80 AI credits left today.')).toBeVisible()
    expect(screen.getByText(/No AI credits left today/)).toBeVisible()
    expect(screen.getByText(/Resets at midnight in Vietnam/)).toBeVisible()
  })

  it('shows monthly exhaustion and separate caps for both plans', async () => {
    api.get.mockResolvedValue({
      data: free({
        ai_limits: { free: { daily: 10, monthly: 100 }, pro: { daily: 90, monthly: 2500 } },
        ai_daily_credits: 10,
        ai_credits_remaining: 0,
        ai_monthly_credits: 100,
        ai_monthly_remaining: 0,
      }),
    })
    inRouter(<UpgradePage />)
    expect(await screen.findByText('10 AI credits per day, up to 100 per month.')).toBeVisible()
    expect(screen.getByText('90 AI credits per day, up to 2500 per month.')).toBeVisible()
    expect(screen.getByText('0/100 AI credits left this month.')).toBeVisible()
    expect(screen.getByText(/No AI credits left this month/)).toBeVisible()
  })

  it('hides every plan control and keeps Mode 2 open when the server has plans off', async () => {
    api.get.mockRejectedValue(unavailable)
    inRouter(
      <>
        <PlanPanel />
        <PlanNotice />
        <ModeTwo />
      </>,
    )
    expect(await screen.findByText('mode 2 open')).toBeInTheDocument()
    expect(screen.queryByTestId('plan-panel')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upgrade to Pro' })).not.toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.get).toHaveBeenCalledWith('/plan')
  })

  it('asks nothing for administrators or signed-out visitors', async () => {
    useAuth.mockReturnValue({ account: { account_id: 1 }, hasRole: () => false })
    const { rerender } = inRouter(<ModeTwo />)
    expect(screen.getByText('mode 2 open')).toBeInTheDocument()
    useAuth.mockReturnValue(null)
    rerender(
      <MemoryRouter>
        <ModeTwo />
      </MemoryRouter>,
    )
    expect(screen.getByText('mode 2 open')).toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('buys Pro once with the test card and keeps nothing in the browser, never the card', async () => {
    const user = userEvent.setup()
    api.get.mockResolvedValue({ data: free() })
    let finish
    api.post.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    inRouter(
      <>
        <PlanPanel />
        <ModeTwo />
      </>,
    )
    const panel = await screen.findByTestId('plan-panel')
    expect(within(panel).getByText('Free · 10 sessions per month')).toBeInTheDocument()
    expect(
      within(panel).getByText(/^Free plan: 0 of 10 sessions used this month\./),
    ).toBeInTheDocument()
    expect(screen.getByText('mode 2 locked')).toBeInTheDocument()

    await user.click(within(panel).getByRole('button', { name: 'Upgrade to Pro' }))
    const dialog = screen.getByRole('dialog', { name: 'Upgrade to Pro' })
    expect(dialog).toHaveTextContent('99,000 ₫')
    await fillCard(user, dialog, '4000 0000 0000 0002')
    await user.click(within(dialog).getByRole('button', { name: /Confirm upgrade/ }))
    expect(within(dialog).getByText(/This card was declined/)).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()

    await user.clear(within(dialog).getByLabelText('Card number'))
    await user.type(within(dialog).getByLabelText('Card number'), TEST_CARD)
    await user.dblClick(within(dialog).getByRole('button', { name: /Confirm upgrade/ }))
    expect(within(dialog).getByRole('button', { name: 'Processing…' })).toBeDisabled()
    expect(within(dialog).getByLabelText('Card number')).toHaveValue('•••• •••• •••• ••••')
    expect(api.post).toHaveBeenCalledTimes(1)
    const [path, body, config] = api.post.mock.calls[0]
    expect(path).toBe('/plan/purchase')
    expect(body).toEqual({ request_id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(config).toBeUndefined()
    // The random request_id (UUID) may contain these digits by chance; mask it.
    const sent = JSON.stringify(api.post.mock.calls).replace(body.request_id, '<id>')
    expect(sent).not.toMatch(/4242|1239|123\b/)

    finish({ data: pro(30, { receipt: entry('purchase', 30) }) })
    const receipt = await screen.findByTestId('plan-receipt')
    expect(receipt).toHaveTextContent('Pro · 99,000 ₫')
    expect(storedText()).toBe('')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(within(panel).getByText('Pro · 99,000 VND / 30 days')).toBeInTheDocument()
    expect(screen.getByText('mode 2 open')).toBeInTheDocument()
  })

  it('retries a failed confirmation with the same request', async () => {
    const user = userEvent.setup()
    api.get.mockResolvedValue({ data: free() })
    api.post
      .mockRejectedValueOnce({
        response: { status: 409, data: { error: { code: 'plan_already_pro' } } },
      })
      .mockResolvedValueOnce({ data: pro(30, { receipt: entry('purchase', 30) }) })
    inRouter(<PlanNotice />)
    await user.click(await screen.findByRole('button', { name: 'Upgrade to Pro' }))
    const dialog = screen.getByRole('dialog', { name: 'Upgrade to Pro' })
    await fillCard(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: /Confirm upgrade/ }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('plan_already_pro')
    // The card was dropped before the request: it has to be entered again.
    expect(within(dialog).getByLabelText('Card number')).toHaveValue('')
    await fillCard(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: /Confirm upgrade/ }))
    expect(await screen.findByTestId('plan-receipt')).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(2)
    expect(api.post.mock.calls[1][1]).toEqual(api.post.mock.calls[0][1])
  })

  it('asks the API for the plan of the signed-in account', async () => {
    api.get.mockResolvedValue({ data: pro(20) })
    const view = inRouter(
      <>
        <PlanPanel />
        <ModeTwo />
      </>,
    )
    expect(await screen.findByText('Pro · 99,000 VND / 30 days')).toBeInTheDocument()
    expect(screen.getByText('mode 2 open')).toBeInTheDocument()

    api.get.mockResolvedValue({ data: free({ free_used: 4, free_remaining: 6 }) })
    useAuth.mockReturnValue(learner(9))
    view.rerender(
      <MemoryRouter>
        <PlanPanel />
        <ModeTwo />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Free · 10 sessions per month')).toBeInTheDocument()
    expect(screen.getByText(/^Free plan: 4 of 10 sessions used this month\./)).toBeInTheDocument()
    expect(screen.getByText('mode 2 locked')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.get).toHaveBeenLastCalledWith('/plan')
    expect(localStorage.length).toBe(0)
  })

  it('renews in the last week and switches back to Free on the plans page', async () => {
    const user = userEvent.setup()
    api.get.mockResolvedValue({ data: pro(3) })
    api.post.mockImplementation((path) =>
      Promise.resolve({
        data:
          path === '/plan/renew'
            ? pro(33, {
                receipt: entry('renewal', 33),
                history: [entry('renewal', 33), entry('purchase', 3)],
              })
            : free({
                history: [entry('cancel'), entry('renewal', 33), entry('purchase', 3)],
              }),
      }),
    )
    inRouter(<UpgradePage />)
    expect(await screen.findByText(/Pro is valid until .* 3 days left\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Renew Pro' }))
    const dialog = screen.getByRole('dialog', { name: 'Renew Pro' })
    await fillCard(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: /Confirm renewal/ }))
    expect(await screen.findByRole('dialog', { name: 'Pro renewed' })).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/plan/renew', { request_id: expect.any(String) })
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByText(/33 days left\./)).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Pro renewal' })).toBeInTheDocument()

    await user.click(
      within(screen.getByRole('region', { name: 'Free' })).getByRole('button', {
        name: 'Switch to Free',
      }),
    )
    const confirm = screen.getByRole('dialog', { name: 'Switch to the Free plan?' })
    await user.click(within(confirm).getByRole('button', { name: 'Switch to Free' }))
    expect(
      await screen.findByText('Switched back to Free. Mode 2 is locked again.'),
    ).toBeInTheDocument()
    expect(api.post).toHaveBeenLastCalledWith('/plan/cancel', { request_id: expect.any(String) })
    expect(screen.getByRole('cell', { name: 'Switched to Free' })).toBeInTheDocument()
    expect(localStorage.length).toBe(0)
  })

  it('shows when renewal opens instead of a renew button', async () => {
    api.get.mockResolvedValue({ data: pro(10) })
    inRouter(<UpgradePage />)
    expect(await screen.findByText(/^Renewal opens on /)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Renew Pro' })).not.toBeInTheDocument()
  })

  it('shows the end date of an expired plan and offers Pro again', async () => {
    api.get.mockResolvedValue({ data: free({ expired: true, pro_until: iso(-1) }) })
    inRouter(
      <>
        <UpgradePage />
        <ModeTwo />
      </>,
    )
    expect(
      await screen.findByText(/^Your Pro plan ended on .*You are on Free\. Free plan: 0 of 10/),
    ).toBeInTheDocument()
    expect(screen.getByText('mode 2 locked')).toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'Pro' })).getByRole('button', {
        name: 'Upgrade to Pro',
      }),
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/demo/i)
  })

  it('explains a used-up Free allowance and offers Pro', async () => {
    const user = userEvent.setup()
    api.get.mockResolvedValue({ data: free({ free_used: 10, free_remaining: 0 }) })
    inRouter(<FreeLimitNotice limit={10} />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You have used all 10 free sessions this month',
    )
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }))
    expect(screen.getByRole('dialog', { name: 'Upgrade to Pro' })).toBeInTheDocument()
  })

  it('accepts only the public test card with a future expiry', () => {
    const now = new Date('2026-12-05T00:00:00Z')
    expect(luhnValid('4242424242424242')).toBe(true)
    expect(luhnValid('4242424242424241')).toBe(false)
    expect(formatCardNumber('4242-4242 4242424299')).toBe(TEST_CARD)
    expect(formatExpiry('1239')).toBe('12/39')
    expect(checkCard({ number: TEST_CARD, expiry: '12/39', cvc: '123' }, now)).toEqual({})
    expect(checkCard({ number: '4000 0000 0000 0002', expiry: '11/26', cvc: '12' }, now)).toEqual({
      number: 'cardDeclined',
      expiry: 'expiryPast',
      cvc: 'cvcInvalid',
    })
    expect(checkCard({ number: '1234', expiry: '13/30', cvc: '123' }, now)).toEqual({
      number: 'cardInvalid',
      expiry: 'expiryInvalid',
    })
  })

  it('never calls the plans a demo or a simulation', () => {
    for (const locale of ['en', 'vi']) {
      const { ui, errors } = resources[locale].translation
      const planErrors = Object.entries(errors).filter(([key]) => key.startsWith('plan_'))
      expect(JSON.stringify([ui.plan, planErrors])).not.toMatch(/demo|mô phỏng|simulat/i)
    }
  })
})
