import { act, renderHook } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import api from '../api'
import { useAnswerDraft } from '../useAnswerDraft'

vi.mock('../api', () => ({ default: { put: vi.fn() }, apiMessage: (error) => error.message }))

beforeEach(() => {
  vi.resetAllMocks()
  api.put.mockImplementation((_, body) => Promise.resolve({ data: { revision: body.revision } }))
})

it.each(['autosave', 'finish'])(
  'persists a reverted SQL draft during a pending save on %s',
  async (mode) => {
    vi.useFakeTimers()
    try {
      const question = {
        question_id: 9,
        question_type: 'sql',
        draft: { sql_answer: 'SELECT 1' },
        draft_revision: 3,
      }
      const { result } = renderHook(() => useAnswerDraft('42', question))
      let resolveSave
      api.put.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSave = resolve
          }),
      )
      const edit = (sql) => act(() => result.current.setDraft((draft) => ({ ...draft, sql })))
      edit('SELECT 2')
      await act(() => vi.advanceTimersByTimeAsync(450))
      expect(api.put).toHaveBeenCalledTimes(1)
      edit('SELECT 1')
      expect(result.current.saveStatus).toBe('unsaved')
      await act(async () => {
        const finish = mode === 'finish' ? result.current.flushDraft() : null
        resolveSave({ data: { revision: 4 } })
        await finish
        await vi.advanceTimersByTimeAsync(500)
      })
      expect(api.put).toHaveBeenCalledTimes(2)
      expect(api.put).toHaveBeenLastCalledWith('/sessions/42/draft', {
        question_id: 9,
        revision: 5,
        sql_answer: 'SELECT 1',
      })
      expect(result.current.saveStatus).toBe('saved')
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each([
  ['mcq', 'option', 17, 'selected_option_id'],
  ['sql', 'sql', 'SELECT 1', 'sql_answer'],
  ['essay', 'essay', 'Keys identify rows uniquely.', 'essay_answer'],
])(
  'retains and saves the earliest %s input when a question becomes interactive',
  async (type, field, value, answerField) => {
    const { result, rerender } = renderHook(
      ({ question }) => {
        const answer = useAnswerDraft('42', question)
        // An input can become interactive at commit, before passive effects run.
        useLayoutEffect(() => {
          if (question) answer.setDraft((previous) => ({ ...previous, [field]: value }))
        }, [question?.question_id])
        return answer
      },
      { initialProps: { question: null } },
    )

    rerender({ question: { question_id: 9, question_type: type, draft_revision: 0 } })
    expect(result.current.draft[field]).toBe(value)
    await act(async () => {
      await result.current.flushDraft()
    })
    expect(api.put).toHaveBeenCalledWith('/sessions/42/draft', {
      question_id: 9,
      revision: 1,
      [answerField]: value,
    })
    expect(result.current.saveStatus).toBe('saved')
  },
)
