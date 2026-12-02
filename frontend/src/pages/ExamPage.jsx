import LanguageSelector from '../components/LanguageSelector'
import ThemeSelector from '../components/ThemeSelector'
import { t, useLocale, message, resolveMessage, number, resources } from '../i18n'
import OptionText, { optionPlainText } from '../components/OptionText'
import { sessionTitle } from '../sessionTitle'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import api, { apiMessage } from '../api'
import { ActionSpinner, EmptyState, ErrorState, Loading } from '../components/States'
import GradingStatusPanel from '../components/GradingStatusPanel'
import { Badge, ConfirmDialog, Icon, btnGhost, focusDialogTrigger } from '../components/ui'
import { HelpButton } from '../components/HelpGuide'
import { BrandWordmark } from '../components/BrandLogo'
import { useAnswerDraft } from '../useAnswerDraft'
import SqlEditor from '../components/SqlEditor'
import SqlSchema from '../components/SqlSchema'
import FixedPaperRunner from './FixedPaperRunner'

function fmtClock(sec) {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

// The engine owns delivery order. Already delivered answers can be revisited
// read-only while the current draft and the authoritative clock stay mounted.
const SECTION_TYPES = [
  { type: 'mcq', icon: 'list', label: 'exam.mcqSection' },
  { type: 'sql', icon: 'code', label: 'exam.sqlSection' },
  { type: 'essay', icon: 'edit', label: 'exam.essaySection' },
]

// Bank prompts start with authoring metadata and embed the dataset inline.
// Neither belongs in the learner's question card.
function cleanPrompt(prompt) {
  return (prompt || '')
    .trim()
    .replace(
      /^(?:Nội dung câu hỏi|Question content):[^.]+\.\s*(?:Hiển thị bản dịch[^.]*\.|Shows the approved translation[^.]*\.)\s*/i,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim()
}

function stripDataset(prompt, schema) {
  let text = cleanPrompt(prompt)
  if (schema) {
    const index = text.indexOf(schema)
    if (index >= 0) text = `${text.slice(0, index)} ${text.slice(index + schema.length)}`
  }
  text = text
    .replace(/(?:Dữ liệu PostgreSQL cố định|Fixed PostgreSQL data)[^:]{0,160}:\s*/i, ' ')
    .replace(/\bCREATE\s+TABLE\b[\s\S]*?;\s*/gi, ' ')
    .replace(/\bINSERT\s+INTO\b[\s\S]*?;\s*/gi, ' ')
  return text.replace(/\s+/g, ' ').trim()
}

function splitParagraphs(text, maxLength = 280) {
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ỹ0-9"“(])/u).filter(Boolean)
  const paragraphs = []
  let current = ''
  for (const sentence of sentences) {
    const next = current ? `${current} ${sentence}` : sentence
    if (current && (next.length > maxLength || current.split(/(?<=[.!?])/).length >= 2)) {
      paragraphs.push(current)
      current = sentence
    } else current = next
  }
  if (current) paragraphs.push(current)
  return paragraphs.length ? paragraphs : [text]
}

export default function ExamPage() {
  const { sessionId } = useParams()
  return <ExamEntry key={sessionId} sessionId={sessionId} />
}

// The session state already exposes runner_mode. Read it once, then mount a
// dedicated runner so legacy/adaptive effects never fire for a fixed paper.
function ExamEntry({ sessionId }) {
  const navigate = useNavigate()
  const [initial, setInitial] = useState(undefined)
  const [loadError, setLoadError] = useState(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let active = true
    setInitial(undefined)
    api
      .get(`/sessions/${sessionId}`)
      .then(({ data }) => {
        if (!active) return
        setInitial(data)
        if (data.status !== 'in_progress')
          navigate(`${data.assessment_id === null ? '/evaluations' : '/history'}/${sessionId}`, {
            replace: true,
          })
      })
      .catch((cause) => {
        if (active) setLoadError(apiMessage(cause, message('exam.loadError')))
      })
    return () => {
      active = false
    }
  }, [sessionId, retry, navigate])

  if (initial === undefined)
    return (
      <div className="exam-shell">
        {loadError ? (
          <div className="p-8">
            <ErrorState
              message={loadError}
              onRetry={() => {
                setLoadError(null)
                setRetry((value) => value + 1)
              }}
            />
          </div>
        ) : (
          <Loading label={t('exam.loading')} />
        )}
      </div>
    )
  return initial.runner_mode === 'fixed' ? (
    <FixedPaperRunner sessionId={sessionId} initialState={initial} />
  ) : (
    <ExamWorkspace sessionId={sessionId} initialState={initial} />
  )
}

function ExamWorkspace({ sessionId, initialState }) {
  const { locale } = useLocale()
  const navigate = useNavigate()
  const [state, setState] = useState(null)
  const [servedQuestions, setServedQuestions] = useState([])
  const [error, setError] = useState(null)
  const [secondsLeft, setSecondsLeft] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [runResult, setRunResult] = useState(null)
  const [running, setRunning] = useState(false)
  const [confirmFinish, setConfirmFinish] = useState(false)
  const finishedRef = useRef(false)
  const submitRef = useRef(false)
  const autoFinishRef = useRef(false)
  const clock = useRef(null)
  const [warning, setWarning] = useState(null)
  const [displayError, setDisplayError] = useState(false)
  const [displayRetry, setDisplayRetry] = useState(0)
  const [reviewSeq, setReviewSeq] = useState(null)
  const [reviewQuestion, setReviewQuestion] = useState(null)
  const [reviewError, setReviewError] = useState(null)
  const [reviewRetry, setReviewRetry] = useState(0)
  const browseSequence = useRef(0)
  const questionListRequest = useRef(0)
  const q = state?.current_question
  const isPracticeSession = state?.assembly_mode === 'PRACTICE' || state?.assessment_id === null
  const { draft, setDraft, flushDraft, saveStatus, saveError, saveConflict, reloadSavedDraft } =
    useAnswerDraft(sessionId, q)
  const sqlParagraphs = useMemo(
    () => (q?.question_type === 'sql' ? splitParagraphs(stripDataset(q.prompt, q.schema_sql)) : []),
    [q?.question_type, q?.prompt, q?.schema_sql],
  )

  const acceptState = useCallback((next) => {
    const remainingMs =
      next.server_now && next.expires_at
        ? Math.max(0, Date.parse(next.expires_at) - Date.parse(next.server_now))
        : next.remaining_seconds * 1000
    clock.current = { at: performance.now(), remainingMs }
    setState(next)
    setSecondsLeft(Math.max(0, Math.ceil(remainingMs / 1000)))
  }, [])

  const loadQuestionList = useCallback(
    async (displayLocale) => {
      const request = ++questionListRequest.current
      const { data } = await api.get(`/sessions/${sessionId}/questions`, {
        params: displayLocale ? { display_locale: displayLocale } : {},
      })
      if (request === questionListRequest.current)
        setServedQuestions(Array.isArray(data) ? data : [])
      return data
    },
    [sessionId],
  )

  const finish = useCallback(async () => {
    if (finishedRef.current) return
    finishedRef.current = true
    setFinishing(true)
    setError(null)
    try {
      if (clock.current && clock.current.remainingMs - (performance.now() - clock.current.at) > 0)
        await flushDraft()
      const finished = await api.post(`/sessions/${sessionId}/finish`)
      navigate(
        `${finished.data.assessment_id === null ? '/evaluations' : '/history'}/${sessionId}`,
        { replace: true },
      )
    } catch (e) {
      // A connection can fail after the server commits the finish request.
      // Recover from the authoritative session state before offering a retry.
      try {
        const recovered = await api.get(`/sessions/${sessionId}`)
        acceptState(recovered.data)
        if (recovered.data.status !== 'in_progress') {
          navigate(
            `${recovered.data.assessment_id === null ? '/evaluations' : '/history'}/${sessionId}`,
            { replace: true },
          )
          return
        }
      } catch {
        /* keep the original failure visible; refresh can recover later */
      }
      finishedRef.current = false
      setConfirmFinish(false)
      setError(apiMessage(e, message('exam.finishError')))
    } finally {
      setFinishing(false)
    }
  }, [sessionId, navigate, flushDraft])

  const load = useCallback(() => {
    setError(null)
    api
      .get(`/sessions/${sessionId}`)
      .then((r) => {
        acceptState(r.data)
        if (r.data.status !== 'in_progress')
          navigate(`${r.data.assessment_id === null ? '/evaluations' : '/history'}/${sessionId}`, {
            replace: true,
          })
      })
      .catch((e) => setError(apiMessage(e, message('exam.loadError'))))
  }, [sessionId, navigate, acceptState])

  // The dispatcher already fetched the state; keep `load` for refresh/retry.
  useEffect(() => {
    if (initialState) acceptState(initialState)
    else load()
  }, [initialState, acceptState, load])

  // The answered/current markers follow served attempts, not a count, so a
  // fixed practice can show questions opened out of order correctly.
  useEffect(() => {
    if (state?.status !== 'in_progress' || !isPracticeSession) return
    loadQuestionList(locale).catch(() => {})
  }, [state?.status, isPracticeSession, locale, loadQuestionList])

  useEffect(() => {
    if (reviewSeq === null) return
    let active = true
    setReviewQuestion(null)
    setReviewError(null)
    api
      .get(`/sessions/${sessionId}/questions`, { params: { display_locale: locale } })
      .then(({ data }) => {
        if (active) {
          const question = data.find((item) => item.seq_no === reviewSeq)
          if (!question) throw new Error(message('exam.loadError'))
          setReviewQuestion(question)
        }
      })
      .catch((error) => {
        if (active) setReviewError(apiMessage(error, message('exam.loadError')))
      })
    return () => {
      active = false
    }
  }, [sessionId, reviewSeq, locale, reviewRetry])

  async function browseQuestion(seq) {
    const sequence = ++browseSequence.current
    if (q?.seq_no === seq) {
      setReviewSeq(null)
      return
    }
    try {
      await flushDraft()
    } catch {
      /* keep the editable answer visible until its draft is safe */
      return
    }
    if (sequence !== browseSequence.current) return

    const selected = servedQuestions.find((item) => item.seq_no === seq)
    if (selected?.submitted_at) {
      setReviewSeq(seq)
      return
    }
    if (!isPracticeSession) {
      setReviewSeq(seq)
      return
    }

    // Fixed practice freezes the plan, so any unsubmitted slot can be opened
    // without changing the question order or the grading rules.
    const params = { display_locale: locale }
    try {
      const { data } = await api.post(`/sessions/${sessionId}/serve-next`, null, {
        params: { ...params, seq_no: seq },
      })
      const question = data.question
      if (sequence !== browseSequence.current) return
      if (question.submitted_at) {
        await loadQuestionList(locale)
        if (sequence === browseSequence.current) setReviewSeq(seq)
        return
      }
      const currentQuestion = { ...question, _displayLocale: locale }
      setError(null)
      setFeedback(null)
      setRunResult(null)
      setReviewSeq(null)
      setState((current) => ({ ...current, current_question: currentQuestion }))
      loadQuestionList(locale).catch(() => {})
      const { data: session } = await api.get(`/sessions/${sessionId}`, { params })
      if (sequence === browseSequence.current)
        acceptState({ ...session, current_question: currentQuestion })
    } catch (error) {
      if (sequence === browseSequence.current)
        setError(apiMessage(error, message('exam.loadError')))
    }
  }

  // Display only reviewed content captured when this question was served.
  // Do not reset the answer draft, clock, session locale or grading evidence.
  useEffect(() => {
    setDisplayError(false)
    if (!q?.question_id || locale === (q._displayLocale || state.locale || 'en')) return
    let active = true
    const questionId = q.question_id
    api
      .get(`/sessions/${sessionId}`, { params: { display_locale: locale } })
      .then(({ data }) => {
        if (!active || data.current_question?.question_id !== questionId) return
        setState((previous) =>
          previous?.current_question?.question_id === questionId
            ? {
                ...previous,
                current_question: { ...data.current_question, _displayLocale: locale },
              }
            : previous,
        )
      })
      .catch(() => {
        if (active) setDisplayError(true)
      })
    return () => {
      active = false
    }
  }, [sessionId, q, locale, displayRetry])

  useEffect(() => {
    const tick = () => {
      if (!clock.current || state?.status !== 'in_progress') return
      const remaining = Math.max(
        0,
        clock.current.remainingMs - (performance.now() - clock.current.at),
      )
      const seconds = Math.ceil(remaining / 1000)
      setSecondsLeft(seconds)
      const threshold =
        seconds > 0 && seconds <= 300 ? 5 : seconds > 0 && seconds <= 600 ? 10 : null
      if (threshold && !sessionStorage.getItem(`dbcas-time-warning:${sessionId}:${threshold}`)) {
        sessionStorage.setItem(`dbcas-time-warning:${sessionId}:${threshold}`, 'shown')
        setWarning(threshold)
      }
      if (remaining <= 0 && !autoFinishRef.current) {
        autoFinishRef.current = true
        finish()
      }
    }
    tick()
    const timer = setInterval(tick, 500)
    const onVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [state?.status, sessionId, finish, load])

  async function submit() {
    if (!q || submitRef.current || finishedRef.current) return
    submitRef.current = true
    setSubmitting(true)
    setError(null)
    const payload = { question_id: q.question_id }
    if (q.question_type === 'mcq') payload.selected_option_id = draft.option
    if (q.question_type === 'sql') payload.sql_answer = draft.sql
    if (q.question_type === 'essay') payload.essay_answer = draft.essay
    try {
      await flushDraft()
      const result = await api.post(`/sessions/${sessionId}/submit`, payload)
      setFeedback(result.data.answer)
      acceptState(result.data.state)
      if (isPracticeSession) {
        setServedQuestions((items) => {
          const submitted = {
            ...q,
            submitted_at: result.data.answer.submitted_at,
            selected_option_id: payload.selected_option_id ?? null,
            sql_answer: payload.sql_answer ?? null,
            essay_answer: payload.essay_answer ?? null,
          }
          return [...items.filter((item) => item.seq_no !== q.seq_no), submitted].sort(
            (a, b) => a.seq_no - b.seq_no,
          )
        })
        loadQuestionList().catch(() => {})
      }
      if (result.data.state.status !== 'in_progress')
        navigate(
          `${result.data.state.assessment_id === null ? '/evaluations' : '/history'}/${sessionId}`,
          { replace: true },
        )
      setRunResult(null)
    } catch (e) {
      setError(apiMessage(e, message('exam.submitError')))
      try {
        const recovered = await api.get(`/sessions/${sessionId}`)
        acceptState(recovered.data)
        if (isPracticeSession) loadQuestionList().catch(() => {})
        if (recovered.data.answered_count > state.answered_count) {
          setError(null)
          setFeedback({ grading_status: 'recovered' })
        }
      } catch {
        /* the visible retry retains the durable server draft */
      }
    } finally {
      submitRef.current = false
      setSubmitting(false)
    }
  }

  async function runSql() {
    if (!q || q.question_type !== 'sql' || !draft.sql.trim()) return
    setRunning(true)
    setRunResult(null)
    try {
      const result = await api.post(`/sessions/${sessionId}/sql-run`, {
        question_id: q.question_id,
        sql: draft.sql,
      })
      setRunResult(result.data)
    } catch (e) {
      setRunResult({ success: false, error_message: apiMessage(e) })
    } finally {
      setRunning(false)
    }
  }

  function resetDraft() {
    setDraft({ option: null, sql: '', essay: '' })
  }

  if (error && !state)
    return (
      <div className="exam-shell">
        <div className="p-8">
          <ErrorState message={error} onRetry={load} />
        </div>
      </div>
    )
  if (!state)
    return (
      <div className="exam-shell">
        <Loading label={t('exam.loading')} />
      </div>
    )
  if (finishing)
    return (
      <div className="exam-shell">
        <GradingStatusPanel status="submitting" />
      </div>
    )

  const lowTime = secondsLeft !== null && secondsLeft <= 600
  const ended = secondsLeft !== null && secondsLeft <= 0
  const totalSec =
    state.started_at && state.expires_at
      ? Math.max(
          0,
          Math.round((Date.parse(state.expires_at) - Date.parse(state.started_at)) / 1000),
        )
      : (secondsLeft ?? 0)
  const wordCount = draft.essay.trim() ? draft.essay.trim().split(/\s+/).length : 0
  const cells = Array.from({ length: state.max_questions || 0 }, (_, i) => i)

  return (
    <div className="exam-shell">
      <header className="exam-header">
        <div className="header-inner">
          <div className="exam-identity">
            <button type="button" className="back-button" onClick={() => navigate('/assessments')}>
              <Icon name="arrowLeft" className="icon" />
              <span>{t('exam.back')}</span>
            </button>
            <span className="header-divider" aria-hidden="true" />
            <div className="exam-heading">
              <h1>{sessionTitle(state)}</h1>
              {(state.selection_notice ||
                (state.question_source === 'ai' && state.generation_fallback)) && (
                <p role="status">{state.selection_notice || t('ui.exam.fallbackNotice')}</p>
              )}
              <p>
                {t('exam.progress', {
                  current: number(state.served_count),
                  max: number(state.max_questions),
                  answered: number(state.answered_count),
                })}
              </p>
              {state.adaptive_progress && (
                <p role="status">
                  {t('supervisor.adaptiveRound', {
                    round: number(state.adaptive_progress.round),
                    answered: number(state.adaptive_progress.batch_answered),
                    count: number(state.adaptive_progress.batch_size),
                  })}{' '}
                  · {t(`supervisor.difficulty${state.adaptive_progress.band}`)}
                </p>
              )}
            </div>
          </div>
          <div className="exam-controls">
            <HelpButton />
            <LanguageSelector />
            <ThemeSelector />
            <div
              className={`timer-box${ended ? ' ended' : lowTime ? ' time-warning' : ''}`}
              aria-label={t('exam.timeRemaining')}
            >
              <Icon name="clock" className="icon timer-icon" />
              <div>
                <span className="timer-label">
                  {ended ? t('exam.ended') : t('exam.timeRemaining')}
                </span>
                <div className="timer-value">
                  <strong>
                    {secondsLeft === null ? '--:--' : fmtClock(Math.max(0, secondsLeft))}
                  </strong>
                  {totalSec > 0 && <span>/ {fmtClock(totalSec)}</span>}
                </div>
              </div>
            </div>
            <button
              type="button"
              className={`${state.current_question ? btnGhost : 'submit-button'} finish-button`}
              disabled={finishing || submitting || ended}
              onClick={(event) => {
                focusDialogTrigger(event)
                setConfirmFinish(true)
              }}
            >
              {finishing ? <ActionSpinner /> : <Icon name="upload" className="icon" />}
              <span>{ended ? t('exam.ended') : t('exam.finish')}</span>
            </button>
          </div>
        </div>
      </header>

      <div className="exam-layout">
        <aside className="ex-sidebar">
          <section className="question-navigation" aria-label={t('exam.questionList')}>
            <div className="section-heading">
              <h2 className="section-title">
                <Icon
                  name={
                    q?.question_type === 'sql'
                      ? 'code'
                      : q?.question_type === 'essay'
                        ? 'edit'
                        : 'list'
                  }
                  className="icon"
                />
                {t(
                  SECTION_TYPES.find((s) => s.type === q?.question_type)?.label ??
                    'exam.mcqSection',
                )}
              </h2>
              {q?.source === 'ai_generated' && <Badge tone="teal">{t('ui.exam.aiBadge')}</Badge>}
              <span className="doing-badge">{ended ? t('exam.ended') : t('exam.doingBadge')}</span>
            </div>
            <div className="navigation-heading">
              <span>{t('exam.questionList')}</span>
              <strong>
                {t('exam.answeredOf', {
                  answered: number(state.answered_count),
                  max: number(state.max_questions),
                })}
              </strong>
            </div>
            <div className="ex-question-grid" role="list" aria-label={t('exam.questionList')}>
              {cells.map((i) => {
                const servedQuestion = servedQuestions.find((item) => item.seq_no === i + 1)
                const isActive = reviewSeq !== null ? i === reviewSeq - 1 : q?.seq_no === i + 1
                const isAnswered = isPracticeSession
                  ? Boolean(servedQuestion?.submitted_at)
                  : i < state.answered_count
                return (
                  <div key={i} role="listitem">
                    <button
                      type="button"
                      className={`question-cell w-full${isAnswered ? ' answered' : ''}${isActive ? ' active' : ''}`}
                      disabled={
                        (!isPracticeSession && i >= state.served_count) || submitting || finishing
                      }
                      onClick={() => browseQuestion(i + 1)}
                      aria-label={t('exam.navigateQuestion', { number: i + 1 })}
                      aria-current={isActive ? 'step' : undefined}
                    >
                      <span>{String(i + 1).padStart(2, '0')}</span>
                      <small>{isActive ? t('exam.doingBadge') : isAnswered ? '✓' : '–'}</small>
                    </button>
                  </div>
                )
              })}
            </div>
            <p className="navigation-note">{t('exam.gridNote')}</p>
          </section>

          {SECTION_TYPES.map(({ type, icon, label }) => (
            <div
              key={type}
              className={`section-link${q?.question_type === type ? ' live' : ''}`}
              aria-current={q?.question_type === type ? 'true' : undefined}
            >
              <span className="section-name">
                <Icon name={icon} className="icon" />
                {t(label)}
              </span>
              {q?.question_type === type && (
                <span className="saved-count">{t('exam.doingBadge')}</span>
              )}
              <strong className="section-points">{t(`exam.type_${type}`)}</strong>
            </div>
          ))}

          <p className="sidebar-note">{t('exam.sectionNote')}</p>
        </aside>

        <section
          className="question-panel"
          aria-label={!q && reviewSeq === null ? t('exam.questionList') : undefined}
          aria-labelledby={
            reviewSeq !== null ? 'review-question-number' : q ? 'question-number' : undefined
          }
        >
          {reviewSeq !== null && (
            <div>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h2 id="review-question-number" className="text-lg font-semibold text-ink">
                  {t('exam.questionOf', {
                    number: number(reviewSeq),
                    max: number(state.max_questions),
                  })}
                </h2>
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => {
                    browseSequence.current += 1
                    setReviewSeq(null)
                  }}
                >
                  {t('exam.returnCurrent')}
                </button>
              </div>
              <p className="mb-4 text-sm text-sub">{t('exam.savedAnswerReview')}</p>
              {reviewError ? (
                <ErrorState
                  message={reviewError}
                  onRetry={() => setReviewRetry((value) => value + 1)}
                />
              ) : !reviewQuestion ? (
                <Loading />
              ) : (
                <>
                  <div className="question-content">
                    <p lang={reviewQuestion.content_locale}>{reviewQuestion.prompt}</p>
                  </div>
                  {reviewQuestion.question_type === 'mcq' ? (
                    <ul className="space-y-3" aria-label={t('exam.savedResponse')}>
                      {reviewQuestion.options.map((option) => (
                        <li
                          key={option.option_id}
                          className="rounded-lg border border-edge p-3 text-sm text-ink"
                        >
                          <span>
                            {option.option_label}. <OptionText text={option.option_text} />
                          </span>
                          {option.option_id === reviewQuestion.selected_option_id && (
                            <strong className="ml-2 text-sm">{t('exam.yourSelection')}</strong>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <pre
                      tabIndex={0}
                      role="region"
                      aria-label={t('exam.savedResponse')}
                      className="whitespace-pre-wrap break-words rounded-lg border border-edge p-4 text-sm text-ink"
                    >
                      {reviewQuestion.sql_answer ||
                        reviewQuestion.essay_answer ||
                        t('exam.noSavedResponse')}
                    </pre>
                  )}
                </>
              )}
            </div>
          )}
          <div hidden={reviewSeq !== null}>
            {warning && secondsLeft > 0 && (
              <p
                role="alert"
                className={`ex-banner mb-4${warning === 10 ? ' info' : ''}`}
                style={{ width: '100%', margin: '0 0 16px' }}
              >
                <Icon name="alert" className="icon" />
                {warning === 5 ? t('exam.warning5') : t('exam.warning10')}
              </p>
            )}
            {feedback && (
              <div
                role="status"
                className="ex-banner info"
                style={{ width: '100%', margin: '0 0 16px' }}
              >
                <Icon name={feedback.is_correct ? 'check' : 'info'} className="icon" />
                <span>
                  {feedback.grading_status === 'pending'
                    ? t('exam.pendingGrade')
                    : feedback.grading_status === 'recovered'
                      ? t('exam.recovered')
                      : feedback.score == null && feedback.is_correct == null
                        ? t('supervisor.answerSaved')
                        : t('exam.feedback', {
                            outcome: feedback.is_correct ? t('exam.correct') : t('exam.incorrect'),
                            score: number(feedback.score, { minimumFractionDigits: 2 }),
                            points: number(feedback.points_possible, { minimumFractionDigits: 2 }),
                          })}
                </span>
              </div>
            )}
            {error && <ErrorState message={error} onRetry={load} />}
            {saveError && (
              <ErrorState message={saveError} onRetry={() => flushDraft().catch(() => {})} />
            )}
            {saveConflict && (
              <button
                type="button"
                className={btnGhost}
                onClick={() => reloadSavedDraft().catch(() => {})}
              >
                {t('exam.newerDraft')}
              </button>
            )}

            {!q ? (
              <div className="all-served">
                <EmptyState title={t('exam.allServed')}>{t('exam.allServedBody')}</EmptyState>
                <button
                  type="button"
                  className="submit-button"
                  onClick={(event) => {
                    focusDialogTrigger(event)
                    setConfirmFinish(true)
                  }}
                  disabled={finishing}
                >
                  {finishing && <ActionSpinner />}
                  {t('exam.finish')}
                </button>
              </div>
            ) : (
              <>
                <div className="question-top">
                  <h2 id="question-number">
                    {t('exam.questionOf', {
                      number: number(q?.seq_no ?? state.served_count),
                      max: number(state.max_questions),
                    })}
                  </h2>
                  <span className="question-score">
                    {t('exam.points', { value: number(q.points) })}
                  </span>
                  <span className="question-score">
                    {t('exam.difficulty', { value: number(q.difficulty_level) })}
                  </span>
                  <span className="question-score">{t(`exam.type_${q.question_type}`)}</span>
                </div>

                <div className={`question-content${q.question_type === 'sql' ? ' sql-brief' : ''}`}>
                  {displayError && (
                    <p role="status" className="text-xs text-amber-300">
                      {t('authoring.languageLoadError')}{' '}
                      <button
                        type="button"
                        className="underline"
                        onClick={() => setDisplayRetry((value) => value + 1)}
                      >
                        {t('common.retry')}
                      </button>
                    </p>
                  )}
                  {q.question_type === 'sql' ? (
                    <div className="sql-prompt">
                      {sqlParagraphs.map((paragraph, index) => (
                        <p key={index} lang={q.content_locale || 'en'}>
                          {paragraph}
                        </p>
                      ))}
                    </div>
                  ) : (
                    <p lang={q.content_locale || 'en'}>{cleanPrompt(q.prompt)}</p>
                  )}
                  {q.concepts?.length > 0 && (
                    <div className="concept-row" aria-label={t('common.concepts')}>
                      {q.concepts.map((concept) => (
                        <span key={concept} className="concept-chip" title={concept}>
                          {concept}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                {q.question_type === 'sql' && <SqlSchema schema={q.schema_sql} />}

                {q.question_type === 'mcq' && (
                  <fieldset
                    lang={q.content_locale || 'en'}
                    className="answers-fieldset"
                    disabled={submitting || finishing}
                  >
                    <legend>{t('exam.chooseLegend')}</legend>
                    <div className="answer-list">
                      {q.options.map((option) => (
                        <label key={option.option_id} className="answer-option">
                          <input
                            type="radio"
                            name={`answer-${q.question_id}`}
                            value={option.option_id}
                            checked={draft.option === option.option_id}
                            aria-label={`${option.option_label}: ${optionPlainText(option.option_text)}`}
                            onChange={() => setDraft((d) => ({ ...d, option: option.option_id }))}
                          />
                          <span className="answer-body">
                            <span className="answer-heading">
                              <span className="answer-letter">{option.option_label}</span>
                              <span lang={q.content_locale || 'en'} className="answer-text">
                                <OptionText text={option.option_text} />
                              </span>
                              <span className="selected-tag">{t('exam.selectedTag')}</span>
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}

                {q.question_type === 'sql' && (
                  <>
                    <div className="ex-editor sql-editor-pane">
                      <div className="ex-editor-bar">
                        <span>
                          <Icon name="code" className="icon" /> query.sql — PostgreSQL
                        </span>
                        <div className="sql-editor-actions">
                          <button
                            type="button"
                            className="action-button next-button"
                            onClick={runSql}
                            disabled={running || submitting || !draft.sql.trim()}
                          >
                            {running ? <ActionSpinner /> : <Icon name="play" className="icon" />}
                            {running ? t('sql.running') : t('sql.run')}
                          </button>
                          <button
                            type="button"
                            className="action-button"
                            onClick={submit}
                            disabled={submitting || finishing}
                          >
                            {submitting && <ActionSpinner />}
                            {submitting ? t('exam.submitting') : t('exam.submit')}
                          </button>
                        </div>
                      </div>
                      <SqlEditor
                        value={draft.sql}
                        onChange={(sql) => setDraft((d) => ({ ...d, sql }))}
                        disabled={submitting || finishing}
                      />
                    </div>
                    <div className="ex-results sql-result-pane" aria-live="polite">
                      <div className="ex-results-head">
                        <span>{t('sql.results')}</span>
                        {runResult?.success && (
                          <span>
                            {t('sql.rowSummary', {
                              count: runResult.row_count,
                              time: number(runResult.execution_time_ms),
                            })}
                          </span>
                        )}
                      </div>
                      <div className="ex-results-body">
                        {running ? (
                          <p role="status" className="flex items-center gap-2">
                            <ActionSpinner />
                            {t('sql.runningQuery')}
                          </p>
                        ) : runResult?.success ? (
                          <div
                            tabIndex={0}
                            role="region"
                            aria-label={t('sql.resultTable')}
                            className="sql-result-scroll"
                          >
                            {runResult.columns.length > 0 ? (
                              <table className="data-table">
                                <thead>
                                  <tr>
                                    {runResult.columns.map((column) => (
                                      <th key={column} title={column}>
                                        {column}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {runResult.rows.length ? (
                                    runResult.rows.map((row, i) => (
                                      <tr key={i}>
                                        {row.map((value, j) => (
                                          <td key={j} title={String(value ?? 'NULL')}>
                                            {String(value ?? 'NULL')}
                                          </td>
                                        ))}
                                      </tr>
                                    ))
                                  ) : (
                                    <tr>
                                      <td
                                        className="sql-result-empty"
                                        colSpan={runResult.columns.length}
                                      >
                                        {t('sql.noRows')}
                                      </td>
                                    </tr>
                                  )}
                                </tbody>
                              </table>
                            ) : (
                              <p>{t('sql.noColumns')}</p>
                            )}
                          </div>
                        ) : runResult ? (
                          <div role="alert" className="sql-error">
                            <p>
                              <Icon name="alert" className="icon" />
                              {runResult.error_message?.translationKey
                                ? resolveMessage(runResult.error_message)
                                : t(
                                    Object.hasOwn(
                                      resources.en.translation.sql.errors,
                                      runResult.error_type || '',
                                    )
                                      ? `sql.errors.${runResult.error_type}`
                                      : 'sql.executionError',
                                  )}
                            </p>
                            {['syntax_error', 'schema_error', 'execution_error'].includes(
                              runResult.error_type,
                            ) &&
                              typeof runResult.error_message === 'string' &&
                              runResult.error_message.trim() && (
                                <pre className="sql-error-db">{runResult.error_message}</pre>
                              )}
                          </div>
                        ) : (
                          <p>{t('sql.runHint')}</p>
                        )}
                      </div>
                    </div>
                  </>
                )}

                {q.question_type === 'essay' && (
                  <fieldset className="answers-fieldset" disabled={submitting || finishing}>
                    <label
                      htmlFor="essay-answer"
                      className="mb-2 block text-2xs font-semibold tracking-[.5px] text-sub"
                    >
                      {t('essay.answer')}
                    </label>
                    <textarea
                      id="essay-answer"
                      className="ex-essay"
                      value={draft.essay}
                      onChange={(e) => setDraft((d) => ({ ...d, essay: e.target.value }))}
                      maxLength={30000}
                      rows={13}
                      placeholder={t('essay.placeholder')}
                    />
                    <p className="word-count">{t('essay.words', { count: wordCount })}</p>
                  </fieldset>
                )}

                <p className="save-status" role="status" aria-live="polite">
                  {saveStatus === 'saving'
                    ? t('exam.draftSaving')
                    : saveStatus === 'unsaved'
                      ? t('exam.unsaved')
                      : saveStatus === 'error'
                        ? t('exam.draftFailed')
                        : saveStatus === 'saved'
                          ? t('exam.draftSaved')
                          : '\u00A0'}
                </p>

                <div className="question-actions">
                  <div className="right-actions">
                    <button
                      type="button"
                      className="action-button reset-button"
                      disabled={submitting || finishing}
                      onClick={resetDraft}
                    >
                      <Icon name="reset" className="icon" />
                      {t('exam.resetAnswer')}
                    </button>
                    <button
                      type="button"
                      className="action-button"
                      disabled={saveStatus === 'saving' || submitting || finishing}
                      onClick={() => flushDraft().catch(() => {})}
                    >
                      <Icon name="save" className="icon" />
                      {t('exam.saveDraft')}
                    </button>
                    {q.question_type !== 'sql' && (
                      <button
                        type="button"
                        className="action-button next-button"
                        disabled={submitting || finishing}
                        onClick={submit}
                      >
                        {submitting && <ActionSpinner />}
                        <span>{submitting ? t('exam.submitting') : t('exam.submit')}</span>
                        <Icon name="arrowRight" className="icon" />
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </section>
      </div>

      <footer className="ex-footer">
        <div className="ex-footer-inner">
          <p>
            <BrandWordmark as="strong" />
            <span>•</span>
            <span>{t('nav.footerTagline')}</span>
          </p>
          <p>{t('nav.copyright', { year: new Date().getFullYear() })}</p>
        </div>
      </footer>

      <ConfirmDialog
        open={confirmFinish}
        title={t('exam.finishTitle')}
        confirmLabel={finishing ? t('exam.finishing') : t('exam.confirmFinish')}
        onConfirm={finish}
        onCancel={() => setConfirmFinish(false)}
      >
        {t('exam.finishBody', { count: state.answered_count })}
      </ConfirmDialog>
    </div>
  )
}
