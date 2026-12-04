import { act, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import api from '../api'
import ServerWakeNotice from '../components/ServerWakeNotice'
import { setLocale } from '../i18n'

vi.mock('../api', () => ({
  default: { get: vi.fn() },
  SERVER_SLOW_EVENT: 'dbcas:server-slow',
}))

beforeEach(async () => {
  vi.resetAllMocks()
  api.get.mockResolvedValue({ data: { status: 'ok' } })
  await act(() => setLocale('en'))
})

it('wakes the API early and explains a cold start only while requests are slow', async () => {
  render(<ServerWakeNotice />)
  expect(api.get).toHaveBeenCalledWith('/ping')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  act(() => window.dispatchEvent(new CustomEvent('dbcas:server-slow', { detail: true })))
  expect(screen.getByRole('status')).toHaveTextContent('The demo server is starting…')
  // It overlays the page header: clicks must reach the controls below it.
  expect(screen.getByRole('status')).toHaveClass('pointer-events-none')
  act(() => window.dispatchEvent(new CustomEvent('dbcas:server-slow', { detail: false })))
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
