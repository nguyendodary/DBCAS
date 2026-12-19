import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Layout from '../components/Layout'
import SettingsPage from '../pages/SettingsPage'
import api from '../api'
import { useAuth } from '../auth'
import { resetPlan } from '../plan'

vi.mock('../auth', () => ({ useAuth: vi.fn() }))

const logout = vi.fn()
const FREE_PLAN = {
  plan: 'free',
  pro_until: null,
  expired: false,
  days_left: 0,
  can_renew: false,
  renew_opens_at: null,
  price_vnd: 99000,
  pro_days: 30,
  history: [],
  receipt: null,
  free_limit: 10,
  free_used: 0,
  free_remaining: 10,
}
const plansOff = { response: { status: 404, data: { error: { code: 'plan_unavailable' } } } }

beforeEach(() => {
  localStorage.clear()
  resetPlan()
  logout.mockReset()
  vi.spyOn(api, 'get').mockImplementation((url) =>
    url === '/plan' ? Promise.resolve({ data: FREE_PLAN }) : Promise.reject(new Error('offline')),
  )
  useAuth.mockReturnValue({
    account: { account_id: 7, full_name: 'Lan Pham', email: 'lan@test.dev', roles: ['Learner'] },
    hasRole: (role) => role === 'Learner',
    logout,
  })
})

afterEach(() => vi.restoreAllMocks())

const renderLayout = () =>
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Layout>
        <p>content</p>
      </Layout>
    </MemoryRouter>,
  )

it('opens the learner account menu by click and closes it with Escape', async () => {
  const user = userEvent.setup()
  renderLayout()
  const trigger = screen.getByRole('button', { name: 'Account menu' })
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument()
  await user.click(trigger)
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')
  expect(screen.getByRole('button', { name: 'Log out' })).toBeVisible()
  expect(await screen.findByRole('link', { name: /Plan & upgrade/ })).toHaveAttribute(
    'href',
    '/upgrade',
  )
  expect(screen.getByText('Free', { exact: true })).toBeVisible()
  await user.keyboard('{Escape}')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(trigger).toHaveFocus()
})

it('leaves the plan link out when the server has no plans', async () => {
  const user = userEvent.setup()
  api.get.mockImplementation(() => Promise.reject(plansOff))
  renderLayout()
  await user.click(screen.getByRole('button', { name: 'Account menu' }))
  expect(screen.getByRole('button', { name: 'Log out' })).toBeVisible()
  await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('/plan'))
  expect(screen.queryByRole('link', { name: /Plan & upgrade/ })).not.toBeInTheDocument()
})

it('signs out from the account menu', async () => {
  const user = userEvent.setup()
  renderLayout()
  await user.click(screen.getByRole('button', { name: 'Account menu' }))
  await user.click(screen.getByRole('button', { name: 'Log out' }))
  expect(logout).toHaveBeenCalledTimes(1)
})

it('keeps the menu open when a hover-opened trigger is clicked', async () => {
  const user = userEvent.setup()
  renderLayout()
  const trigger = screen.getByRole('button', { name: 'Account menu' })
  await user.hover(trigger)
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await user.click(trigger)
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await user.click(trigger)
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
})

it('keeps the theme and language controls only in settings on the settings route', async () => {
  const { container } = render(
    <MemoryRouter initialEntries={['/settings']}>
      <Layout>
        <SettingsPage />
      </Layout>
    </MemoryRouter>,
  )
  await screen.findByRole('heading', { name: 'Settings' })
  expect(container.querySelectorAll('.theme-selector')).toHaveLength(1)
  expect(container.querySelectorAll('.language-selector')).toHaveLength(1)
})
