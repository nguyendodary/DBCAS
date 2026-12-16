import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import api, { apiMessage } from '../api'
import { Card, HeroBand, Icon, btnPrimary, btnGhost, inputCls } from '../components/ui'
import heroPoster from '../assets/brand/nen1.jpg'
import heroVideo from '../assets/brand/video1.mp4'
import { ActionSpinner, EmptyState, ErrorState, Loading } from '../components/States'
import AssessmentStylePicker from '../components/AssessmentStylePicker'
import { FreeLimitNotice, PlanNotice, usePlan, useModeTwoAllowed } from '../plan'
import {
  ADAPTIVE,
  FIXED,
  FIXED_DEFAULT_MIX,
  FIXED_QUESTION_TYPES,
  FIXED_SINGLE_LIMITS,
  buildPracticePayload,
  fixedMixTotal,
  isSelectionValid,
  validateFixedMix,
} from '../assessmentStyle'
import { message, t, useLocale } from '../i18n'

const BANDS = ['EASY', 'MEDIUM', 'HARD']
const BAND_TONES = {
  EASY: 'bg-emerald-400/10 text-emerald-300 ring-emerald-400/25',
  MEDIUM: 'bg-amber-400/10 text-amber-300 ring-amber-400/25',
  HARD: 'bg-violet-400/10 text-violet-300 ring-violet-400/25',
}
const toggle = (items, value) =>
  items.includes(value) ? items.filter((item) => item !== value) : [...items, value]

function mixErrorText(error) {
  const kind = error.kind ? t(`assessmentStyle.fixed.types.${error.kind}`) : ''
  if (error.code === 'empty') return t('assessmentStyle.fixed.mixEmpty')
  if (error.code === 'invalid') return t('assessmentStyle.fixed.mixInvalid')
  if (error.code === 'single_limit')
    return t('assessmentStyle.fixed.mixSingleLimit', { limit: error.limit, type: kind })
  if (error.code === 'type_limit')
    return t('assessmentStyle.fixed.mixTypeLimit', { limit: error.limit, type: kind })
  if (error.code === 'total_limit')
    return t('assessmentStyle.fixed.mixTotalLimit', { limit: error.limit })
  return t('assessmentStyle.fixed.mixInvalid')
}

export function parseConceptIds(value) {
  if (!value) return []
  return [
    ...new Set(
      value
        .split(',')
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ]
}

export default function AssessmentsPage() {
  const { locale } = useLocale()
  const allowAi = useModeTwoAllowed()
  const plan = usePlan()
  const limitReached = plan.available && plan.plan === 'free' && plan.data?.free_remaining === 0
  const [searchParams] = useSearchParams()
  const requestedConcepts = searchParams.get('concepts') || ''
  const [options, setOptions] = useState(null)
  const [style, setStyle] = useState(FIXED)
  const [selected, setSelected] = useState([])
  const [bands, setBands] = useState([...BANDS])
  const [mix, setMix] = useState({ ...FIXED_DEFAULT_MIX })
  const [search, setSearch] = useState('')
  const [active, setActive] = useState(null)
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const requestId = useRef(crypto.randomUUID())
  const guard = useRef(false)
  const navigate = useNavigate()
  const lastRequested = useRef(null)
  const localeRef = useRef(locale)
  localeRef.current = locale
  const loadedLocale = useRef(null)
  const applyOptions = useCallback(
    (optionsData) => {
      setOptions(optionsData)
      const available = new Set(optionsData.concepts.map((c) => c.concept_id))
      if (lastRequested.current !== requestedConcepts) {
        lastRequested.current = requestedConcepts
        setSelected(parseConceptIds(requestedConcepts).filter((id) => available.has(id)))
        return
      }
      setSelected((previous) => {
        const next = previous.filter((id) => available.has(id))
        return next.length === previous.length ? previous : next
      })
    },
    [requestedConcepts],
  )
  const validateOptions = useCallback((oData) => {
    if (!Array.isArray(oData?.concepts)) throw new Error('Invalid practice options response')
    const limits = oData.question_count
    if (
      !limits ||
      ![limits.min, limits.default, limits.max].every(Number.isInteger) ||
      limits.min > limits.default ||
      limits.default > limits.max ||
      !Array.isArray(limits.presets)
    )
      throw new Error('Invalid question count configuration')
  }, [])
  const load = useCallback(() => {
    setError(null)
    let canceled = false
    const activeLocale = localeRef.current
    Promise.all([api.get('/practice/options'), api.get('/sessions')])
      .then(([o, s]) => {
        if (canceled) return
        validateOptions(o.data)
        if (!Array.isArray(s.data)) throw new Error('Invalid sessions response')
        loadedLocale.current = activeLocale
        applyOptions(o.data)
        setActive(s.data.find((item) => item.status === 'in_progress') || null)
      })
      .catch((e) => {
        if (!canceled) setError(apiMessage(e))
      })
    return () => {
      canceled = true
    }
  }, [applyOptions, validateOptions])
  useEffect(load, [load])
  useEffect(() => {
    if (loadedLocale.current === null || loadedLocale.current === locale) return
    let canceled = false
    api
      .get('/practice/options')
      .then((o) => {
        if (canceled) return
        validateOptions(o.data)
        loadedLocale.current = locale
        applyOptions(o.data)
      })
      .catch(() => {
        /* Keep existing options visible if background localization refresh fails. */
      })
    return () => {
      canceled = true
    }
  }, [locale, applyOptions, validateOptions])
  useEffect(() => {
    requestId.current = crypto.randomUUID()
    setPreview(null)
    setError(null)
  }, [selected, bands, mix, style])
  // Mode 1 uses the reviewed bank; mode 2 uses live AI questions, one concept
  // and one starting band. Both use exactly one band.
  useEffect(() => {
    if (!allowAi && style === ADAPTIVE) setStyle(FIXED)
  }, [allowAi, style])

  useEffect(() => {
    if (style === ADAPTIVE) {
      setSelected((previous) => previous.slice(0, 1))
      setBands((previous) => (previous.length ? previous.slice(0, 1) : ['MEDIUM']))
      setMix({ mcq: 1, sql: 1, essay: 1 })
      return
    }
    setMix({ ...FIXED_DEFAULT_MIX })
    setBands((previous) =>
      previous.length === 1 ? previous : previous.length ? [previous[0]] : ['MEDIUM'],
    )
  }, [style])
  function toggleConcept(id) {
    setSelected(style === ADAPTIVE ? [id] : toggle(selected, id))
  }
  function toggleBand(value) {
    setBands([value])
  }
  function updateMix(kind, value) {
    const parsed = value === '' ? 0 : Number(value)
    setMix((previous) => ({ ...previous, [kind]: Number.isFinite(parsed) ? parsed : 0 }))
  }
  function handleStartError(e) {
    const code = e?.response?.data?.error?.code
    const details = e?.response?.data?.error?.details
    if (code === 'active_practice' && details?.session_id) {
      navigate(`/exam/${details.session_id}`)
      return
    }
    if (code === 'free_limit_reached') {
      // The notice above the form explains the limit and offers Pro.
      setError(null)
      plan.reload()
      return
    }
    setError(apiMessage(e, message('ui.assessments.startError')))
  }
  async function create(payload) {
    const r = await api.post('/practice/start', payload)
    navigate(`/exam/${r.data.session_id}`)
  }
  async function start(event) {
    event.preventDefault()
    if (guard.current) return
    guard.current = true
    setBusy(true)
    setError(null)
    const payload = buildPracticePayload({
      style,
      selected,
      bands,
      mix,
      requestId: requestId.current,
    })
    try {
      const checked = await api.post('/practice/preview', payload)
      if (checked.data?.uncovered_concepts?.length) {
        setPreview({ payload, data: checked.data })
        return
      }
      await create(payload)
    } catch (e) {
      handleStartError(e)
    } finally {
      guard.current = false
      setBusy(false)
    }
  }
  async function continueStart() {
    if (!preview || guard.current) return
    guard.current = true
    setBusy(true)
    setError(null)
    try {
      await create(preview.payload)
      setPreview(null)
    } catch (e) {
      handleStartError(e)
    } finally {
      guard.current = false
      setBusy(false)
    }
  }
  const optionNamesById = new Map(
    (options?.concepts || []).map((c) => [c.concept_id, c.concept_name]),
  )
  const selectedConcepts =
    options?.concepts.filter((concept) => selected.includes(concept.concept_id)) || []
  const allConceptsSelected =
    options?.concepts.length > 0 && selected.length === options.concepts.length
  const needle = search.trim().toLocaleLowerCase(locale)
  const visibleConcepts =
    options?.concepts.filter((c) => c.concept_name.toLocaleLowerCase(locale).includes(needle)) || []
  const fixedMix = validateFixedMix(mix)
  const selectionValid = options ? isSelectionValid({ style, selected, bands, mix }) : false
  return (
    <>
      <HeroBand
        wide
        narrow
        eyebrow={t('assessmentStyle.pageEyebrow')}
        title={t('assessmentStyle.pageTitle')}
        subtitle={t('assessmentStyle.pageSubtitle')}
        videoSrc={heroVideo}
        videoPoster={heroPoster}
      />
      <div className="content-wrap mx-auto max-w-4xl space-y-6 py-8">
        {error && !options && <ErrorState message={error} onRetry={load} />}
        {!options ? (
          !error && <Loading />
        ) : !options.concepts.length ? (
          <EmptyState title={t('ui.assessments.emptyTitle')}>
            {t('ui.assessments.emptyBody')}
          </EmptyState>
        ) : active ? (
          <Card className="space-y-4 p-6">
            <h2 className="text-lg font-semibold">{t('ui.assessments.activeTitle')}</h2>
            <p className="text-sub">{t('ui.assessments.activeBody')}</p>
            <Link className={btnPrimary} to={`/exam/${active.session_id}`}>
              {t('ui.assessments.activeContinue')}
            </Link>
          </Card>
        ) : preview ? (
          <Card className="space-y-4 p-6">
            <h2 className="text-lg font-semibold">{t('ui.assessments.previewTitle')}</h2>
            <p className="text-sub">{t('ui.assessments.previewBody')}</p>
            <ul className="list-disc space-y-1 pl-5 text-sub">
              {preview.data.uncovered_concepts.map((c) => (
                <li key={c.concept_id}>{optionNamesById.get(c.concept_id) || c.concept_name}</li>
              ))}
            </ul>
            {error && <ErrorState message={error} />}
            <div className="flex flex-wrap gap-3">
              <button type="button" className={btnPrimary} disabled={busy} onClick={continueStart}>
                {busy && <ActionSpinner />}
                {t('ui.assessments.continue')}
              </button>
              <button
                type="button"
                className={btnGhost}
                disabled={busy}
                onClick={() => {
                  setPreview(null)
                  setError(null)
                }}
              >
                {t('ui.assessments.chooseAgain')}
              </button>
            </div>
          </Card>
        ) : (
          <form onSubmit={start}>
            <Card className="space-y-7 p-5 sm:p-7">
              {limitReached && <FreeLimitNotice limit={plan.data.free_limit} />}
              <fieldset disabled={busy || limitReached} className="space-y-7">
                {!limitReached && <PlanNotice />}
                <AssessmentStylePicker
                  value={style}
                  onChange={setStyle}
                  disabled={busy}
                  allowAi={allowAi}
                />
                <fieldset className="min-w-0">
                  <legend className="text-lg font-semibold">
                    {t('ui.assessments.stepConcept')}
                  </legend>
                  <div className="mt-4 overflow-hidden rounded-xl border border-edge bg-elev/30">
                    <div className="flex flex-col gap-3 border-b border-edge/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {t('ui.assessments.conceptScope')}
                        </p>
                        <p className="mt-0.5 text-xs text-mute">
                          {style === ADAPTIVE
                            ? t('assessmentStyle.adaptive.conceptNote')
                            : t('ui.assessments.conceptScopeHelp')}
                        </p>
                      </div>
                      <span className="inline-flex w-fit items-center rounded-full border border-cyan-400/25 bg-cyan-400/10 px-3 py-1 text-xs font-semibold text-cyan-300">
                        {t('ui.assessments.selectedCount', { count: selected.length })}
                      </span>
                    </div>
                    <div className="space-y-3 p-3 sm:p-4">
                      {(options.concepts.length > 12 || style !== ADAPTIVE) && (
                        <div className="flex flex-wrap items-center gap-2">
                          {options.concepts.length > 12 && (
                            <label className="relative min-w-48 flex-1">
                              <span className="sr-only">{t('ui.assessments.searchConcepts')}</span>
                              <Icon
                                name="search"
                                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-mute"
                              />
                              <input
                                type="search"
                                placeholder={t('ui.assessments.searchConcepts')}
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                className={`${inputCls} pl-9`}
                              />
                            </label>
                          )}
                          {style !== ADAPTIVE && (
                            <button
                              type="button"
                              className={btnGhost}
                              onClick={() =>
                                setSelected(
                                  allConceptsSelected
                                    ? []
                                    : options.concepts.map((c) => c.concept_id),
                                )
                              }
                            >
                              {allConceptsSelected
                                ? t('ui.assessments.clearAll')
                                : t('ui.assessments.selectAll')}
                            </button>
                          )}
                        </div>
                      )}
                      <div
                        className={`grid grid-cols-1 gap-2 sm:grid-cols-2 ${options.concepts.length > 12 ? 'max-h-80 overflow-y-auto overscroll-contain pr-1' : ''}`}
                      >
                        {visibleConcepts.length ? (
                          visibleConcepts.map((c) => {
                            const isSelected = selected.includes(c.concept_id)
                            return (
                              <button
                                key={c.concept_id}
                                type="button"
                                aria-label={c.concept_name}
                                aria-pressed={isSelected}
                                onClick={() => toggleConcept(c.concept_id)}
                                className={`group flex min-h-11 min-w-0 items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 ${isSelected ? 'border-cyan-400/60 bg-cyan-400/10 font-semibold text-ink' : 'border-edge bg-panel text-sub hover:border-cyan-400/40 hover:bg-surface-hover'}`}
                              >
                                <span
                                  aria-hidden="true"
                                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${isSelected ? 'border-cyan-400 bg-cyan-400 text-primary-foreground' : 'border-edge2 text-transparent group-hover:border-cyan-400/60'}`}
                                >
                                  <Icon name="check" className="h-3.5 w-3.5" />
                                </span>
                                <span className="min-w-0 flex-1 break-words leading-snug">
                                  {c.concept_name}
                                </span>
                              </button>
                            )
                          })
                        ) : (
                          <p className="col-span-full rounded-lg border border-dashed border-edge p-5 text-center text-sm text-mute">
                            {t('ui.assessments.noConceptMatch')}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                  {requestedConcepts && selected.length > 0 && (
                    <p
                      role="status"
                      className="mt-3 rounded-lg border border-cyan-400/40 bg-cyan-400/10 p-3 text-sm text-sub"
                    >
                      {t('weakPractice.preselectedNotice')}
                    </p>
                  )}
                  {selectedConcepts.length > 0 && (
                    <section
                      aria-labelledby="selected-concepts-heading"
                      className="mt-4 rounded-xl border border-edge p-4"
                    >
                      <h2
                        id="selected-concepts-heading"
                        className="text-base font-semibold text-ink"
                      >
                        {t('weakPractice.selectedTitle')}
                      </h2>
                      <p className="mt-1 text-sm text-mute">{t('weakPractice.selectedHelp')}</p>
                      <ul className="mt-3 space-y-2">
                        {selectedConcepts.map((concept) => (
                          <li key={concept.concept_id} className="rounded-lg bg-elev/40 p-3">
                            <p className="font-medium text-ink">{concept.concept_name}</p>
                            {concept.clos?.length ? (
                              <ul className="mt-1 space-y-0.5 text-sm text-sub">
                                {concept.clos.map((clo) => (
                                  <li key={clo.clo_id}>
                                    <span className="font-medium">{clo.clo_code}</span> —{' '}
                                    {clo.title}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="mt-1 text-sm text-mute">{t('weakPractice.noClo')}</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </fieldset>
                <fieldset>
                  <legend className="mb-3 text-lg font-semibold">
                    {t('ui.assessments.stepDifficulty')}
                  </legend>
                  <p className="mb-3 text-sm text-sub">
                    {t(
                      style === ADAPTIVE
                        ? 'assessmentStyle.adaptive.difficultyNote'
                        : 'assessmentStyle.fixed.difficultyNote',
                    )}
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    {BANDS.map((value, index) => {
                      const isSelected = bands.includes(value)
                      return (
                        <button
                          type="button"
                          key={value}
                          aria-pressed={isSelected}
                          aria-label={t(`ui.assessments.band.${value}`)}
                          aria-describedby={`band-hint-${value}`}
                          onClick={() => toggleBand(value)}
                          className={`relative flex min-h-24 flex-col justify-between overflow-hidden rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 ${isSelected ? 'border-cyan-400/70 bg-cyan-400/[0.08]' : 'border-edge bg-panel hover:border-cyan-400/45 hover:bg-surface-hover'}`}
                        >
                          <span className="flex w-full items-center justify-between">
                            <span
                              aria-hidden="true"
                              className={`flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold ring-1 ring-inset ${BAND_TONES[value]}`}
                            >
                              {index + 1}
                            </span>
                            <span
                              aria-hidden="true"
                              className={`flex h-5 w-5 items-center justify-center rounded-full border ${isSelected ? 'border-cyan-400 bg-cyan-400 text-primary-foreground' : 'border-edge2 text-transparent'}`}
                            >
                              <Icon name="check" className="h-3 w-3" />
                            </span>
                          </span>
                          <span className="mt-3 block">
                            <span
                              className={`block text-sm font-semibold ${isSelected ? 'text-ink' : 'text-sub'}`}
                            >
                              {t(`ui.assessments.band.${value}`)}
                            </span>
                            <span
                              id={`band-hint-${value}`}
                              className="mt-0.5 block text-xs text-mute"
                            >
                              {t(`ui.assessments.bandHint.${value}`)}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </fieldset>
                <fieldset>
                  <legend className="mb-3 text-lg font-semibold">
                    {t('assessmentStyle.sourceTitle')}
                  </legend>
                  <p role="status" className="rounded-lg border border-edge p-4 text-sm text-sub">
                    {t(
                      style === ADAPTIVE
                        ? 'ui.assessments.aiSourceNote'
                        : 'assessmentStyle.fixed.sourceNote',
                    )}
                  </p>
                </fieldset>
                <fieldset>
                  <legend className="mb-3 text-lg font-semibold">
                    {t('ui.assessments.mixTitle')}
                  </legend>
                  <p className="mb-3 text-sm text-sub">{t('ui.assessments.mixHelp')}</p>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {FIXED_QUESTION_TYPES.map((kind) => (
                      <label key={kind} className="text-sm text-sub">
                        {t(`assessmentStyle.fixed.types.${kind}`)}
                        <input
                          type="number"
                          min="0"
                          max={FIXED_SINGLE_LIMITS[kind]}
                          step="1"
                          aria-label={t(`assessmentStyle.fixed.types.${kind}`)}
                          value={mix[kind] ?? 0}
                          onChange={(e) => updateMix(kind, e.target.value)}
                          className={`${inputCls} mt-1 w-full`}
                        />
                      </label>
                    ))}
                  </div>
                  <p className="mt-3 text-sm text-sub">
                    {t('ui.assessments.mixTotal', { total: fixedMixTotal(mix) })}
                  </p>
                  {style === ADAPTIVE && fixedMixTotal(mix) < 3 && (
                    <p role="alert" className="mt-2 text-sm text-amber-300">
                      {t('ui.assessments.minimumThree')}
                    </p>
                  )}
                  {fixedMix.errors.map((mixError, index) => (
                    <p
                      key={`${mixError.code}-${mixError.kind ?? index}`}
                      role="alert"
                      className="mt-2 text-sm text-amber-300"
                    >
                      {mixErrorText(mixError)}
                    </p>
                  ))}
                </fieldset>
                <p className="text-sm text-sub">
                  {t(
                    style === ADAPTIVE
                      ? 'assessmentStyle.adaptive.startNote'
                      : 'assessmentStyle.fixed.startNote',
                  )}
                </p>
                {error && <ErrorState message={error} />}
                <button type="submit" className={btnPrimary} disabled={busy || !selectionValid}>
                  {busy && <ActionSpinner />}
                  {busy
                    ? t('assessmentStyle.starting')
                    : error
                      ? t('assessmentStyle.retry')
                      : t('assessmentStyle.start')}
                </button>
                {busy && (
                  <p role="status" className="text-sm text-sub">
                    {t('assessmentStyle.starting')}
                  </p>
                )}
              </fieldset>
            </Card>
          </form>
        )}
      </div>
    </>
  )
}
