import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import Layout from '../components/Layout'
import { useAuth } from '../auth'

vi.mock('../auth', () => ({ useAuth: vi.fn() }))

const logout = vi.fn()

beforeEach(() => {
  localStorage.clear()
  logout.mockReset()
  useAuth.mockReturnValue({
    account: { account_id: 7, full_name: 'Lan Pham', email: 'lan@test.dev', roles: ['Learner'] },
    hasRole: (role) => role === 'Learner',
    logout,
  })
})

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
  expect(screen.getByRole('button', { name: 'Log out' })).toBeVisible()
  expect(screen.getByRole('link', { name: /Plan & upgrade/ })).toHaveAttribute('href', '/upgrade')
  await user.keyboard('{Escape}')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(trigger).toHaveFocus()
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
