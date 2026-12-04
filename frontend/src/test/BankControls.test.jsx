import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import api from '../api'
import AdminQuestionsPage from '../pages/admin/AdminQuestionsPage'
import AdminAssessmentsPage from './historical/AdminAssessmentsPage'

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  apiMessage: (e) => e.message,
}))
const row = {
  question_id: 7,
  question_type: 'mcq',
  prompt: 'Projection',
  difficulty_level: 1,
  status: 'validated',
  source: 'bank',
  concepts: [
    { concept_id: 3, concept_code: 'SQL-SELECT', concept_name: 'SELECT', confirmed: true },
  ],
}
beforeEach(() => {
  vi.resetAllMocks()
  api.get.mockImplementation((url) =>
    Promise.resolve({ data: url === '/admin/concepts' ? row.concepts : [row] }),
  )
})

it('filters by real concept IDs and sends the selected value to the backend', async () => {
  render(<AdminQuestionsPage />)
  await screen.findByText('Projection')
  await userEvent.click(screen.getByRole('button', { name: 'More filters' }))
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Filter by concept' }), '3')
  await waitFor(() =>
    expect(api.get).toHaveBeenLastCalledWith(
      '/admin/questions',
      expect.objectContaining({ params: { concept_id: '3', limit: 12, offset: 0 } }),
    ),
  )
})

it('debounces text search and cancels superseded requests', async () => {
  render(<AdminQuestionsPage />)
  await screen.findByText('Projection')
  const firstSignal = api.get.mock.calls.find(([url]) => url === '/admin/questions')[1].signal
  await userEvent.type(screen.getByRole('textbox', { name: 'Search prompt' }), 'normalization')
  await waitFor(() =>
    expect(api.get).toHaveBeenLastCalledWith(
      '/admin/questions',
      expect.objectContaining({ params: { q: 'normalization', limit: 12, offset: 0 } }),
    ),
  )
  expect(firstSignal.aborted).toBe(true)
  expect(
    api.get.mock.calls.filter(([url, options]) => url === '/admin/questions' && options.params.q),
  ).toHaveLength(1)
})

it('pages the bank on the server and shows the total number of matches', async () => {
  api.get.mockImplementation((url) =>
    Promise.resolve(
      url === '/admin/concepts'
        ? { data: row.concepts }
        : { data: [row], headers: { 'x-total-count': '4046' } },
    ),
  )
  render(<AdminQuestionsPage />)
  await screen.findByText('Projection')
  expect(api.get).toHaveBeenCalledWith(
    '/admin/questions',
    expect.objectContaining({ params: { limit: 12, offset: 0 } }),
  )
  expect(screen.getByText('Questions (4046)')).toBeInTheDocument()
  expect(screen.getByText('Page 1 of 338')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /Next/ }))
  await waitFor(() =>
    expect(api.get).toHaveBeenLastCalledWith(
      '/admin/questions',
      expect.objectContaining({ params: { limit: 12, offset: 12 } }),
    ),
  )
})

it('returns to the new last page when the current page has been emptied', async () => {
  api.get.mockImplementation((url, options) => {
    if (url === '/admin/concepts') return Promise.resolve({ data: row.concepts })
    // 13 matches (two pages) on the first load; the only question of page 2
    // was removed before the admin opens it, leaving 12 (one page).
    if (options.params.offset === 0)
      return Promise.resolve({ data: [row], headers: { 'x-total-count': '13' } })
    return Promise.resolve({ data: [], headers: { 'x-total-count': '12' } })
  })
  render(<AdminQuestionsPage />)
  await screen.findByText('Projection')
  await userEvent.click(screen.getByRole('button', { name: /Next/ }))
  await waitFor(() =>
    expect(api.get).toHaveBeenLastCalledWith(
      '/admin/questions',
      expect.objectContaining({ params: { limit: 12, offset: 0 } }),
    ),
  )
  expect(await screen.findByText('Projection')).toBeInTheDocument()
  expect(screen.queryByText('No questions match')).not.toBeInTheDocument()
})

it('labels assessment fields and fixes the documented question and time limits', async () => {
  api.get.mockResolvedValue({ data: [] })
  render(<AdminAssessmentsPage />)
  await userEvent.click(screen.getByRole('button', { name: 'New assessment' }))
  expect(screen.getByRole('textbox', { name: 'Assessment title' })).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Assessment description' })).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Target concept 1' })).toBeInTheDocument()
  expect(
    screen.getByRole('spinbutton', { name: 'Maximum difficulty for concept 1' }),
  ).toBeInTheDocument()
  expect(
    screen.getByText('Fixed contract: 13 questions · 60 min · 10 MCQ · 2 SQL · 1 essay'),
  ).toBeInTheDocument()
})
