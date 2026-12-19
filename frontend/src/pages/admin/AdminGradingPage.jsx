import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import api, { apiMessage } from '../../api'
import { t, useLocale, number, dateTime } from '../../i18n'
import { optionPlainText } from '../../components/OptionText'
import { sessionTitle } from '../../sessionTitle'
import { Card, Badge, Icon, TypeBadge, btnPrimary, btnGhost, inputCls } from '../../components/ui'
import { Loading, EmptyState, ErrorState } from '../../components/States'
import ReviewHeader from './ReviewHeader'
import AdminReviewQueue from './AdminReviewQueue'
import QuestionPrompt from '../../components/QuestionPrompt'

const QUEUE_LIMIT = 100

function statusTone(status) {
  if (status === 'reviewed' || status === 'published') return 'green'
  if (status === 'grading_failed') return 'red'
  if (status === 'auto_grading') return 'blue'
  return 'amber'
}

function summarizeQuestions(items) {
  const counts = { mcq: 0, sql: 0, essay: 0 }
  let earned = 0
  let possible = 0
  let allGraded = items.length > 0
  let required = 0
  let approvedRequired = 0
  for (const item of items) {
    if (item.question_type in counts) counts[item.question_type] += 1
    const score = item.final_score ?? item.automated_score
    if (score == null) allGraded = false
    else earned += Number(score)
    possible += Number(item.points || 0)
    if (item.question_type !== 'mcq') {
      required += 1
      if (item.review) approvedRequired += 1
    }
  }
  const mixParts = [
    counts.mcq > 0 ? `${number(counts.mcq)} ${t('ui.grading.mcqType')}` : null,
    counts.sql > 0 ? `${number(counts.sql)} ${t('ui.grading.sqlType')}` : null,
    counts.essay > 0 ? `${number(counts.essay)} ${t('ui.grading.essayType')}` : null,
  ].filter(Boolean)
  const percentage = possible > 0 ? Math.round((earned / possible) * 1000) / 10 : 0
  return {
    counts,
    mixLabel: mixParts.join(' · ') || '—',
    earned,
    possible,
    allGraded,
    percentage,
    required,
    approvedRequired,
  }
}

export default function AdminGradingPage() {
  useLocale()
  const [search] = useSearchParams()
  const requests = search.get('queue') === 'review-requests'
  return requests ? <AdminReviewQueue /> : <GradingQueue />
}

function GradingQueue() {
  const { reviewSessionId } = useParams()
  const [queue, setQueue] = useState(null)
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(false)
  const [offset, setOffset] = useState(0)
  const [searchText, setSearchText] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [showMcq, setShowMcq] = useState(false)
  const [selectedId, setSelectedId] = useState(reviewSessionId || null)
  const guard = useRef(false)
  const detailSequence = useRef(0)
  const requestedReview = useRef(null)
  const backButton = useRef(null)
  const loaded = Boolean(queue)

  useEffect(() => {
    if (!selectedId || !backButton.current) return
    backButton.current.focus({ preventScroll: true })
    backButton.current.scrollIntoView?.({ block: 'nearest' })
  }, [selectedId, loaded])

  const load = useCallback(() => {
    setError(null)
    return api
      .get('/admin/grading-reviews', { params: { offset, limit: QUEUE_LIMIT } })
      .then((r) => setQueue(r.data))
      .catch((e) => setError(apiMessage(e)))
  }, [offset])

  useEffect(() => {
    load()
  }, [load])

  const open = useCallback(async (id) => {
    setShowMcq(false)
    setSelectedId(String(id))
    requestedReview.current = String(id)
    const sequence = ++detailSequence.current
    setError(null)
    setDetail(null)
    setOpening(true)
    try {
      const response = await api.get(`/admin/grading-reviews/${id}`)
      if (sequence === detailSequence.current) setDetail(response.data)
    } catch (e) {
      if (sequence === detailSequence.current) setError(apiMessage(e))
    } finally {
      if (sequence === detailSequence.current) setOpening(false)
    }
  }, [])

  function refresh() {
    load()
    if (requestedReview.current) open(requestedReview.current)
  }

  useEffect(() => {
    if (reviewSessionId) open(reviewSessionId)
  }, [reviewSessionId, open])

  useEffect(() => {
    if (!detail || detail.release_status !== 'auto_grading') return
    const id = detail.session_id
    let canceled = false,
      rounds = 0
    const timer = setInterval(async () => {
      if (++rounds > 30) {
        clearInterval(timer)
        return
      }
      try {
        const r = await api.get(`/admin/grading-reviews/${id}`)
        if (!canceled && requestedReview.current === String(id)) setDetail(r.data)
      } catch {
        clearInterval(timer)
      }
    }, 2000)
    return () => {
      canceled = true
      clearInterval(timer)
    }
  }, [detail?.session_id, detail?.release_status])

  async function mutate(path, payload) {
    if (guard.current) return
    guard.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await api.post(path, payload)
      setDetail(result.data)
      await load()
    } catch (e) {
      setError(apiMessage(e))
    } finally {
      guard.current = false
      setBusy(false)
    }
  }

  const filteredQueue = useMemo(() => {
    if (!queue) return []
    const q = searchText.trim().toLowerCase()
    return queue.filter((s) => {
      const effectiveStatus =
        String(detail?.session_id) === String(s.session_id)
          ? detail.release_status
          : s.release_status
      if (statusFilter === 'pending') {
        if (!['provisional_ai', 'pending_review'].includes(effectiveStatus)) return false
      } else if (statusFilter && effectiveStatus !== statusFilter) {
        return false
      }
      if (!q) return true
      const title =
        `${s.learner_name} ${sessionTitle(s, 'practice')} #${s.session_id}`.toLowerCase()
      return title.includes(q)
    })
  }, [queue, searchText, statusFilter, detail?.session_id, detail?.release_status])

  const commentByAttempt = useMemo(() => {
    const entries = detail?.evaluation?.evaluation?.question_comments || []
    return Object.fromEntries(entries.map((c) => [String(c.attempt_id), c.comment]))
  }, [detail?.evaluation])

  const editsByAttempt = useMemo(() => {
    const map = {}
    for (const edit of detail?.score_edits || []) {
      map[String(edit.attempt_id)] = edit
    }
    return map
  }, [detail?.score_edits])

  function closeDetail() {
    requestedReview.current = null
    detailSequence.current++
    setSelectedId(null)
    setDetail(null)
    setError(null)
    setOpening(false)
  }

  function renderReviewItem(item) {
    return (
      <ReviewItem
        key={`${item.attempt_id}-${item.revision}-${item.grading_status}`}
        item={item}
        index={detail.items.indexOf(item)}
        initiallyOpen={item === firstPending || item === mcqItems[0]}
        busy={busy}
        published={detail.release_status === 'published'}
        practice={detail.learner_defined}
        sessionId={detail.session_id}
        aiComment={commentByAttempt[String(item.attempt_id)]}
        lastEdit={editsByAttempt[String(item.attempt_id)]}
        reviewAllowed={
          detail.result_release_policy === 'HUMAN_VERIFIED' || detail.manual_review_required
        }
        approve={(payload) =>
          mutate(`/admin/grading-reviews/${detail.session_id}/attempts/${item.attempt_id}`, payload)
        }
      />
    )
  }

  const summaryStats = useMemo(
    () => (detail ? summarizeQuestions(detail.items || []) : null),
    [detail],
  )
  const nonMcqItems = useMemo(
    () => (detail?.items || []).filter((item) => item.question_type !== 'mcq'),
    [detail?.items],
  )
  const mcqItems = useMemo(
    () => (detail?.items || []).filter((item) => item.question_type === 'mcq'),
    [detail?.items],
  )
  const firstPending =
    nonMcqItems.find((item) => !item.review && item.submitted_at) ?? nonMcqItems[0]
  const mcqStats = useMemo(() => summarizeQuestions(mcqItems), [mcqItems])

  return (
    <div className="space-y-5">
      <ReviewHeader busy={busy || opening} onRefresh={error ? undefined : refresh} />
      {error && <ErrorState message={error} onRetry={refresh} />}
      {!queue ? (
        !error && <Loading />
      ) : (
        <div
          className={
            selectedId ? 'grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)] lg:items-start' : ''
          }
        >
          <div
            className={selectedId ? 'hidden space-y-3 lg:block lg:sticky lg:top-4' : 'space-y-3'}
          >
            {!queue.length ? (
              <EmptyState title={t('supervisor.queueEmpty')} />
            ) : (
              <Card className="overflow-hidden">
                <div
                  className={
                    selectedId
                      ? 'space-y-2.5 border-b border-edge p-3.5'
                      : 'grid items-center gap-3 border-b border-edge p-4 md:grid-cols-[1fr_minmax(12rem,22rem)_12rem]'
                  }
                >
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-ink">
                      {selectedId ? t('ui.grading.queueHeading') : t('ui.grading.selectPrompt')}
                    </h2>
                    <Badge tone="gray">{filteredQueue.length}</Badge>
                  </div>
                  <input
                    type="search"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder={t('ui.grading.searchPlaceholder')}
                    aria-label={t('ui.grading.searchPlaceholder')}
                    className={`${inputCls} w-full py-1.5 text-sm`}
                  />
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    aria-label={t('ui.grading.statusFilter')}
                    className={`${inputCls} w-full py-1.5 text-sm`}
                  >
                    <option value="">{t('ui.grading.allStatuses')}</option>
                    <option value="pending">{t('supervisor.pending_review')}</option>
                    <option value="reviewed">{t('supervisor.reviewed')}</option>
                    <option value="auto_grading">{t('supervisor.auto_grading')}</option>
                    <option value="grading_failed">{t('supervisor.grading_failed')}</option>
                  </select>
                </div>
                {filteredQueue.length === 0 ? (
                  <p className="p-4 text-sm text-sub">{t('ui.grading.noFilteredMatch')}</p>
                ) : (
                  <div
                    className={`divide-y divide-edge ${selectedId ? 'overflow-y-auto lg:max-h-[max(16rem,calc(100dvh-20rem))]' : ''}`}
                  >
                    {filteredQueue.map((s) => {
                      const effectiveStatus =
                        String(detail?.session_id) === String(s.session_id)
                          ? detail.release_status
                          : s.release_status
                      const isSelected = String(selectedId) === String(s.session_id)
                      return (
                        <button
                          key={s.session_id}
                          type="button"
                          aria-pressed={isSelected}
                          disabled={busy || opening}
                          className={`grid w-full items-center gap-1.5 border-l-2 p-3.5 text-left text-sm transition-colors ${selectedId ? '' : 'md:grid-cols-[1fr_13rem_12rem_1rem] md:gap-4'} ${
                            isSelected
                              ? 'border-l-cyan-400 bg-cyan-500/10'
                              : 'border-l-transparent hover:bg-surface-hover'
                          }`}
                          onClick={() => open(s.session_id)}
                        >
                          <span className="min-w-0">
                            <span className="block break-words font-semibold text-ink">
                              {s.learner_name}
                            </span>
                            <span
                              className="block truncate text-sm text-sub"
                              title={sessionTitle(s, 'practice')}
                            >
                              {sessionTitle(s, 'practice')} · #{s.session_id}
                            </span>
                          </span>
                          <span className="text-xs text-mute">
                            {s.submitted_at && dateTime(s.submitted_at)}
                          </span>
                          <span>
                            <Badge tone={statusTone(effectiveStatus)}>
                              {t(`supervisor.${effectiveStatus}`)}
                            </Badge>
                          </span>
                          {!selectedId && (
                            <Icon name="arrowRight" className="hidden h-4 w-4 text-mute md:block" />
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </Card>
            )}
            {(offset > 0 || queue?.length === QUEUE_LIMIT) && (
              <nav className="flex gap-3" aria-label={t('supervisor.reviewPages')}>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={busy || offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - QUEUE_LIMIT))}
                >
                  {t('assessment.prevPage')}
                </button>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={busy || queue?.length !== QUEUE_LIMIT}
                  onClick={() => setOffset(offset + QUEUE_LIMIT)}
                >
                  {t('assessment.nextPage')}
                </button>
              </nav>
            )}
          </div>

          {selectedId && (
            <div className="min-w-0 space-y-4">
              <button
                type="button"
                ref={backButton}
                disabled={busy}
                onClick={closeDetail}
                className="inline-flex scroll-mt-20 items-center gap-2 text-sm font-medium text-accent hover:underline"
              >
                <Icon name="arrowLeft" className="h-4 w-4" />
                {t('ui.grading.backToList')}
              </button>
              {opening && <Loading />}
              {detail && summaryStats && (
                <section className="space-y-4" aria-label={t('supervisor.reviewDetails')}>
                  <Card className="space-y-3 p-4 [overflow-wrap:anywhere] sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-base font-semibold text-ink sm:text-lg">
                            {detail.learner_name} · {sessionTitle(detail, 'practice')} · #
                            {detail.session_id}
                          </h2>
                          <Badge tone={detail.learner_defined ? 'blue' : 'gray'}>
                            {detail.learner_defined
                              ? t('ui.grading.practiceType')
                              : t('ui.grading.formalType')}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-sub">
                          <span role="status">
                            <Badge tone={statusTone(detail.release_status)}>
                              {t(`supervisor.${detail.release_status}`)}
                            </Badge>
                          </span>
                          {detail.submitted_at && (
                            <span>
                              {t('ui.grading.submittedAt')}: {dateTime(detail.submitted_at)}
                            </span>
                          )}
                        </div>
                      </div>
                      {detail.release_status === 'grading_failed' && (
                        <button
                          type="button"
                          className={btnGhost}
                          disabled={busy}
                          onClick={() =>
                            mutate(`/admin/grading-reviews/${detail.session_id}/retry`, {
                              revision: detail.revision,
                            })
                          }
                        >
                          {t('supervisor.retryGrading')}
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge pt-3">
                      <div>
                        <p className="text-xs text-mute">{t('ui.grading.totalScore')}</p>
                        <p className="text-xl font-semibold tabular-nums text-ink">
                          {number(summaryStats.earned)} / {number(summaryStats.possible)}
                          {summaryStats.allGraded && (
                            <span className="ml-2 text-sm font-medium text-sub">
                              {number(summaryStats.percentage)}%
                            </span>
                          )}
                        </p>
                        {!summaryStats.allGraded && (
                          <p className="text-xs text-sub">{t('ui.grading.waitingForScore')}</p>
                        )}
                      </div>
                      <div className="space-y-1 text-sm text-sub">
                        <p>{summaryStats.mixLabel}</p>
                        {!detail.learner_defined && summaryStats.required > 0 && (
                          <p>
                            {summaryStats.approvedRequired === summaryStats.required
                              ? t('ui.grading.allRequiredDone', { total: summaryStats.required })
                              : t('ui.grading.requiredProgress', {
                                  done: summaryStats.approvedRequired,
                                  total: summaryStats.required,
                                })}
                          </p>
                        )}
                      </div>
                    </div>
                  </Card>

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold text-ink">{t('ui.grading.stepQuestions')}</h3>
                      {(detail.learner_defined || detail.release_status !== 'published') && (
                        <a
                          className="text-sm font-medium text-accent hover:underline"
                          href="#review-decision"
                        >
                          {t('ui.grading.toDecision')} ↓
                        </a>
                      )}
                    </div>
                    {nonMcqItems.length > 0 ? (
                      <>
                        {nonMcqItems.map(renderReviewItem)}
                        {mcqItems.length > 0 && (
                          <details
                            onToggle={(event) => setShowMcq(event.currentTarget.open)}
                            className="group/mcq rounded-xl border border-edge bg-panel p-4"
                          >
                            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 font-semibold text-ink">
                              <span className="inline-flex items-center gap-2">
                                <Icon
                                  name="chevronDown"
                                  className="h-4 w-4 text-sub group-open/mcq:rotate-180"
                                />
                                {t('local.autoMcq')}
                              </span>
                              <span className="text-xs font-normal text-sub">
                                {t('ui.grading.mcqSummaryStats', {
                                  count: mcqItems.length,
                                  earned: number(mcqStats.earned),
                                  possible: number(mcqStats.possible),
                                })}
                              </span>
                            </summary>
                            {showMcq && (
                              <div className="mt-4 space-y-4">{mcqItems.map(renderReviewItem)}</div>
                            )}
                          </details>
                        )}
                      </>
                    ) : (
                      mcqItems.map(renderReviewItem)
                    )}
                  </div>

                  <div id="review-decision" className="scroll-mt-20">
                    {detail.learner_defined ? (
                      <PracticeFinalSection
                        detail={detail}
                        busy={busy}
                        onPublish={(feedback) =>
                          mutate(`/admin/grading-reviews/${detail.session_id}/publish`, {
                            revision: detail.revision,
                            final_feedback: feedback,
                          })
                        }
                      />
                    ) : (
                      detail.release_status !== 'published' && (
                        <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
                          <div>
                            <h3 className="font-semibold text-ink">
                              {t('ui.grading.stepPublishFormal')}
                            </h3>
                            <p className="mt-1 text-sm text-sub">
                              {detail.release_status === 'reviewed'
                                ? t('ui.grading.allRequiredDone', { total: summaryStats.required })
                                : t('supervisor.publishHint')}
                            </p>
                          </div>
                          <button
                            type="button"
                            className={btnPrimary}
                            disabled={busy || detail.release_status !== 'reviewed'}
                            onClick={() =>
                              mutate(`/admin/grading-reviews/${detail.session_id}/publish`, {
                                revision: detail.revision,
                              })
                            }
                          >
                            {t('supervisor.publish')}
                          </button>
                        </Card>
                      )
                    )}
                  </div>
                  {detail.score_edits?.length > 0 && (
                    <details className="rounded-xl border border-edge bg-panel p-4">
                      <summary className="cursor-pointer text-sm font-medium text-sub">
                        {t('ui.grading.scoreHistory')} ({detail.score_edits.length})
                      </summary>
                      <ul className="mt-3 space-y-3 text-sm text-sub">
                        {detail.score_edits.map((edit, i) => (
                          <li key={i} className="border-l-2 border-edge pl-3">
                            <span className="font-medium text-ink">
                              {edit.old_score ?? t('ui.grading.notGraded')} → {edit.new_score}{' '}
                              {t('common.points')}
                            </span>{' '}
                            · {dateTime(edit.created_at)} · {t('ui.grading.instructor')} #
                            {edit.reviewer_id}
                            <p className="mt-0.5 text-sub">{edit.reason}</p>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}

                  {detail.events?.length > 0 && (
                    <details className="rounded-xl border border-edge bg-panel p-4">
                      <summary className="cursor-pointer text-sm font-medium text-sub">
                        {t('ui.grading.historySummary', { count: detail.events.length })}
                      </summary>
                      <h3 className="mt-3 text-xs font-semibold uppercase tracking-wide text-mute">
                        {t('supervisor.audit')}
                      </h3>
                      <ul className="mt-2 space-y-2 text-xs text-sub">
                        {detail.events.map((event, i) => (
                          <li key={i}>
                            {dateTime(event.created_at)} ·{' '}
                            {t(`supervisor.${event.previous_status}`)} →{' '}
                            {t(`supervisor.${event.new_status}`)}
                            {event.reviewer_id ? ` · #${event.reviewer_id}` : ''}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function PracticeFinalSection({ detail, busy, onPublish }) {
  if (detail.release_status === 'published' && detail.final_result) {
    const approved = detail.final_result.final_evaluation || {}
    return (
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-ink">{t('ui.grading.finalApproved')}</h3>
          <span className="text-xs text-sub">
            {t('ui.grading.source')}:{' '}
            {detail.final_result.source === 'legacy'
              ? t('ui.grading.sourceLegacy')
              : t('ui.grading.sourceInstructor')}
          </span>
        </div>
        <FeedbackPreview
          summary={approved.summary}
          strengths={approved.strengths || []}
          weaknesses={approved.weaknesses || []}
          suggestions={approved.suggestions || []}
          learningPath={approved.learning_path || []}
        />
      </Card>
    )
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h3 className="font-semibold text-ink">{t('ui.grading.stepFinal')}</h3>
      </div>
      {!detail.evaluation ? (
        <p role="status" className="text-sm text-sub">
          {t('ui.grading.waitingAI')}
        </p>
      ) : (
        <>
          {detail.evaluation.evaluator_fallback && (
            <p className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
              {t('ui.grading.fallbackBanner')}
            </p>
          )}
          <FinalFeedbackEditor
            key={`${detail.session_id}-${detail.revision}`}
            detail={detail}
            busy={busy}
            ready={['provisional_ai', 'pending_review'].includes(detail.release_status)}
            onPublish={onPublish}
          />
        </>
      )}
    </Card>
  )
}

function FeedbackPreview({ summary, strengths, weaknesses, suggestions, learningPath }) {
  const columns = [
    [t('ui.grading.strengths'), strengths],
    [t('ui.grading.improvements'), weaknesses],
    [t('ui.grading.suggestions'), suggestions],
    [t('ui.grading.learningPath'), learningPath],
  ]
  const hasBullets = columns.some(([, list]) => list.length > 0)
  return (
    <div className="space-y-3 rounded-lg border border-edge/80 bg-elev/50 p-4 text-sm">
      {summary && <p className="leading-relaxed text-ink">{summary}</p>}
      {hasBullets && (
        <div className="grid gap-3 pt-1 sm:grid-cols-2">
          {columns
            .filter(([, items]) => items.length)
            .map(([heading, items]) => (
              <div key={heading} className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-mute">{heading}</p>
                <ul className="list-disc space-y-1 pl-4 text-sub">
                  {items.map((entry, idx) => (
                    <li key={idx}>{entry}</li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      )}
    </div>
  )
}

function lines(value) {
  return value
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
}

function FinalFeedbackEditor({ detail, busy, ready, onPublish }) {
  const [editing, setEditing] = useState(false)
  const draft = detail.final_result?.final_evaluation || detail.evaluation?.evaluation || {}
  const notes = Object.fromEntries((draft.concepts || []).map((item) => [item.concept_id, item]))
  const [summary, setSummary] = useState(draft.summary || '')
  const [strengths, setStrengths] = useState((draft.strengths || []).join('\n'))
  const [weaknesses, setWeaknesses] = useState((draft.weaknesses || []).join('\n'))
  const [suggestions, setSuggestions] = useState((draft.suggestions || []).join('\n'))
  const [learningPath, setLearningPath] = useState((draft.learning_path || []).join('\n'))
  const [concepts, setConcepts] = useState(
    (detail.concept_results || []).map((item) => ({
      concept_id: item.concept_id,
      concept_name: item.concept_name,
      strength: notes[item.concept_id]?.strength || '',
      weakness: notes[item.concept_id]?.weakness || '',
      recommendation: notes[item.concept_id]?.recommendation || '',
    })),
  )

  function updateConcept(conceptId, field, value) {
    setConcepts((items) =>
      items.map((item) => (item.concept_id === conceptId ? { ...item, [field]: value } : item)),
    )
  }

  return (
    <form
      className="space-y-4"
      // A blank required field inside the closed editor must stay reachable.
      onInvalidCapture={() => setEditing(true)}
      onSubmit={(event) => {
        event.preventDefault()
        onPublish({
          summary,
          strengths: lines(strengths),
          weaknesses: lines(weaknesses),
          suggestions: lines(suggestions),
          learning_path: lines(learningPath),
          concepts: concepts
            .map((item) => ({
              concept_id: item.concept_id,
              strength: item.strength.trim() || null,
              weakness: item.weakness.trim() || null,
              recommendation: item.recommendation.trim() || null,
            }))
            .filter((item) => item.strength || item.weakness || item.recommendation),
        })
      }}
    >
      <FeedbackPreview
        summary={summary}
        strengths={lines(strengths)}
        weaknesses={lines(weaknesses)}
        suggestions={lines(suggestions)}
        learningPath={lines(learningPath)}
      />
      <details
        open={editing}
        onToggle={(event) => setEditing(event.currentTarget.open)}
        className="rounded-lg border border-edge p-3"
      >
        <summary className="cursor-pointer text-sm font-medium text-ink">
          {t('ui.grading.editFeedback')}
        </summary>
        <p className="mt-2 text-sm text-sub">{t('ui.grading.draftHelp')}</p>
        <div className="mt-3 space-y-3">
          <label className="block text-sm text-sub">
            {t('ui.grading.summary')}
            <textarea
              className={`${inputCls} mt-1 block min-h-24 w-full`}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              required
            />
          </label>
          {[
            [t('ui.grading.strengths'), strengths, setStrengths],
            [t('ui.grading.improvements'), weaknesses, setWeaknesses],
            [t('ui.grading.suggestions'), suggestions, setSuggestions],
            [t('ui.grading.learningPath'), learningPath, setLearningPath],
          ].map(([label, value, setter]) => (
            <label className="block text-sm text-sub" key={label}>
              {t('ui.grading.onePerLine', { label })}
              <textarea
                className={`${inputCls} mt-1 block min-h-20 w-full`}
                value={value}
                onChange={(event) => setter(event.target.value)}
                required
              />
            </label>
          ))}
          {concepts.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-semibold">{t('ui.grading.conceptNotes')}</p>
              {concepts.map((item) => (
                <div
                  className="grid gap-2 rounded-lg border border-edge p-3 md:grid-cols-3"
                  key={item.concept_id}
                >
                  <p className="text-sm font-medium md:col-span-3">
                    {item.concept_name || t('ui.grading.conceptN', { n: item.concept_id })}
                  </p>
                  <input
                    className={inputCls}
                    placeholder={t('ui.grading.strengths')}
                    value={item.strength}
                    onChange={(event) =>
                      updateConcept(item.concept_id, 'strength', event.target.value)
                    }
                  />
                  <input
                    className={inputCls}
                    placeholder={t('ui.grading.improvements')}
                    value={item.weakness}
                    onChange={(event) =>
                      updateConcept(item.concept_id, 'weakness', event.target.value)
                    }
                  />
                  <input
                    className={inputCls}
                    placeholder={t('ui.grading.suggestions')}
                    value={item.recommendation}
                    onChange={(event) =>
                      updateConcept(item.concept_id, 'recommendation', event.target.value)
                    }
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
      <div className="flex justify-end">
        <button type="submit" className={btnPrimary} disabled={busy || !ready}>
          {t('supervisor.approve')}
        </button>
      </div>
    </form>
  )
}

function ReviewItem({
  item,
  index,
  initiallyOpen,
  busy,
  published,
  reviewAllowed,
  approve,
  practice = false,
  sessionId,
  aiComment,
  lastEdit,
}) {
  const [score, setScore] = useState(item.automated_score ?? '')
  const [comments, setComments] = useState('')
  const [editingScore, setEditingScore] = useState(false)
  const scoreInput = useRef(null)
  useEffect(() => {
    if (editingScore) {
      scoreInput.current?.focus({ preventScroll: true })
      scoreInput.current?.scrollIntoView?.({ block: 'center' })
    }
  }, [editingScore])
  const needsImmediateAction = ['failed', 'pending'].includes(item.grading_status)
  const canEdit = Boolean(item.submitted_at && !published && reviewAllowed)
  const showForm = !practice || editingScore || needsImmediateAction

  return (
    <details
      open={initiallyOpen || needsImmediateAction}
      className="group/question min-w-0 rounded-xl border border-edge bg-panel"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-3 hover:bg-surface-hover">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-mute">
            {t('ui.grading.questionN', { n: index + 1 })}
          </span>
          <TypeBadge type={item.question_type} />
          {needsImmediateAction && !item.review ? (
            <Badge tone="amber">{t('ui.grading.needsAttention')}</Badge>
          ) : item.review ? (
            <Badge tone="green">{t('supervisor.approved')}</Badge>
          ) : practice ? (
            lastEdit ? (
              <Badge tone="blue">{t('ui.grading.scoreAdjustedTag')}</Badge>
            ) : (
              <Badge tone="gray">{t('ui.grading.autoGradedMcqTag')}</Badge>
            )
          ) : (
            <Badge tone={item.question_type === 'mcq' ? 'gray' : 'amber'}>
              {item.question_type === 'mcq'
                ? t('supervisor.optionalReview')
                : t('supervisor.requiredReview')}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold text-ink">
            {practice || item.final_score != null
              ? t('ui.grading.currentScore')
              : t('supervisor.suggested')}
            :{' '}
            {(item.final_score ?? item.automated_score) == null
              ? t('evidence.notGraded')
              : number(item.final_score ?? item.automated_score)}{' '}
            / {number(item.points)}
          </p>
          <Icon
            name="chevronDown"
            className="h-4 w-4 text-sub transition-transform group-open/question:rotate-180"
          />
        </div>
      </summary>
      <div className="space-y-3 border-t border-edge p-4 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <QuestionPrompt
            prompt={item.prompt}
            stripMetadata={false}
            className="min-w-0 flex-1 text-sm font-semibold text-ink"
          />
          {practice && canEdit && !editingScore && !needsImmediateAction && (
            <button
              type="button"
              className={`${btnGhost} px-2.5 py-1 text-xs`}
              disabled={busy}
              onClick={() => setEditingScore(true)}
            >
              {t('ui.grading.editScore')}
            </button>
          )}
        </div>

        <div className="space-y-1">
          <p className="text-xs font-medium text-mute">{t('supervisor.response')}</p>
          <pre
            className={`overflow-x-auto whitespace-pre-wrap break-words rounded bg-elev p-3 text-sm text-ink ${item.question_type === 'sql' ? 'font-mono' : 'font-sans'}`}
          >
            {item.sql_answer ??
              item.essay_answer ??
              optionPlainText(
                item.options.find((o) => o.option_id === item.selected_option_id)?.option_text,
                '\n',
              ) ??
              '—'}
          </pre>
        </div>

        {aiComment && (
          <div className="rounded-lg border-l-2 border-cyan-400/50 bg-elev/60 px-3 py-2 text-sm text-sub">
            <span className="font-medium text-ink">{t('ui.grading.aiQuestionNote')}: </span>
            {aiComment}
          </div>
        )}

        <div className="space-y-2">
          {item.reference_answer && (
            <details>
              <summary className="cursor-pointer text-sm text-cyan-300">
                {t('supervisor.expected')}
              </summary>
              <pre
                className={`mt-2 whitespace-pre-wrap break-words text-sm text-sub ${item.question_type === 'sql' ? 'font-mono' : 'font-sans'}`}
              >
                {item.reference_answer}
              </pre>
            </details>
          )}
          {item.rubrics.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm text-cyan-300">
                {t('supervisor.rubric')}
              </summary>
              <ul className="mt-2 space-y-2 text-sm text-sub">
                {item.rubrics.map((r) => (
                  <li key={r.level_name}>
                    {r.level_name} ({number(r.min_score)}–{number(r.max_score)}): {r.criteria}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {item.automated_detail && (
            <details>
              <summary className="cursor-pointer text-sm text-cyan-300">
                {t('supervisor.automatedEvidence')}
              </summary>
              <AutomaticFeedback detail={item.automated_detail} />
            </details>
          )}
        </div>

        {item.automated_detail?.awaiting_instructor && !item.review && (
          <p role="status" className="text-sm text-amber-300">
            {t('local.essayManual')}
          </p>
        )}

        {practice && item.question_type === 'sql' && (
          <SqlVerification sessionId={sessionId} item={item} />
        )}

        {item.review ? (
          <p className="rounded-lg bg-elev/50 p-3 text-sm text-sub">
            {t('supervisor.approved')}: {number(item.final_score)} / {number(item.points)} · #
            {item.review.reviewer_id} · {dateTime(item.review.reviewed_at)}
            {item.review.comments && (
              <span className="mt-1 block whitespace-pre-wrap text-ink">
                {item.review.comments}
              </span>
            )}
          </p>
        ) : (
          canEdit &&
          showForm && (
            <form
              className="rounded-lg border border-edge/80 bg-elev/40 p-3"
              onSubmit={(e) => {
                e.preventDefault()
                approve({ score, comments: comments || null, revision: item.revision })
              }}
            >
              <fieldset
                disabled={busy || !['graded', 'failed', 'pending'].includes(item.grading_status)}
                className="flex flex-wrap items-end gap-3"
              >
                <label className="text-sm text-sub">
                  {t('supervisor.finalScore')}
                  <input
                    type="number"
                    min="0"
                    max={item.points}
                    step="0.01"
                    required
                    ref={scoreInput}
                    value={score}
                    onChange={(e) => setScore(e.target.value)}
                    className={`${inputCls} mt-1 block w-32`}
                  />
                </label>
                <label className="min-w-0 grow text-sm text-sub">
                  {practice ? t('ui.grading.adjustReason') : t('supervisor.comments')}
                  <textarea
                    minLength={practice ? 3 : undefined}
                    maxLength={practice ? 1000 : 4000}
                    required={practice || needsImmediateAction}
                    value={comments}
                    onChange={(e) => setComments(e.target.value)}
                    className={`${inputCls} mt-1 block w-full`}
                  />
                </label>
                <div className="flex items-center gap-2">
                  <button type="submit" className={practice ? btnGhost : btnPrimary}>
                    {practice ? t('ui.grading.saveAdjustment') : t('supervisor.confirmScore')}
                  </button>
                  {practice && editingScore && !needsImmediateAction && (
                    <button
                      type="button"
                      className={btnGhost}
                      onClick={() => {
                        setEditingScore(false)
                        setScore(item.automated_score ?? '')
                        setComments('')
                      }}
                    >
                      {t('ui.grading.cancelEdit')}
                    </button>
                  )}
                </div>
              </fieldset>
            </form>
          )
        )}
      </div>
    </details>
  )
}

function SqlVerification({ sessionId, item }) {
  const [sql, setSql] = useState(item.sql_answer || '')
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  async function run() {
    if (busy) return
    setBusy(true)
    setResult(null)
    try {
      const r = await api.post(`/admin/grading-reviews/${sessionId}/run-sql`, {
        question_id: item.question_id,
        sql,
      })
      setResult(r.data)
    } catch {
      setResult({ success: false, error_message: t('ui.grading.sandboxNotReady') })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3 rounded-xl border border-edge p-4">
      <label className="block text-sm text-sub">
        {t('ui.grading.sqlCheck')}
        <textarea
          className={`${inputCls} mt-2 block min-h-24 w-full font-mono`}
          value={sql}
          onChange={(e) => setSql(e.target.value)}
        />
      </label>
      <button type="button" className={btnGhost} disabled={busy || !sql.trim()} onClick={run}>
        {busy ? t('ui.grading.running') : t('ui.grading.runSqlCheck')}
      </button>
      {result && (
        <div role="status" className="space-y-2 text-sm text-sub">
          <p>
            {result.success
              ? t('ui.grading.sqlSuccess', {
                  rows: result.row_count,
                  ms: result.execution_time_ms,
                })
              : t('ui.grading.sqlFailure')}
          </p>
          {result.success && (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    {result.columns.map((name, i) => (
                      <th className="p-2" key={i}>
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, i) => (
                    <tr key={i}>
                      {row.map((value, j) => (
                        <td className="p-2" key={j}>
                          {String(value ?? 'NULL')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function AutomaticFeedback({ detail }) {
  return (
    <div className="mt-2 space-y-2 whitespace-pre-wrap break-words text-sm text-sub">
      {detail.feedback && <p>{detail.feedback}</p>}
      {detail.explanation && detail.explanation !== detail.feedback && <p>{detail.explanation}</p>}
      {detail.datasets_total != null && (
        <p>
          {t('evidence.passedChecks', {
            passed: number(detail.datasets_passed || 0),
            total: number(detail.datasets_total),
          })}
        </p>
      )}
      {detail.matched_criteria?.length > 0 && (
        <p>
          <strong>{t('evidence.criteria')}: </strong>
          {detail.matched_criteria.join(' · ')}
        </p>
      )}
      {detail.missing_concepts?.length > 0 && (
        <p>
          <strong>{t('evidence.missingConcepts')}: </strong>
          {detail.missing_concepts.join(' · ')}
        </p>
      )}
      {detail.evidence?.length > 0 && (
        <blockquote className="border-l-2 border-cyan-400/40 pl-3">
          {detail.evidence.join('\n')}
        </blockquote>
      )}
      {detail.missing_required_concepts?.length > 0 && (
        <p>
          <strong>{t('evidence.missingSql')}: </strong>
          {detail.missing_required_concepts.join(' · ')}
        </p>
      )}
    </div>
  )
}
