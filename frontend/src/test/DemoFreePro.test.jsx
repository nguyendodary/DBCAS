import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEMO_COST_SAMPLE,
  DEMO_PLAN_META_KEY,
  DemoCostsPanel,
  DemoPlanNotice,
  DemoPlanPanel,
  UpgradeDialog,
  checkCard,
  formatCardNumber,
  formatExpiry,
  luhnValid,
} from '../demo/freePro'
import { setLocale } from '../i18n'
import UpgradePage from '../pages/UpgradePage'
import AdminCostsPage from '../pages/admin/AdminCostsPage'
import api from '../api'

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  apiMessage: (e, fallback) => fallback,
}))

const inRouter = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>)

beforeEach(() => localStorage.clear())
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

// The public test card is the only number the checkout accepts.
const TEST_CARD = '4242 4242 4242 4242'
const DECLINED_CARD = '4000 0000 0000 0002'

async function fillCard(user, number = TEST_CARD, expiry = '1239', cvc = '123') {
  await user.type(screen.getByLabelText('Card number'), number)
  await user.type(screen.getByLabelText('Expiry date'), expiry)
  await user.type(screen.getByLabelText('CVC'), cvc)
}

async function completeCheckout(user) {
  await fillCard(user)
  await user.click(screen.getByRole('button', { name: /Confirm upgrade/ }))
  expect(screen.getByRole('button', { name: 'Processing…' })).toBeDisabled()
  await act(() => vi.advanceTimersByTimeAsync(1000))
}

// Everything the browser could have kept or sent after a checkout.
function storedText() {
  const keep = []
  for (const store of [localStorage, sessionStorage]) {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i)
      keep.push(key, store.getItem(key))
    }
  }
  return keep.join('\n')
}

describe('Free/Pro UI simulation', () => {
  it('renders nothing when the flag is off', () => {
    vi.stubEnv('VITE_DEMO_FREE_PRO', 'false')
    const { container } = inRouter(
      <>
        <DemoPlanPanel />
        <DemoPlanNotice />
        <DemoCostsPanel isAdmin />
      </>,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('upgrades with the test card and never keeps the card details', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('no network in the checkout')
    })
    const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    )
    try {
      inRouter(<DemoPlanPanel />)
      expect(screen.getByText(/Free · 5 sessions per day/)).toBeVisible()
      expect(screen.getByRole('meter', { name: /Sessions used today/ })).toHaveAttribute(
        'aria-valuenow',
        '2',
      )
      await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }))
      const dialog = screen.getByRole('dialog', { name: 'Upgrade to Pro' })
      expect(within(dialog).getByText('99,000 ₫')).toBeVisible()
      expect(within(dialog).getByText('Mode 2 · adaptive AI questions')).toBeVisible()
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled()
      expect(dialog).not.toHaveTextContent(/demo|simulat|no charge/i)
      expect(dialog.querySelector('form')).toBeNull()
      const fields = within(dialog).getAllByRole('textbox')
      expect(fields).toHaveLength(3)
      for (const field of fields) {
        expect(field).toHaveAttribute('autocomplete', 'off')
        expect(field).not.toHaveAttribute('name')
      }
      expect(screen.getByLabelText('Card number')).toHaveAttribute(
        'placeholder',
        '4242 4242 4242 4242',
      )
      await fillCard(user)
      expect(screen.getByLabelText('Card number')).toHaveValue(TEST_CARD)
      expect(screen.getByLabelText('Expiry date')).toHaveValue('12/39')
      await user.click(screen.getByRole('button', { name: /Confirm upgrade/ }))
      // The typed card is dropped before processing; only a mask is shown.
      expect(screen.getByRole('button', { name: 'Processing…' })).toBeDisabled()
      expect(screen.getByLabelText('Card number')).toHaveValue('•••• •••• •••• ••••')
      expect(screen.getByRole('dialog')).not.toHaveTextContent('4242')
      await act(() => vi.advanceTimersByTimeAsync(1000))
      const done = screen.getByRole('dialog', { name: 'Pro is active' })
      const receipt = screen.getByTestId('demo-receipt')
      expect(receipt).toHaveTextContent('Pro · 99,000 ₫')
      expect(receipt).toHaveTextContent(/Valid until/)
      expect(receipt).not.toHaveTextContent(/DEMO-|4242|12\/39|•/)
      expect(within(done).queryByRole('textbox')).not.toBeInTheDocument()
      expect(localStorage.getItem('dbcas_demo_plan')).toBe('pro')
      // The order ID stays internal: stored, never shown.
      expect(JSON.parse(localStorage.getItem(DEMO_PLAN_META_KEY)).orderId).toMatch(/^DEMO-/)
      expect(storedText()).not.toMatch(/4242|12\/39|1239/)
      await user.click(screen.getByRole('button', { name: 'Done' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByText(/Pro · 99,000 VND \/ 30 days/)).toBeVisible()
      expect(screen.queryByRole('button', { name: 'Upgrade to Pro' })).not.toBeInTheDocument()
      expect(api.post).not.toHaveBeenCalled()
      expect(fetchSpy).not.toHaveBeenCalled()
      for (const spy of consoleSpies) {
        expect(JSON.stringify(spy.mock.calls)).not.toMatch(/4242|1239|12\/39/)
      }
    } finally {
      fetchSpy.mockRestore()
      consoleSpies.forEach((spy) => spy.mockRestore())
    }
  })

  it('declines any card other than the test card and keeps Free', async () => {
    const user = userEvent.setup()
    render(<UpgradeDialog open onClose={() => {}} />)
    await fillCard(user, DECLINED_CARD)
    await user.click(screen.getByRole('button', { name: /Confirm upgrade/ }))
    const number = screen.getByLabelText('Card number')
    expect(number).toHaveAttribute('aria-invalid', 'true')
    expect(number).toHaveAccessibleDescription(
      'This card was declined. Only the test card 4242 4242 4242 4242 is accepted.',
    )
    expect(screen.queryByRole('button', { name: 'Processing…' })).not.toBeInTheDocument()
    expect(localStorage.getItem('dbcas_demo_plan')).toBeNull()
    expect(storedText()).not.toMatch(/4000/)
  })

  it('explains invalid numbers, expiry dates and CVCs', async () => {
    const user = userEvent.setup()
    render(<UpgradeDialog open onClose={() => {}} />)
    await fillCard(user, '1234', '1320', '12')
    await user.click(screen.getByRole('button', { name: /Confirm upgrade/ }))
    expect(screen.getByLabelText('Card number')).toHaveAccessibleDescription(
      'Enter a valid card number.',
    )
    expect(screen.getByLabelText('Expiry date')).toHaveAccessibleDescription(
      'Enter the expiry date as MM/YY.',
    )
    expect(screen.getByLabelText('CVC')).toHaveAccessibleDescription('Enter the 3-digit CVC.')
    // Editing a field clears its message.
    await user.type(screen.getByLabelText('CVC'), '3')
    expect(screen.getByLabelText('CVC')).not.toHaveAttribute('aria-invalid')
    expect(localStorage.getItem('dbcas_demo_plan')).toBeNull()
  })

  it('clears the card fields when the checkout is cancelled and reopened', async () => {
    const user = userEvent.setup()
    inRouter(<DemoPlanPanel />)
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }))
    await fillCard(user)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(localStorage.getItem('dbcas_demo_plan')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }))
    for (const field of within(screen.getByRole('dialog')).getAllByRole('textbox')) {
      expect(field).toHaveValue('')
    }
    await fillCard(user)
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }))
    expect(screen.getByLabelText('Card number')).toHaveValue('')
    expect(storedText()).not.toMatch(/4242/)
  })

  it('shows the Vietnamese checkout without demo wording', async () => {
    const user = userEvent.setup()
    await act(() => setLocale('vi'))
    try {
      render(<UpgradeDialog open onClose={() => {}} />)
      const dialog = screen.getByRole('dialog', { name: 'Nâng cấp lên Pro' })
      expect(dialog).not.toHaveTextContent(/demo|mô phỏng|không thu phí/i)
      await user.type(screen.getByLabelText('Số thẻ'), DECLINED_CARD)
      await user.click(screen.getByRole('button', { name: /Xác nhận nâng cấp/ }))
      expect(screen.getByLabelText('Số thẻ')).toHaveAccessibleDescription(
        'Thẻ không được chấp nhận. Chỉ dùng được thẻ thử nghiệm 4242 4242 4242 4242.',
      )
    } finally {
      await act(() => setLocale('en'))
    }
  })

  it('checks card details entirely in the browser', () => {
    expect(luhnValid('4242424242424242')).toBe(true)
    expect(luhnValid('4242424242424241')).toBe(false)
    expect(formatCardNumber('4242-4242 4242x42424')).toBe('4242 4242 4242 4242')
    expect(formatExpiry('1239')).toBe('12/39')
    const now = new Date('2026-12-04T00:00:00Z')
    const ok = { number: '4242 4242 4242 4242', expiry: '12/26', cvc: '123' }
    expect(checkCard(ok, now)).toEqual({})
    expect(checkCard({ ...ok, expiry: '11/26' }, now)).toEqual({ expiry: 'expiryPast' })
    expect(checkCard({ ...ok, expiry: '00/30' }, now)).toEqual({ expiry: 'expiryInvalid' })
    expect(checkCard({ ...ok, number: '4000 0000 0000 0002' }, now)).toEqual({
      number: 'cardDeclined',
    })
    expect(checkCard({ ...ok, number: '4242 4242 4242 4241' }, now)).toEqual({
      number: 'cardInvalid',
    })
    expect(checkCard({ ...ok, cvc: '12' }, now)).toEqual({ cvc: 'cvcInvalid' })
  })

  it('enables the plan by default and restores a saved Pro plan', () => {
    localStorage.setItem('dbcas_demo_plan', 'pro')
    inRouter(<DemoPlanPanel />)
    expect(screen.getByText(/Pro · 99,000 VND \/ 30 days/)).toBeVisible()
    expect(screen.queryByText('DEMO')).not.toBeInTheDocument()
  })

  it('opens the checkout from the assessment notice', async () => {
    const user = userEvent.setup()
    inRouter(<DemoPlanNotice />)
    expect(screen.getByText(/Mode 2 is available on Pro/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro' }))
    expect(screen.getByRole('dialog', { name: 'Upgrade to Pro' })).toBeVisible()
  })

  it('renders static cost totals only for admins', () => {
    const { unmount } = inRouter(<DemoCostsPanel isAdmin={false} />)
    expect(screen.queryByTestId('demo-costs-panel')).not.toBeInTheDocument()
    unmount()
    inRouter(<DemoCostsPanel isAdmin />)
    const panel = screen.getByTestId('demo-costs-panel')
    expect(within(panel).getByText(/Sample data only/)).toBeVisible()
    expect(within(panel).getByText(/2026-11/)).toBeVisible()
    expect(within(panel).getByRole('link', { name: 'Open the cost report' })).toHaveAttribute(
      'href',
      '/admin/costs',
    )
  })
})

describe('plans page', () => {
  it('compares plans, upgrades and switches back to Free', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    inRouter(<UpgradePage />)
    expect(screen.getByRole('heading', { name: 'Plans and upgrade' })).toBeVisible()
    const free = screen.getByRole('region', { name: 'Free' })
    const pro = screen.getByRole('region', { name: 'Pro' })
    expect(within(free).getByText('Current plan')).toBeVisible()
    expect(within(pro).getByText('Mode 2 · adaptive AI questions')).toBeVisible()
    expect(screen.getByRole('table')).toHaveTextContent('Mode 1 · Question bank')
    expect(screen.queryByText('DEMO')).not.toBeInTheDocument()
    await user.click(within(pro).getByRole('button', { name: 'Upgrade to Pro' }))
    await completeCheckout(user)
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(within(pro).getByText('Current plan')).toBeVisible()
    expect(screen.getByText(/Pro is valid until/)).toBeVisible()
    expect(screen.queryByText(/DEMO-/)).not.toBeInTheDocument()
    await user.click(within(free).getByRole('button', { name: 'Switch to Free' }))
    expect(screen.getByRole('status')).toHaveTextContent('Switched back to Free.')
    expect(localStorage.getItem('dbcas_demo_plan')).toBe('free')
    expect(localStorage.getItem(DEMO_PLAN_META_KEY)).toBeNull()
  })
})

describe('admin cost report', () => {
  it('shows sample totals, AI breakdown and filterable simulated orders', async () => {
    const user = userEvent.setup()
    inRouter(<AdminCostsPage />)
    expect(screen.getByRole('heading', { name: 'Costs and plans' })).toBeVisible()
    expect(screen.getByText(/static sample data for the demo/)).toBeVisible()
    const latest = DEMO_COST_SAMPLE.at(-1)
    expect(screen.getAllByText(latest.month).length).toBeGreaterThan(0)
    expect(screen.getByText('Essay and SQL grading')).toBeVisible()
    const orders = screen.getAllByRole('table').at(-1)
    expect(within(orders).getAllByRole('row')).toHaveLength(8)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by month' }), '2026-10')
    expect(within(screen.getAllByRole('table').at(-1)).getAllByRole('row')).toHaveLength(4)
    await user.type(screen.getByRole('searchbox', { name: 'Search order ID or account' }), 'zzz')
    expect(screen.getByText('No orders match these filters.')).toBeVisible()
    expect(api.get).not.toHaveBeenCalled()
  })
})
