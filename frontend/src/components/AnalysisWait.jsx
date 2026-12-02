import { useEffect, useState } from 'react'
import { Card } from './ui'
import { t, useLocale, number } from '../i18n'

export const WAIT_TIPS = 8
const TIP_MS = 7000

// Stage order of the real pipeline: answers saved -> automatic MCQ/SQL
// grading -> AI #2 analysis (also scores essays) -> one final score.
function stageIndex(progress) {
  if (!progress) return 2
  if (progress.stage === 'grading') return 1
  if (progress.stage === 'analysis') return 2
  return 3
}

// The bar only moves on real events; inside the running AI step it eases
// toward (never reaches) the next milestone, so it cannot overtake the server.
export function waitPercent(progress, elapsedSeconds) {
  const index = stageIndex(progress)
  if (index === 1) {
    const total = Math.max(1, progress.answers_total)
    return Math.round(10 + 40 * (progress.graded / total))
  }
  if (index === 3) return 95
  const running = !progress || progress.ai_step === 'running'
  const base = running ? 60 : 55
  return Math.round(base + 30 * (1 - Math.exp(-elapsedSeconds / 25)))
}

function clock(seconds) {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

export default function AnalysisWait({ progress, startedAt, children }) {
  useLocale()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000))
  const tip = Math.floor(elapsed / (TIP_MS / 1000)) % WAIT_TIPS
  const current = stageIndex(progress)
  const percent = waitPercent(progress, elapsed)
  const steps = [
    t('ui.evaluation.wait.stepSaved'),
    progress
      ? t('ui.evaluation.wait.stepGrading', {
          graded: number(progress.graded),
          total: number(progress.answers_total),
        })
      : t('ui.evaluation.wait.stepGradingPlain'),
    t('ui.evaluation.wait.stepAnalysis'),
    t('ui.evaluation.wait.stepResult'),
  ]
  return (
    <Card className="space-y-5 p-6">
      <div>
        <h2 className="text-xl font-semibold">{t('ui.evaluation.wait.title')}</h2>
        <p className="mt-1 text-sub">{t('ui.evaluation.wait.body')}</p>
      </div>
      <div
        role="progressbar"
        aria-label={t('ui.evaluation.wait.title')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-elev"
      >
        <div
          className="h-full rounded-full bg-cyan-400 transition-[width] duration-700 ease-out motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      </div>
      <ol className="space-y-2" aria-live="polite">
        {steps.map((label, index) => {
          const done = index < current
          const active = index === current
          return (
            <li
              key={index}
              className={`flex items-center gap-3 text-sm ${done ? 'text-emerald-300' : active ? 'font-semibold text-ink' : 'text-mute'}`}
            >
              <span
                aria-hidden="true"
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border text-xs ${
                  done
                    ? 'border-emerald-400 bg-emerald-400/15'
                    : active
                      ? 'animate-pulse border-cyan-400 motion-reduce:animate-none'
                      : 'border-edge'
                }`}
              >
                {done ? '✓' : index + 1}
              </span>
              <span>
                {label}
                <span className="sr-only">
                  {' '}
                  ·{' '}
                  {done
                    ? t('ui.evaluation.wait.done')
                    : active
                      ? t('ui.evaluation.wait.active')
                      : t('ui.evaluation.wait.next')}
                </span>
              </span>
            </li>
          )
        })}
      </ol>
      <p className="text-xs text-mute tabular-nums">
        {t('ui.evaluation.wait.elapsed', { time: clock(elapsed) })}
      </p>
      <aside className="rounded-xl border border-edge p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-cyan-300">
          {t('ui.evaluation.wait.tipLabel')}
        </p>
        <p key={tip} className="mt-1 text-sm text-sub">
          {t(`ui.evaluation.wait.tip${tip + 1}`)}
        </p>
      </aside>
      {children && <div>{children}</div>}
    </Card>
  )
}
