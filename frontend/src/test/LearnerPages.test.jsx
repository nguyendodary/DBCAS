import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { vi } from 'vitest'
import api from '../api'
import AssessmentsPage from '../pages/AssessmentsPage'
import HistoryPage from '../pages/HistoryPage'
import EvidencePage from '../pages/EvidencePage'

vi.mock('../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  apiMessage: (e, fb) => e?.response?.data?.error?.message || e?.message || fb,
}))

const SESSIONS = [
  {
    session_id: 42,
    assessment_id: 5,
    assessment_title: 'PostgreSQL Midterm',
    status: 'completed',
    started_at: '2026-11-20T10:00:00Z',
    expires_at: '2026-11-20T11:00:00Z',
    submitted_at: '2026-11-20T10:30:00Z',
    served_count: 4,
    answered_count: 3,
  },
  {
    session_id: 43,
    assessment_id: 5,
    assessment_title: 'PostgreSQL Midterm',
    status: 'in_progress',
    started_at: '2026-11-21T10:00:00Z',
    expires_at: '2026-11-21T11:00:00Z',
    submitted_at: null,
    served_count: 2,
    answered_count: 1,
  },
]

function renderRoutes(initial, element, path) {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route path={path} element={element} />
        <Route path="/exam/:id" element={<div>EXAM ROOM</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  api.post.mockImplementation((url) =>
    Promise.resolve({
      data:
        url === '/practice/preview'
          ? { can_start: true, uncovered_concepts: [], notice: null }
          : { session_id: 99 },
    }),
  )
})

const OPTIONS = {
  question_count: { min: 1, default: 5, max: 13, presets: [5, 10, 13] },
  result_flow: 'IMMEDIATE',
  concepts: [
    { concept_id: 1, concept_name: 'SELECT' },
    { concept_id: 2, concept_name: 'JOIN' },
  ],
}
function mockPractice(sessions = [], options = OPTIONS) {
  api.get.mockImplementation((url) =>
    Promise.resolve({ data: url === '/practice/options' ? { ...OPTIONS, ...options } : sessions }),
  )
}
describe('AssessmentsPage', () => {
  it('uses the shared default test mix and exactly one difficulty band', async () => {
    mockPractice()
    api.post.mockResolvedValue({ data: { session_id: 99 } })
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    await userEvent.click(await screen.findByRole('button', { name: 'SELECT', exact: true }))
    expect(screen.getByLabelText('MCQ')).toHaveValue(10)
    expect(screen.getByLabelText('SQL')).toHaveValue(2)
    expect(screen.getByLabelText('Essay')).toHaveValue(1)
    expect(screen.getByText('13 questions in this session.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Easy/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Medium' })).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(api.post).toHaveBeenCalledWith(
      '/practice/start',
      expect.objectContaining({
        question_count: 13,
        question_mix: { mcq: 10, sql: 2, essay: 1 },
      }),
    )
  })
  it('shows selectable concepts and one default difficulty band without an exam list', async () => {
    mockPractice()
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    expect(await screen.findByRole('button', { name: /SELECT/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: /JOIN/ })).toHaveAttribute('aria-pressed', 'false')
    const selectedBands = ['Easy', 'Medium', 'Hard'].filter(
      (label) =>
        screen.getByRole('button', { name: new RegExp(label) }).getAttribute('aria-pressed') ===
        'true',
    )
    expect(selectedBands).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(api.get).not.toHaveBeenCalledWith('/assessments')
  })
  it('starts a bank-only test with the selected scope and mix', async () => {
    mockPractice()
    api.post.mockResolvedValue({ data: { session_id: 99 } })
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    await userEvent.click(await screen.findByRole('button', { name: 'Select all concepts' }))
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(api.post).toHaveBeenCalledWith(
      '/practice/start',
      expect.objectContaining({
        assessment_style: 'FIXED',
        concept_ids: [1, 2],
        source: 'bank',
        question_count: 13,
        question_mix: { mcq: 10, sql: 2, essay: 1 },
        difficulties: ['EASY'],
        request_id: expect.any(String),
      }),
    )
    expect(await screen.findByText('EXAM ROOM')).toBeInTheDocument()
  })
  it('discloses uncovered concepts before creating the session and continues on request', async () => {
    mockPractice()
    api.post.mockImplementation((url) =>
      Promise.resolve({
        data:
          url === '/practice/preview'
            ? {
                can_start: true,
                uncovered_concepts: [{ concept_id: 9, concept_name: 'Indexing' }],
                notice: 'Indexing chưa có câu hỏi phù hợp.',
              }
            : { session_id: 99 },
      }),
    )
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    await userEvent.click(await screen.findByRole('button', { name: 'Select all concepts' }))
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(
      await screen.findByRole('heading', { name: 'Some concepts have no suitable questions' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Indexing')).toBeInTheDocument()
    // The stored Vietnamese notice is replaced by the localized explanation.
    expect(
      screen.getByText(/The bank has no suitable questions for these concepts/),
    ).toBeInTheDocument()
    expect(screen.queryByText('Indexing chưa có câu hỏi phù hợp.')).not.toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalledWith('/practice/start', expect.anything())
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(api.post).toHaveBeenCalledWith('/practice/start', expect.objectContaining({}))
    expect(await screen.findByText('EXAM ROOM')).toBeInTheDocument()
  })
  it('resumes the real active session without posting another start', async () => {
    mockPractice(SESSIONS)
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    const link = await screen.findByRole('link', { name: 'Continue assessment' })
    expect(link).toHaveAttribute('href', '/exam/43')
    await userEvent.click(link)
    expect(await screen.findByText('EXAM ROOM')).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })
  it('starts a single concept in two clicks without deselecting the whole catalog', async () => {
    mockPractice()
    api.post.mockResolvedValue({ data: { session_id: 99 } })
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    await userEvent.click(await screen.findByRole('button', { name: 'JOIN', exact: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Start', exact: true }))
    expect(api.post).toHaveBeenCalledWith(
      '/practice/start',
      expect.objectContaining({ concept_ids: [2] }),
    )
    expect(await screen.findByText('EXAM ROOM')).toBeInTheDocument()
  })
  it('shows a start failure next to the start button', async () => {
    mockPractice()
    api.post.mockRejectedValue({
      response: {
        data: { error: { code: 'insufficient_question_pool', details: { available: 1 } } },
      },
    })
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    await userEvent.click(await screen.findByRole('button', { name: 'JOIN', exact: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not create the assessment. Try again.')
    expect(alert.parentElement).toBe(screen.getByRole('button', { name: 'Retry' }).parentElement)
  })
  it('offers the bank only, with no AI source selector', async () => {
    mockPractice()
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    await screen.findByRole('button', { name: /SELECT/ })
    expect(screen.queryByRole('radio', { name: 'AI tạo câu hỏi' })).not.toBeInTheDocument()
    expect(screen.getByText('This test uses the validated question bank only.')).toBeInTheDocument()
  })
  it('allows a new test after completed history without reusing an exam', async () => {
    mockPractice([SESSIONS[0]])
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    expect(await screen.findByRole('button', { name: 'Start' })).toBeDisabled()
    expect(screen.queryByText('PostgreSQL Midterm')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /JOIN/ }))
    expect(screen.getByRole('button', { name: /JOIN/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /SELECT/ })).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(screen.getByRole('button', { name: /JOIN/ }))
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Select all concepts' }))
    expect(screen.getByRole('button', { name: /JOIN/ })).toHaveAttribute('aria-pressed', 'true')
  })
  it.each(['EASY', 'MEDIUM', 'HARD'])(
    'allows selection of only %s and submits exactly that difficulty',
    async (band) => {
      mockPractice()
      api.post.mockResolvedValue({ data: { session_id: 99 } })
      renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
      await userEvent.click(await screen.findByRole('button', { name: 'Select all concepts' }))
      const label = { EASY: 'Easy', MEDIUM: 'Medium', HARD: 'Hard' }[band]
      await userEvent.click(screen.getByRole('button', { name: new RegExp(label) }))
      await userEvent.click(screen.getByRole('button', { name: 'Start' }))
      expect(api.post.mock.calls[0][1].difficulties).toEqual([band])
    },
  )
  it('keeps historic serialized scores out of setup and uses the bank source', async () => {
    mockPractice([
      { ...SESSIONS[0], overall_result_pct: '45.00' },
      { ...SESSIONS[0], session_id: 44, overall_result_pct: '85.00' },
    ])
    api.post.mockResolvedValue({ data: { session_id: 99 } })
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    await userEvent.click(await screen.findByRole('button', { name: 'Select all concepts' }))
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(api.post.mock.calls[0][1].source).toBe('bank')
    expect(api.post.mock.calls[0][1].question_mix).toEqual({ mcq: 10, sql: 2, essay: 1 })
    expect(await screen.findByText('EXAM ROOM')).toBeInTheDocument()
  })
  it('shows an actionable empty state when concepts are missing', async () => {
    mockPractice([], { concepts: [] })
    renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    expect(await screen.findByText('The bank has no concepts yet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument()
  })
  it('mounts the looping hero video on the assessments setup page', async () => {
    mockPractice()
    const { container } = renderRoutes('/assessments', <AssessmentsPage />, '/assessments')
    expect(await screen.findByRole('button', { name: /SELECT/ })).toBeInTheDocument()
    expect(container.querySelector('video.hero-video')).toBeInTheDocument()
  })
})

describe('HistoryPage', () => {
  it('renders sessions with status badges and the right links', async () => {
    api.get.mockResolvedValue({ data: SESSIONS })
    renderRoutes('/history', <HistoryPage />, '/history')
    const titles = await screen.findAllByText('PostgreSQL Midterm')
    expect(titles).toHaveLength(2)
    expect(screen.getByText('Completed')).toBeInTheDocument()
    expect(screen.getByText('In progress')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Resume' })).toHaveAttribute('href', '/exam/43')
    expect(screen.getByRole('link', { name: 'Evidence' })).toHaveAttribute('href', '/history/42')
  })

  it('labels a provisional practice result without presenting it as final', async () => {
    mockPractice([
      {
        ...SESSIONS[0],
        release_status: 'provisional_ai',
        provisional: true,
        overall_result_pct: 80,
        concepts: [],
      },
    ])
    renderRoutes('/history', <HistoryPage />, '/history')
    expect(
      await screen.findAllByText('Provisional — awaiting administrator approval'),
    ).not.toHaveLength(0)
    expect(screen.getByRole('link', { name: 'View evaluation' })).toHaveAttribute(
      'href',
      '/evaluations/42',
    )
  })
  it('shows an empty state for a fresh learner', async () => {
    api.get.mockResolvedValue({ data: [] })
    renderRoutes('/history', <HistoryPage />, '/history')
    expect(await screen.findByText(/No sessions yet/)).toBeInTheDocument()
  })

  it('shows an error state when the request fails', async () => {
    api.get.mockRejectedValue({ response: { data: { error: { message: 'nope' } } } })
    renderRoutes('/history', <HistoryPage />, '/history')
    expect(await screen.findByRole('alert')).toHaveTextContent('nope')
  })
})

describe('EvidencePage', () => {
  const EVIDENCE = {
    session_id: 42,
    status: 'completed',
    items: [
      {
        attempt_id: 7,
        seq_no: 1,
        question_id: 30,
        question_type: 'mcq',
        prompt: 'Which retrieves all rows?',
        difficulty_level: 1,
        points: '1.00',
        score: '1.00',
        is_correct: true,
        served_at: '2026-11-20T10:01:00Z',
        submitted_at: '2026-11-20T10:02:00Z',
        selected_option_id: 2,
        options: [
          { option_id: 1, option_label: 'A', option_text: 'GET *', is_correct: false },
          { option_id: 2, option_label: 'B', option_text: 'SELECT *', is_correct: true },
        ],
        sql_answer: null,
        essay_answer: null,
        concepts: [{ concept_id: 10, concept_name: 'SELECT', concept_code: 'SQL-SELECT' }],
        grading_detail: { feedback: 'Well done' },
      },
    ],
  }

  it('renders the graded attempt with correct-answer evidence', async () => {
    api.get.mockResolvedValue({ data: EVIDENCE })
    renderRoutes('/history/42', <EvidencePage />, '/history/:sessionId')
    expect(await screen.findByText(/Which retrieves all rows/)).toBeInTheDocument()
    expect(screen.getByText(/SELECT \*/)).toBeInTheDocument()
    expect(screen.getByText(/\(your answer\)/)).toBeInTheDocument()
    expect(screen.getByText(/1.00 \/ 1.00 pts/)).toBeInTheDocument()
    expect(screen.getByText(/Well done/)).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/sessions/42/evidence', {
      params: { display_locale: 'en' },
    })
  })

  it('keeps pending evidence distinct without inventing an overall result', async () => {
    api.get.mockResolvedValue({
      data: {
        ...EVIDENCE,
        items: [
          {
            ...EVIDENCE.items[0],
            score: null,
            grading_detail: { grader: 'pending', status: 'pending' },
          },
        ],
      },
    })
    renderRoutes('/history/42', <EvidencePage />, '/history/:sessionId')
    expect(await screen.findByText(/Which retrieves all rows/)).toBeInTheDocument()
    expect(screen.getByText('not graded')).toBeInTheDocument()
    expect(screen.queryByText('Percentage')).not.toBeInTheDocument()
    expect(screen.queryByText(/full marks/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^\d+%$/)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Back to history/ })).toHaveAttribute(
      'href',
      '/history',
    )
  })

  it('renders the saved three-band legacy rubric and separate four-band successor', async () => {
    const old = {
      ...EVIDENCE.items[0],
      question_id: 5,
      question_type: 'essay',
      prompt: 'Explain why indexes speed up reads but slow down writes.',
      essay_answer: 'Indexes help lookups.',
      options: [],
      score: '2.00',
      rubrics: [
        {
          level_name: 'Missing',
          display_label: 'Missing',
          min_score: '0',
          max_score: '0',
          criteria: 'No relevant content',
        },
        {
          level_name: 'Partial',
          display_label: 'Partial',
          min_score: '1',
          max_score: '3',
          criteria: 'Mentions lookup benefit OR write cost',
        },
        {
          level_name: 'Complete',
          display_label: 'Complete',
          min_score: '4',
          max_score: '5',
          criteria: 'Covers B-tree lookup cost and write amplification',
        },
      ],
      grading_detail: { rubric_level: 'Partial' },
    }
    const successor = {
      ...old,
      attempt_id: 8,
      seq_no: 2,
      question_id: 442,
      prompt: 'Explain the index workload tradeoff.',
      score: '4.00',
      rubrics: [
        {
          level_name: 'Incomplete',
          display_label: 'Incomplete',
          min_score: '0',
          max_score: '1.24',
          criteria: 'No relevant effect',
        },
        {
          level_name: 'Partial',
          display_label: 'Partial',
          min_score: '1.25',
          max_score: '2.49',
          criteria: 'One workload',
        },
        {
          level_name: 'Mostly Complete',
          display_label: 'Mostly Complete',
          min_score: '2.5',
          max_score: '3.74',
          criteria: 'Both workloads',
        },
        {
          level_name: 'Complete',
          display_label: 'Complete',
          min_score: '3.75',
          max_score: '5',
          criteria: 'Full tradeoff',
        },
      ],
    }
    api.get.mockResolvedValue({ data: { ...EVIDENCE, items: [old, successor] } })
    renderRoutes('/history/42', <EvidencePage />, '/history/:sessionId')
    expect(await screen.findByText(old.prompt)).toBeInTheDocument()
    expect(screen.getByText(successor.prompt)).toBeInTheDocument()
    expect(
      screen.getByText('Mentions lookup benefit OR write cost', { exact: false }),
    ).toBeInTheDocument()
    expect(screen.getByText('Both workloads', { exact: false })).toBeInTheDocument()
    expect(screen.getAllByText('Rubric used for this question')).toHaveLength(2)
  })
})
