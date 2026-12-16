import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { vi, beforeEach, afterEach, it, expect } from 'vitest'
import api from '../api'
import { setLocale } from '../i18n'
import EvaluationPage from '../pages/EvaluationPage'
import AssessmentsPage from '../pages/AssessmentsPage'
import AdminSystemPage from '../pages/admin/AdminSystemPage'
vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
  apiMessage: () => 'Kết nối gián đoạn. Hãy thử lại.',
}))
vi.mock('../components/EvaluationCharts', () => ({
  EvaluationCharts: ({ history = [] }) => (
    <div data-testid="charts">{history.length >= 2 ? 'TREND' : 'NO TREND'}</div>
  ),
}))
const result = {
  evaluation: {
    summary: 'Nhận xét dựa trên bằng chứng.',
    strengths: ['Điểm mạnh'],
    weaknesses: ['Điểm cần ôn'],
    suggestions: ['Luyện thêm'],
    learning_path: ['Ôn SELECT'],
    trend: null,
    question_comments: [
      { attempt_id: 1, question_id: 4, comment: 'Câu trả lời đúng.', essay_score_proposal: null },
    ],
  },
  evaluator_fallback: true,
}
const ready = {
  status: 'ready',
  provisional: false,
  final: true,
  attempt_count: 1,
  pending_count: 0,
  result,
  dimensions: {},
  history: [{ percentage: 80 }],
}
const provisional = {
  ...ready,
  status: 'provisional',
  provisional: true,
  final: false,
  approved: false,
  question_results: [
    { attempt_id: 1, question_id: 4, question_type: 'mcq', prompt: 'Q', score: 1, points: 1 },
  ],
  concept_results: [
    {
      concept_id: 1,
      concept_name: 'SELECT',
      competency_pct: 100,
      target_pct: 70,
      below_target: false,
      covered: true,
      strength: 'Đạt mục tiêu',
      weakness: null,
      recommendation: null,
    },
  ],
}
it('shows the zero-point cancellation result instead of waiting for AI evaluation', async () => {
  api.get.mockResolvedValue({
    data: {
      status: 'cancelled',
      final: true,
      attempt_count: 3,
      tab_leave_count: 3,
      cancel_reason: 'tab_leave_limit',
      score: { percentage: 0, earned: '0.00', possible: '3.00' },
      dimensions: {},
      history: [],
    },
  })
  renderEvaluation()
  await act(async () => {})
  expect(screen.getByRole('heading', { name: 'Attempt cancelled' })).toBeInTheDocument()
  expect(screen.getByText('0.00%')).toBeInTheDocument()
  expect(screen.getByText('Reason: tab-leave limit reached.')).toBeInTheDocument()
})

function renderEvaluation(overall = false) {
  return render(
    <MemoryRouter initialEntries={['/evaluations/7']}>
      <Routes>
        <Route path="/evaluations/:sessionId" element={<EvaluationPage overall={overall} />} />
      </Routes>
    </MemoryRouter>,
  )
}
beforeEach(() => vi.clearAllMocks())
afterEach(() => vi.useRealTimers())

it('shows loading, automatically refreshes and renders per-question feedback', async () => {
  // A pending practice view also reports progress; only review_status tells
  // it apart from an AI-official result.
  const progress = { stage: 'analysis', answers_total: 3, graded: 3, ai_step: 'running' }
  api.get
    .mockResolvedValueOnce({ data: { status: 'pending', progress, review_status: 'LEGACY' } })
    .mockResolvedValue({ data: ready })
  renderEvaluation()
  expect(screen.getByText('Loading…')).toBeInTheDocument()
  expect(await screen.findByText('The AI is analysing your work')).toBeInTheDocument()
  // Practice keeps Retry as the way out of a hung provider.
  expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument()
  expect(await screen.findByText('Câu trả lời đúng.', {}, { timeout: 3000 })).toBeInTheDocument()
  // one evaluation fetch, one session-result-kind fetch, then the bounded poll
  expect(api.get).toHaveBeenCalledTimes(3)
  expect(screen.getByText(/Rule-based fallback evaluation/)).toBeInTheDocument()
})
it('recovers from an offline request with a bounded explicit retry', async () => {
  api.get.mockRejectedValue(new Error('secret internal error'))
  api.post.mockResolvedValue({ data: ready })
  renderEvaluation()
  await screen.findByRole('alert')
  expect(screen.queryByText('secret internal error')).not.toBeInTheDocument()
  await userEvent.click(screen.getAllByRole('button', { name: /Retry/i }).at(-1))
  expect(await screen.findByText('Câu trả lời đúng.')).toBeInTheDocument()
  expect(api.post).toHaveBeenCalledWith('/evaluations/attempts/7/retry', null, { timeout: 15000 })
})
it('shows real grading progress and one final score, never a partial one', async () => {
  const progress = { stage: 'grading', answers_total: 3, graded: 1, ai_step: 'queued' }
  api.get
    .mockResolvedValueOnce({
      data: { status: 'pending', score: null, progress, review_status: 'PENDING' },
    })
    .mockResolvedValue({ data: ready })
  renderEvaluation()
  expect(await screen.findByText(/\(1\/3 questions\)/)).toBeInTheDocument()
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '23')
  expect(screen.queryByText(/%$/)).not.toBeInTheDocument()
  // An AI-official result: a retry would publish the rule-based fallback.
  expect(screen.queryByRole('button', { name: /Retry/i })).not.toBeInTheDocument()
  expect(api.post).not.toHaveBeenCalled()
  expect(await screen.findByText('Câu trả lời đúng.', {}, { timeout: 3000 })).toBeVisible()
})
it('rejects a ready response without feedback instead of rendering an empty chart screen', async () => {
  api.get.mockResolvedValue({ data: { status: 'ready', result: null } })
  renderEvaluation()
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.queryByTestId('charts')).not.toBeInTheDocument()
  expect(screen.getByText(/The evaluation is taking a long time/)).toBeInTheDocument()
})
it.each([0, 1, 3])('adapts overall evaluation to %s completed attempts', async (count) => {
  api.get.mockResolvedValue({
    data: {
      ...ready,
      status: count ? 'ready' : 'empty',
      attempt_count: count,
      pending_count: 2,
      history: Array.from({ length: count }, () => ({ percentage: 80 })),
      result: {
        ...result,
        evaluation: { ...result.evaluation, trend: count >= 2 ? 'Tiến bộ theo thời gian' : null },
      },
    },
  })
  renderEvaluation(true)
  await screen.findByRole('heading', { name: count ? 'Comments' : 'Start your learning path' })
  if (!count)
    expect(screen.getByRole('link', { name: 'Start practice' })).toHaveAttribute(
      'href',
      '/assessments',
    )
  else if (count === 1) {
    expect(screen.getByText('Complete another assessment to see a trend.')).toBeInTheDocument()
    expect(screen.getByTestId('charts')).toHaveTextContent('NO TREND')
  } else {
    expect(screen.getByTestId('charts')).toHaveTextContent('TREND')
    expect(screen.getByText('Tiến bộ theo thời gian')).toBeInTheDocument()
  }
  expect(screen.getByText(/2 assessments are awaiting/)).toBeInTheDocument()
})
it('shows the provisional AI result with an explicit label', async () => {
  api.get.mockResolvedValue({ data: provisional })
  renderEvaluation()
  expect(await screen.findByText(/Provisional result/)).toBeInTheDocument()
  expect(screen.getByText('Câu trả lời đúng.')).toBeVisible()
  expect(screen.getByText('Strengths and areas to improve by concept')).toBeInTheDocument()
  expect(screen.queryByText(/Approved by an administrator/)).not.toBeInTheDocument()
})
it('marks approved and adjusted results clearly', async () => {
  api.get.mockResolvedValue({
    data: { ...ready, final: true, approved: true, adjusted: true },
  })
  renderEvaluation()
  expect(await screen.findByText(/Approved by an administrator/)).toBeInTheDocument()
  expect(screen.getByText('Scores were adjusted')).toBeInTheDocument()
})
it('keeps provisional results visible and replaces them after approval without reloading', async () => {
  vi.useFakeTimers()
  let approved = false
  api.get.mockImplementation(() =>
    Promise.resolve({
      data: approved ? { ...ready, final: true, approved: true } : provisional,
    }),
  )
  renderEvaluation()
  await act(async () => {})
  expect(screen.getByText(/Provisional result/)).toBeVisible()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000)
  })
  expect(screen.getByText(/Provisional result/)).toBeVisible()
  expect(api.post).not.toHaveBeenCalled()
  approved = true
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000)
  })
  expect(screen.getByText(/Approved by an administrator/)).toBeVisible()
  expect(screen.getByText('Câu trả lời đúng.')).toBeVisible()
})
it('bounds provisional polling and offers a manual check', async () => {
  vi.useFakeTimers()
  api.get.mockResolvedValue({ data: provisional })
  renderEvaluation()
  await act(async () => {})
  await act(async () => vi.advanceTimersByTimeAsync(300_000))
  expect(
    screen.getByRole('heading', { name: 'Evaluation is still processing' }),
  ).toBeInTheDocument()
  const calls = api.get.mock.calls.length
  await act(async () => vi.advanceTimersByTimeAsync(60_000))
  expect(api.get).toHaveBeenCalledTimes(calls)
})
it('lets a slow AI analysis finish instead of forcing the rules after 45 seconds', async () => {
  vi.useFakeTimers()
  api.get.mockResolvedValue({ data: { status: 'processing' } })
  api.post.mockResolvedValue({ data: ready })
  renderEvaluation()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(90_000)
  })
  expect(api.post).not.toHaveBeenCalled()
  expect(screen.getByText('The AI is analysing your work')).toBeInTheDocument()
  expect(screen.getByText('Waiting for 1:30')).toBeInTheDocument()
  api.get.mockResolvedValue({ data: ready })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500)
  })
  expect(screen.getByText('Câu trả lời đúng.')).toBeInTheDocument()
  expect(screen.queryByText('The AI is analysing your work')).not.toBeInTheDocument()
})
it('prevents double submit, shows generation state and keeps the request id for retry', async () => {
  api.get.mockImplementation((url) =>
    Promise.resolve({
      data:
        url === '/practice/options'
          ? {
              question_count: { min: 1, default: 5, max: 13, presets: [5, 10, 13] },
              concepts: [{ concept_id: 1, concept_name: 'SELECT' }],
            }
          : [],
    }),
  )
  let reject
  api.post.mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  )
  render(
    <MemoryRouter>
      <AssessmentsPage />
    </MemoryRouter>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Select all concepts' }))
  const button = screen.getByRole('button', { name: 'Start' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(api.post).toHaveBeenCalledTimes(1)
  const id = api.post.mock.calls[0][1].request_id
  const setup = api.post.mock.calls[0][1]
  expect(screen.getAllByText('Preparing your assessment…').length).toBeGreaterThan(0)
  await act(async () => reject(new Error('offline')))
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(api.post.mock.calls[1][1].request_id).toBe(id)
  expect(api.post.mock.calls[1][1]).toEqual(setup)
})
it('shows the mandatory review workflow and AI status without a release toggle', async () => {
  api.get.mockResolvedValue({
    data: {
      database: 'PostgreSQL 17',
      pipeline: 'Prompt Builder → Evaluator → Admin review',
    },
  })
  render(<AdminSystemPage />)
  expect(
    await screen.findByText(/how a result is published depends on the assessment mode/),
  ).toBeInTheDocument()
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Lưu cấu hình' })).not.toBeInTheDocument()
  expect(screen.getAllByText(/Prompt builder/).length).toBeGreaterThan(0)
  expect(screen.getByText(/A Mode 1 test is published automatically/)).toBeInTheDocument()
  expect(
    screen.getByText(/Mode 2 sessions and review requests go to the administrator/),
  ).toBeInTheDocument()
})
it('renders only covered concepts in the learner summary and reloads evaluation when locale changes', async () => {
  api.get.mockImplementation((url) => {
    if (url === '/sessions/7') {
      return Promise.resolve({ data: { session_id: 7, status: 'completed' } })
    }
    return Promise.resolve({
      data: {
        ...ready,
        concept_results: [
          {
            concept_id: 1,
            concept_name: 'SELECT',
            competency_pct: 100,
            target_pct: 70,
            below_target: false,
            covered: true,
            strength: 'Good SELECT mastery',
            weakness: null,
            recommendation: null,
          },
          {
            concept_id: 2,
            concept_name: 'MVCC model',
            competency_pct: null,
            target_pct: 70,
            below_target: false,
            covered: false,
            strength: null,
            weakness: 'No question yet.',
            recommendation: 'Add questions',
          },
        ],
      },
    })
  })
  renderEvaluation()
  expect(await screen.findByText('SELECT')).toBeInTheDocument()
  expect(screen.queryByText('MVCC model')).not.toBeInTheDocument()
  expect(screen.queryByText(/No question yet\./)).not.toBeInTheDocument()

  const beforeCalls = api.get.mock.calls.filter(([url]) =>
    url.startsWith('/evaluations/attempts/'),
  ).length
  await act(async () => {
    setLocale('vi')
  })
  const afterCalls = api.get.mock.calls.filter(([url]) =>
    url.startsWith('/evaluations/attempts/'),
  ).length
  expect(afterCalls).toBe(beforeCalls + 1)
  await act(async () => {
    setLocale('en')
  })
})
it('localizes generic Mode 2 session titles live across EN <-> VI and preserves custom titles', async () => {
  let activeTitleLocale = 'en'
  api.get.mockImplementation((url) => {
    if (url === '/sessions/34') {
      return Promise.resolve({
        data: {
          session_id: 34,
          status: 'completed',
          runner_mode: 'ai_adaptive',
          result_kind: 'estimated_ability',
          assessment_title:
            activeTitleLocale === 'en' ? 'Custom adaptive session' : 'Bài thích ứng tự chọn',
        },
      })
    }
    if (url === '/sessions/35') {
      return Promise.resolve({
        data: {
          session_id: 35,
          status: 'completed',
          runner_mode: 'fixed',
          assessment_title: 'Midterm SQL',
        },
      })
    }
    return Promise.resolve({ data: ready })
  })

  await act(async () => {
    setLocale('en')
  })
  const view = render(
    <MemoryRouter initialEntries={['/evaluations/34']}>
      <Routes>
        <Route path="/evaluations/:sessionId" element={<EvaluationPage />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(await screen.findByText('Custom adaptive session')).toBeInTheDocument()

  activeTitleLocale = 'vi'
  await act(async () => {
    setLocale('vi')
  })
  expect(await screen.findByText('Bài thích ứng tự chọn')).toBeInTheDocument()
  view.unmount()

  render(
    <MemoryRouter initialEntries={['/evaluations/35']}>
      <Routes>
        <Route path="/evaluations/:sessionId" element={<EvaluationPage />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(await screen.findByText('Midterm SQL')).toBeInTheDocument()
  await act(async () => {
    setLocale('en')
  })
  expect(screen.getByText('Midterm SQL')).toBeInTheDocument()
})
