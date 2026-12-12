import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import api from '../api'
import AdminCostsPage from '../pages/admin/AdminCostsPage'
import { setLocale } from '../i18n'

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  apiMessage: (e, fb) => e?.response?.data?.error?.message || e?.message || fb,
}))

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation((url) => {
    if (url === '/admin/financial-report') {
      return Promise.resolve({
        data: {
          month: '2026-12',
          timezone: 'Asia/Ho_Chi_Minh',
          currency: 'VND',
          revenue: 99000,
          ai_cost: 12000,
          hosting_cost: 0,
          unpriced_ai_calls: 0,
          balance: 87000,
        },
      })
    }
    return Promise.resolve({ data: [] })
  })
})

afterEach(() => setLocale('en'))

describe('AdminCostsPage', () => {
  it('shows revenue, AI cost and balance without a hosting cost card', async () => {
    setLocale('vi')
    render(
      <MemoryRouter>
        <AdminCostsPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Doanh thu')).toBeInTheDocument()
    expect(screen.getByText('Chi phí AI ước tính')).toBeInTheDocument()
    expect(screen.getByText('Số dư còn lại')).toBeInTheDocument()
    expect(screen.queryByText('Chi phí Hosting')).not.toBeInTheDocument()
  })

  it('omits hosting cost in English as well', async () => {
    setLocale('en')
    render(
      <MemoryRouter>
        <AdminCostsPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Revenue')).toBeInTheDocument()
    expect(screen.getByText('Estimated AI cost')).toBeInTheDocument()
    expect(screen.getByText('Remaining')).toBeInTheDocument()
    expect(screen.queryByText('Hosting cost')).not.toBeInTheDocument()
  })
})
