import { t, useLocale, message, number, percent, dateTime } from '../i18n'
import { sessionTitle, sessionKind, isGenericTitle } from '../sessionTitle'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import api, { apiMessage } from '../api'
import AdaptiveOutcome from '../components/AdaptiveOutcome'
import { ActionSpinner, EmptyState, ErrorState, Loading } from '../components/States'
import { Card, HeroBand, Icon, IconChip, StatusBadge, btnGhost } from '../components/ui'
import heroPoster from '../assets/brand/nen1.jpg'
import heroVideo from '../assets/brand/video1.mp4'
import usePendingResults from '../usePendingResults'
import { isAdaptiveResult } from '../assessmentStyle'

// UC18 — the learner's assessment history. Row composition follows the
// learner prototype's result list: icon chip, title + meta, status pill and
// the evidence/resume action.
export default function HistoryPage() {
  useLocale()
  const [items, setItems] = useState(null)
  const [error, setError] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const requestSequence = useRef(0)
  const pendingRequest = useRef(null)

  const load = useCallback(() => {
    const sequence = ++requestSequence.current
    pendingRequest.current?.abort()
    const controller = new AbortController()
    pendingRequest.current = controller
    setRefreshing(true)
    setError(null)
    return api
      .get('/sessions', { signal: controller.signal })
      .then((r) => {
        if (sequence === requestSequence.current) setItems(r.data)
      })
      .catch((e) => {
        if (sequence !== requestSequence.current) return
        setError(apiMessage(e, message('history.loadError')))
        setItems([])
      })
      .finally(() => {
        if (sequence === requestSequence.current) setRefreshing(false)
      })
  }, [])

  useEffect(() => {
    load()
    return () => {
      requestSequence.current += 1
      pendingRequest.current?.abort()
    }
  }, [load])
  const pendingStatus = items?.find(
    (s) => s.status !== 'in_progress' && s.release_status && s.release_status !== 'published',
  )?.release_status
  usePendingResults(pendingStatus || false, load)

  if (error) return <ErrorState message={error} onRetry={load} />
  if (items === null) return <Loading label={t('history.loading')} />

  return (
    <>
      <HeroBand
        wide
        eyebrow={t('history.heroEyebrow')}
        title={t('history.title')}
        subtitle={t('history.heroSub')}
        videoSrc={heroVideo}
        videoPoster={heroPoster}
        aside={
          <button type="button" className={btnGhost} onClick={load} aria-busy={refreshing}>
            {refreshing ? <ActionSpinner /> : <Icon name="reset" className="h-4 w-4" />}
            {t('dashboard.refresh')}
          </button>
        }
      />
      <div className="content-wrap space-y-5 py-8">
        {items.length === 0 ? (
          <EmptyState title={t('history.empty')}>{t('history.emptyBody')}</EmptyState>
        ) : (
          <Card className="overflow-hidden">
            <ul className="divide-y divide-edge">
              {items.map((s) => (
                <li
                  key={s.session_id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 transition-colors hover:bg-surface-hover"
                >
                  <div className="flex min-w-0 items-start gap-4">
                    <IconChip
                      name={s.status === 'in_progress' ? 'play' : 'file'}
                      large
                      className="mt-0.5"
                    />
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{sessionTitle(s)}</p>
                      {/* A Mode 2 adaptive session is stored with purpose TEST; its
                          title already names the kind, so "Test" is not shown. */}
                      {(s.purpose === 'TEST' || s.purpose === 'PRACTICE') &&
                        sessionKind(s) !== 'adaptive' && (
                          <p className="text-xs text-mute">{t(`sessionPurpose.${s.purpose}`)}</p>
                        )}
                      {/* Every learner-defined session stores assembly PRACTICE,
                          which contradicted a test's title; its title names the kind. */}
                      {s.assembly_mode && !isGenericTitle(s.assessment_title) && (
                        <p className="text-xs text-mute">{t(`supervisor.${s.assembly_mode}`)}</p>
                      )}
                      <AdaptiveOutcome progress={s.adaptive_progress} />
                      <p className="mt-0.5 text-xs text-mute">
                        {dateTime(s.submitted_at || s.started_at)} ·{' '}
                        {t('history.answered', {
                          answered: number(s.answered_count),
                          served: number(s.served_count),
                        })}
                      </p>
                      {s.status !== 'in_progress' && (
                        <>
                          {s.status !== 'cancelled' && isAdaptiveResult(s) && (
                            <p className="mt-2 text-sm text-sub">
                              {t('assessmentStyle.adaptive.resultLabel')}
                              {s.ability_estimate
                                ? `: ${t(`assessmentStyle.adaptive.bandValues.${s.ability_estimate.band}`)} · ${number(s.ability_estimate.index, { maximumFractionDigits: 2 })}/5 · ${t(`assessmentStyle.adaptive.confidenceValues.${s.ability_estimate.confidence}`)}`
                                : ''}
                            </p>
                          )}
                          <p className="mt-2 text-sm text-sub">
                            {s.status === 'cancelled'
                              ? t('history.cancelledResult', { count: s.tab_leave_count })
                              : s.release_status && s.release_status !== 'published'
                                ? t(`supervisor.${s.release_status}`)
                                : s.pending_grading_count
                                  ? t('history.pending')
                                  : s.failed_grading_count
                                    ? t('history.retryGrade')
                                    : s.overall_result_pct != null
                                      ? t('history.result', {
                                          value: percent(s.overall_result_pct),
                                        })
                                      : isAdaptiveResult(s)
                                        ? null
                                        : t('history.noGraded')}
                          </p>
                          <ul
                            aria-label={t('history.perConcept')}
                            className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mute"
                          >
                            {(s.concepts || []).map((c) => (
                              <li key={c.concept_id}>
                                {c.concept_name}:{' '}
                                {percent(c.competency_pct, { minimumFractionDigits: 2 })}
                                {c.target_pct == null
                                  ? t('history.unbenchmarked')
                                  : c.below_target
                                    ? t('history.below')
                                    : t('history.meets')}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusBadge
                      status={
                        s.status !== 'in_progress' &&
                        s.release_status &&
                        s.release_status !== 'published'
                          ? s.release_status
                          : s.status
                      }
                    />
                    {s.status === 'in_progress' ? (
                      <Link
                        to={`/exam/${s.session_id}`}
                        className="text-sm font-medium text-cyan-300 hover:underline"
                      >
                        {t('assessment.resume')}
                      </Link>
                    ) : (
                      <>
                        <Link
                          to={`/evaluations/${s.session_id}`}
                          className="text-sm font-semibold text-cyan-300 hover:underline"
                        >
                          {t('ui.history.viewEvaluation')}
                        </Link>
                        <Link
                          to={`/history/${s.session_id}`}
                          className="text-sm font-medium text-cyan-300 hover:underline"
                        >
                          {t('history.evidence')}
                        </Link>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  )
}
