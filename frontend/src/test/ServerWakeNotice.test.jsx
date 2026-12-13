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

it('keeps polling and showing the notice until a cold-starting server responds', async () => {
  vi.useFakeTimers()
  try {
    api.get
      .mockRejectedValueOnce({ response: { status: 502 } })
      .mockResolvedValueOnce({ data: { message: 'pong' } })
    render(<ServerWakeNotice />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('status')).toHaveTextContent('The demo server is starting…')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})
