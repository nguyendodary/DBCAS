import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import api from '../api'
import AdminCostsPage from '../pages/admin/AdminCostsPage'
import { setLocale } from '../i18n'

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  apiMessage: (e, fb) => e?.response?.data?.error?.message || e?.message || fb,
}))

vi.mock('react-chartjs-2', async () => {
  const React = await import('react')
  const mk = (name) => (props) =>
    React.createElement('div', {
      'data-testid': name,
      'aria-label': props['aria-label'],
      'data-payload': JSON.stringify(props.data),
    })
  return { Bar: mk('bar') }
})

const REPORT = {
  month: '2026-12',
  timezone: 'Asia/Ho_Chi_Minh',
  currency: 'VND',
  purchase_count: 2,
  revenue: 198000,
  ai_cost: 1669,
  ai_cost_usd: '0.064204',
  ai_calls: 51,
  prompt_tokens: 103862,
  completion_tokens: 27538,
  hosting_cost: 0,
  unpriced_ai_calls: 0,
  balance: 196331,
  daily: [
    { date: '2026-12-10', revenue: 198000, ai_cost: 700, ai_cost_usd: '0.027', ai_calls: 25 },
    { date: '2026-12-11', revenue: 0, ai_cost: 969, ai_cost_usd: '0.037204', ai_calls: 26 },
  ],
  by_task: [
    {
      task_type: 'attempt_evaluation',
      calls: 20,
      prompt_tokens: 96198,
      completion_tokens: 17917,
      ai_cost: 1309,
      ai_cost_usd: '0.05036',
    },
    {
      task_type: 'ai_practice',
      calls: 31,
      prompt_tokens: 7664,
      completion_tokens: 9621,
      ai_cost: 360,
      ai_cost_usd: '0.013844',
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockImplementation((url) => {
    if (url === '/admin/financial-report') {
      return Promise.resolve({ data: REPORT })
    }
    return Promise.resolve({ data: [] })
  })
})

afterEach(() => setLocale('en'))

describe('AdminCostsPage', () => {
  it('shows revenue, real AI cost, charts, and omits hosting and unknown-plan cards (vi)', async () => {
    setLocale('vi')
    render(
      <MemoryRouter>
        <AdminCostsPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Doanh thu')).toBeInTheDocument()
    expect(screen.getByText('Chi phí AI')).toBeInTheDocument()
    expect(screen.getByText('Số dư còn lại')).toBeInTheDocument()
    expect(screen.getByText(/51 lượt gọi · 131\.400 token/)).toBeInTheDocument()
    expect(screen.queryByText('Chi phí Hosting')).not.toBeInTheDocument()
    expect(screen.queryByText('Chi phí AI ước tính')).not.toBeInTheDocument()
    expect(screen.queryByText('Chưa có dữ liệu gói')).not.toBeInTheDocument()
    expect(screen.getByText('Chi phí AI & doanh thu theo ngày')).toBeInTheDocument()
    expect(screen.getByText('Cơ cấu chi phí AI theo loại tác vụ')).toBeInTheDocument()
    expect(screen.getAllByTestId('bar')).toHaveLength(2)
    await waitFor(() => expect(screen.getByText('Không có tài khoản phù hợp.')).toBeInTheDocument())
  })

  it('omits hosting and unknown-plan cards in English and renders both charts', async () => {
    setLocale('en')
    render(
      <MemoryRouter>
        <AdminCostsPage />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Revenue')).toBeInTheDocument()
    expect(screen.getByText('AI cost')).toBeInTheDocument()
    expect(screen.getByText('Remaining')).toBeInTheDocument()
    expect(screen.getByText(/51 calls · 131,400 tokens/)).toBeInTheDocument()
    expect(screen.queryByText('Hosting cost')).not.toBeInTheDocument()
    expect(screen.queryByText('No plan data')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('bar')).toHaveLength(2)
    await waitFor(() => expect(screen.getByText('No matching accounts.')).toBeInTheDocument())
  })
})
