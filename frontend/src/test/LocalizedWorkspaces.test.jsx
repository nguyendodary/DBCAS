import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import api from '../api'
import { i18n, setLocale, dateOnly } from '../i18n'
import { useLocalizedValidation } from '../i18n/validation'
import AssessmentsPage from '../pages/AssessmentsPage'
import HistoryPage from '../pages/HistoryPage'
import AdminQuestionsPage from '../pages/admin/AdminQuestionsPage'
import AdminAccountsPage from '../pages/admin/AdminAccountsPage'
import AdminCurriculumPage from '../pages/admin/AdminCurriculumPage'
vi.mock('../api', async (original) => ({
  ...(await original()),
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage('en')
})
afterEach(async () => {
  await act(() => i18n.changeLanguage('en'))
  localStorage.clear()
})

it.each([true, false])(
  'uses a reviewed bank prompt when available (%s) without rewriting the source or refetching',
  async (reviewed) => {
    const question = {
      question_id: 19,
      question_type: 'mcq',
      prompt: 'Original bank prompt',
      original_locale: 'en',
      status: 'draft',
      source: 'manual',
      difficulty_level: 1,
      points: '1',
      concepts: [],
      localized_prompts: reviewed ? { vi: 'Mệnh đề nào lọc dòng?' } : {},
      translation_locales: reviewed ? ['vi'] : [],
    }
    api.get.mockImplementation((url) =>
      Promise.resolve({ data: url === '/admin/questions' ? [question] : [] }),
    )
    render(<AdminQuestionsPage />)
    await screen.findByText('Original bank prompt')
    expect(screen.queryByText(/^(Original:|Reviewed:)/)).not.toBeInTheDocument()
    expect(screen.queryAllByText('Missing translation')).toHaveLength(reviewed ? 0 : 1)
    await act(() => setLocale('vi'))
    expect(screen.queryByText(/^(Bản gốc:|Đã duyệt:)/)).not.toBeInTheDocument()
    expect(screen.queryAllByText('Thiếu bản dịch')).toHaveLength(reviewed ? 0 : 1)
    const shown = screen.getByText(reviewed ? 'Mệnh đề nào lọc dòng?' : 'Original bank prompt')
    expect(shown).toHaveAttribute('lang', reviewed ? 'vi' : 'en')
    expect(question.prompt).toBe('Original bank prompt')
    expect(api.get).toHaveBeenCalledTimes(2)
  },
)
it('keeps the Vietnamese practice setup and real resume route when locale changes', async () => {
  api.get.mockImplementation((url) =>
    Promise.resolve({
      data:
        url === '/practice/options'
          ? {
              question_count: { min: 1, default: 5, max: 13, presets: [5, 10, 13] },
              concepts: [{ concept_id: 3, concept_name: 'SELECT' }],
            }
          : [{ session_id: 9, status: 'in_progress' }],
    }),
  )
  render(
    <MemoryRouter>
      <AssessmentsPage />
    </MemoryRouter>,
  )
  await screen.findByText('You have an assessment in progress')
  await act(() => setLocale('vi'))
  expect(screen.getByRole('heading', { name: 'Tạo bài đánh giá', level: 1 })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Tiếp tục bài làm' })).toHaveAttribute('href', '/exam/9')
  // /practice/options reloads for the new Accept-Language while /sessions is kept.
  expect(api.get).toHaveBeenCalledTimes(3)
  expect(api.get.mock.calls.filter(([url]) => url === '/sessions')).toHaveLength(1)
})
it('localizes history results without changing concept content or evidence links', async () => {
  api.get.mockResolvedValue({
    data: [
      {
        session_id: 9,
        assessment_title: 'Original title',
        status: 'completed',
        started_at: '2026-10-10T10:00:00Z',
        answered_count: 4,
        served_count: 4,
        overall_result_pct: '62.50',
        concepts: [
          {
            concept_id: 3,
            concept_name: 'Original concept',
            competency_pct: '62.50',
            target_pct: null,
          },
        ],
      },
    ],
  })
  render(
    <MemoryRouter>
      <HistoryPage />
    </MemoryRouter>,
  )
  await screen.findByText('Original title')
  await act(() => setLocale('vi'))
  expect(screen.getByText('Kết quả: 62,5%')).toBeInTheDocument()
  expect(screen.getByText('Original concept: 62,50% · chưa có mức chuẩn')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Xem kết quả' })).toHaveAttribute('href', '/history/9')
  expect(api.get).toHaveBeenCalledTimes(1)
  expect(dateOnly('2026-10-11')).toContain('11')
})
it('preserves question editor text and domain filter values while switching locale', async () => {
  api.get.mockResolvedValue({ data: [] })
  render(<AdminQuestionsPage />)
  await userEvent.click(screen.getByRole('button', { name: 'New question' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Question prompt' }), {
    target: { value: 'Original authored question' },
  })
  await act(() => setLocale('vi'))
  expect(screen.getByRole('textbox', { name: 'Nội dung câu hỏi' })).toHaveValue(
    'Original authored question',
  )
  expect(screen.getByRole('textbox', { name: 'Nội dung lựa chọn 1' })).toHaveValue('')
  expect(screen.getByRole('combobox', { name: 'Ngôn ngữ nội dung câu hỏi' })).toHaveValue('en')
  expect(
    screen.queryByRole('textbox', { name: 'Nội dung câu hỏi đã dịch' }),
  ).not.toBeInTheDocument()
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Lọc theo loại' }), 'essay')
  // Type and status filters run client-side over the already loaded bank.
  expect(screen.getByRole('combobox', { name: 'Lọc theo loại' })).toHaveValue('essay')
  expect(
    within(screen.getByRole('combobox', { name: 'Lọc theo loại' })).getByRole('option', {
      name: 'Tự luận',
    }),
  ).toHaveValue('essay')
})
it('submits the existing Administrator role and localizes an already visible notice', async () => {
  api.get.mockImplementation((url) =>
    Promise.resolve({
      data:
        url === '/admin/role-management/capability'
          ? { account_id: 1, can_manage_roles: true }
          : [],
    }),
  )
  api.post.mockResolvedValue({ data: {} })
  render(<AdminAccountsPage />)
  await userEvent.type(await screen.findByLabelText('Full name'), 'Local test admin')
  await userEvent.type(screen.getByLabelText('Email address'), 'local@test.dev')
  await userEvent.type(screen.getByLabelText('Temporary password'), 'TestOnly123!')
  await userEvent.click(screen.getByRole('button', { name: 'Provision', exact: true }))
  expect(await screen.findByRole('status')).toHaveTextContent('Provisioned local@test.dev')
  await act(() => setLocale('vi'))
  expect(screen.getByRole('status')).toHaveTextContent('Đã tạo tài khoản local@test.dev')
  expect(api.post).toHaveBeenCalledWith('/admin/accounts', {
    name: 'Local test admin',
    email: 'local@test.dev',
    password: 'TestOnly123!',
    role: 'Administrator',
  })
  expect(screen.getByRole('option', { name: 'Quản trị viên' })).toHaveValue('Administrator')
})
it('localizes role-change confirmation and success feedback in Vietnamese', async () => {
  api.get.mockImplementation((url) =>
    Promise.resolve({
      data:
        url === '/admin/role-management/capability'
          ? { account_id: 1, can_manage_roles: true }
          : [
              {
                account_id: 2,
                email: 'learner@test.dev',
                full_name: 'Learner',
                roles: ['Learner'],
                status: 'active',
              },
            ],
    }),
  )
  api.patch.mockResolvedValue({ data: { changed: true } })
  render(<AdminAccountsPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Grant Administrator Access' }))
  await act(() => setLocale('vi'))
  const dialog = screen.getByRole('dialog', { name: 'Cấp quyền Quản trị viên cho người dùng này?' })
  expect(dialog).toHaveTextContent('Người dùng sẽ có thể truy cập các chức năng quản trị.')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cấp quyền Quản trị viên' }))
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Đã cấp quyền Quản trị viên cho learner@test.dev.',
  )
})
it('localizes named curriculum selections without exposing numeric IDs', async () => {
  api.get.mockImplementation((url) =>
    Promise.resolve({
      data:
        url === '/admin/concepts'
          ? [
              {
                concept_id: 1,
                concept_code: 'SELECT',
                concept_name: 'Original name',
                difficulty_level: 1,
              },
              {
                concept_id: 2,
                concept_code: 'WHERE',
                concept_name: 'Filtering',
                difficulty_level: 1,
              },
            ]
          : url === '/concepts/graph'
            ? {
                nodes: [
                  { concept_id: 1, prerequisites: [] },
                  { concept_id: 2, prerequisites: [] },
                ],
              }
            : [],
    }),
  )
  render(<AdminCurriculumPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Prerequisites' }))
  await userEvent.click(screen.getByText('Prerequisites for SELECT', { selector: 'summary' }))
  const group = screen.getByRole('group', { name: 'Prerequisites for SELECT' })
  await userEvent.click(within(group).getByRole('checkbox', { name: 'Filtering (WHERE)' }))
  await act(() => setLocale('vi'))
  expect(within(group).getByRole('checkbox', { name: 'Filtering (WHERE)' })).toBeChecked()
  expect(within(group).getByRole('textbox')).toHaveAttribute(
    'placeholder',
    'Tìm khái niệm theo tên hoặc mã',
  )
  expect(api.put).not.toHaveBeenCalled()
})
function ValidationForm() {
  useLocalizedValidation()
  return (
    <form>
      <input aria-label="Email" type="email" required />
      <button>Submit</button>
    </form>
  )
}
it.each(['questions', 'curriculum'])(
  'updates a visible %s rejection notice without repeating the mutation',
  async (workspace) => {
    api.get.mockImplementation((url) =>
      Promise.resolve({
        data:
          url === '/admin/questions'
            ? [
                {
                  question_id: 5,
                  question_type: 'mcq',
                  prompt: 'Original authored question',
                  status: 'draft',
                  source: 'bank',
                  difficulty_level: 1,
                  ai_review: {
                    status: 'pending',
                    difficulty_level: 2,
                    evaluation_criteria: 'Original criteria',
                  },
                },
              ]
            : url === '/admin/clos'
              ? [
                  {
                    clo_id: 1,
                    clo_code: 'CLO1',
                    title: 'Original outcome',
                    concepts: [
                      {
                        concept_id: 3,
                        concept_code: 'KEYS',
                        concept_name: 'Original concept',
                        status: 'pending',
                        mapping_source: 'ai',
                      },
                    ],
                  },
                ]
              : url === '/concepts/graph'
                ? { nodes: [] }
                : [],
      }),
    )
    api.post.mockResolvedValue({ data: {} })
    api.delete.mockResolvedValue({ data: {} })
    render(workspace === 'questions' ? <AdminQuestionsPage /> : <AdminCurriculumPage />)
    if (workspace === 'questions') {
      await userEvent.click(await screen.findByRole('button', { name: 'Details' }))
    } else {
      await userEvent.click(await screen.findByRole('button', { name: /Learning outcomes/ }))
    }
    await userEvent.click(
      await screen.findByRole('button', {
        name: workspace === 'questions' ? 'Reject suggestion' : 'Reject',
        exact: true,
      }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent('Suggestion rejected.')
    const calls = api.get.mock.calls.length
    await act(() => setLocale('vi'))
    expect(screen.getByRole('status')).toHaveTextContent('Đã từ chối đề xuất.')
    expect(api.get).toHaveBeenCalledTimes(calls)
    if (workspace === 'questions') {
      expect(api.post).toHaveBeenCalledExactlyOnceWith('/admin/questions/5/ai-review', {
        decision: 'rejected',
      })
      expect(api.delete).not.toHaveBeenCalled()
    } else {
      expect(api.delete).toHaveBeenCalledExactlyOnceWith('/admin/clos/1/concepts/3')
      expect(api.post).not.toHaveBeenCalled()
    }
  },
)
it('localizes native validation while preserving constraints and clearing corrected errors', async () => {
  render(<ValidationForm />)
  const input = screen.getByLabelText('Email')
  fireEvent.invalid(input)
  expect(input.validationMessage).toBe('Please fill out this field.')
  await act(() => setLocale('vi'))
  expect(input.validationMessage).toBe('Vui lòng nhập thông tin này.')
  fireEvent.input(input, { target: { value: 'bad-email' } })
  fireEvent.invalid(input)
  expect(input.validationMessage).toBe('Nhập địa chỉ email hợp lệ.')
  fireEvent.input(input, { target: { value: 'valid@test.dev' } })
  expect(input.checkValidity()).toBe(true)
})
it('refreshes assessment concept and CLO labels immediately on VI <-> EN without losing selection or settings', async () => {
  const optionsByLocale = {
    vi: {
      question_count: { min: 1, default: 5, max: 13, presets: [5, 10, 13] },
      concepts: [
        {
          concept_id: 1,
          concept_name: 'Chuẩn hóa cơ sở dữ liệu',
          subject_area: 'Thiết kế cơ sở dữ liệu',
          clos: [{ clo_id: 10, clo_code: 'BENCH-DESIGN', title: 'Thiết kế lược đồ CSDL' }],
        },
        {
          concept_id: 2,
          concept_name: 'Nhật ký WAL (Write-Ahead Log)',
          subject_area: 'Quản trị PostgreSQL',
          clos: [{ clo_id: 11, clo_code: 'PGX-ADMIN', title: 'Cấu hình và bảo trì PostgreSQL' }],
        },
      ],
    },
    en: {
      question_count: { min: 1, default: 5, max: 13, presets: [5, 10, 13] },
      concepts: [
        {
          concept_id: 1,
          concept_name: 'Normalization',
          subject_area: 'Database Design',
          clos: [{ clo_id: 10, clo_code: 'BENCH-DESIGN', title: 'Design database schemas' }],
        },
        {
          concept_id: 2,
          concept_name: 'Write-ahead log',
          subject_area: 'PostgreSQL Administration',
          clos: [{ clo_id: 11, clo_code: 'PGX-ADMIN', title: 'Configure and maintain PostgreSQL' }],
        },
      ],
    },
  }
  await act(() => setLocale('vi'))
  api.get.mockImplementation((url) =>
    Promise.resolve({ data: url === '/practice/options' ? optionsByLocale[i18n.language] : [] }),
  )
  render(
    <MemoryRouter>
      <AssessmentsPage />
    </MemoryRouter>,
  )
  const normVi = await screen.findByRole('button', { name: 'Chuẩn hóa cơ sở dữ liệu' })
  await userEvent.click(normVi)
  await userEvent.click(screen.getByRole('button', { name: 'Khó' }))
  const mcqInput = screen.getByRole('spinbutton', { name: 'Trắc nghiệm' })
  fireEvent.change(mcqInput, { target: { value: '5' } })
  expect(normVi).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText(/Thiết kế lược đồ CSDL/)).toBeInTheDocument()

  // Switch VI -> EN without reload: labels update and selections/config remain intact.
  await act(() => setLocale('en'))
  const normEn = await screen.findByRole('button', { name: 'Normalization' })
  expect(normEn).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Write-ahead log' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  expect(screen.getByText(/Design database schemas/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Hard' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('spinbutton', { name: 'MCQ' })).toHaveValue(5)

  // Switch EN -> VI without reload: Vietnamese labels return and state stays preserved.
  await act(() => setLocale('vi'))
  const normViAgain = await screen.findByRole('button', { name: 'Chuẩn hóa cơ sở dữ liệu' })
  expect(normViAgain).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText(/Thiết kế lược đồ CSDL/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Khó' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('spinbutton', { name: 'Trắc nghiệm' })).toHaveValue(5)
})
