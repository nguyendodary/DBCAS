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
} from '../demo/freePro'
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

async function completeCheckout(user) {
  await user.click(screen.getByRole('button', { name: /Confirm upgrade/ }))
  expect(screen.getByRole('button', { name: 'Processing…' })).toBeDisabled()
  await act(() => vi.advanceTimersByTimeAsync(1000))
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

  it('upgrades through the simulated checkout and shows a receipt', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    inRouter(<DemoPlanPanel />)
    expect(screen.getByText(/Free · 5 sessions per day/)).toBeVisible()
    expect(screen.getByRole('meter', { name: /Sessions used today/ })).toHaveAttribute(
      'aria-valuenow',
      '2',
    )
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro (Demo)' }))
    const dialog = screen.getByRole('dialog', { name: 'Upgrade to Pro (Demo)' })
    expect(within(dialog).getByText(/no charge, no API call/)).toBeVisible()
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument()
    await completeCheckout(user)
    expect(screen.getByRole('dialog', { name: 'Pro (Demo) is active' })).toBeVisible()
    expect(screen.getByTestId('demo-receipt')).toHaveTextContent(/DEMO-\d{6}-[A-Z0-9]{4}/)
    expect(localStorage.getItem('dbcas_demo_plan')).toBe('pro')
    expect(JSON.parse(localStorage.getItem(DEMO_PLAN_META_KEY)).orderId).toMatch(/^DEMO-/)
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText(/Pro \(Demo\) · 99,000 VND \/ 30 days/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Upgrade to Pro (Demo)' })).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('keeps the plan unchanged when the checkout is cancelled', async () => {
    const user = userEvent.setup()
    render(<UpgradeDialog open onClose={() => {}} />)
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    expect(localStorage.getItem('dbcas_demo_plan')).toBeNull()
    await user.keyboard('{Escape}')
    expect(localStorage.getItem('dbcas_demo_plan')).toBeNull()
  })

  it('enables the demo by default and restores a saved Pro plan', () => {
    localStorage.setItem('dbcas_demo_plan', 'pro')
    inRouter(<DemoPlanPanel />)
    expect(screen.getByText(/Pro \(Demo\) · 99,000 VND \/ 30 days/)).toBeVisible()
  })

  it('opens the checkout from the assessment notice', async () => {
    const user = userEvent.setup()
    inRouter(<DemoPlanNotice />)
    expect(screen.getByText(/Mode 2 is available on Pro/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Upgrade to Pro (Demo)' }))
    expect(screen.getByRole('dialog', { name: 'Upgrade to Pro (Demo)' })).toBeVisible()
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
    await user.click(within(pro).getByRole('button', { name: 'Upgrade to Pro (Demo)' }))
    await completeCheckout(user)
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(within(pro).getByText('Current plan')).toBeVisible()
    expect(screen.getByText(/Pro \(Demo\) is valid until/)).toBeVisible()
    await user.click(within(free).getByRole('button', { name: 'Switch to Free' }))
    expect(screen.getByRole('status')).toHaveTextContent('Switched back to Free (Demo)')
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
