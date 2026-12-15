import { useEffect, useState } from 'react'
import api, { SERVER_SLOW_EVENT } from '../api'
import { t, useLocale } from '../i18n'

const WAKE_RETRY_MS = 4000
const MAX_WAKE_ATTEMPTS = 35
export const SERVER_AWAKE_EVENT = 'dbcas:server-awake'

function isColdStartError(err) {
  const status = err?.response?.status
  return !err?.response || status === 502 || status === 504
}

// Explains a cold start of the free demo host instead of a silent spinner.
// Loading the app also sends a lightweight ping so the API starts waking up
// while the visitor is still on the landing or sign-in page, and keeps the
// banner visible until the host answers.
export default function ServerWakeNotice() {
  useLocale()
  const [slow, setSlow] = useState(false)
  const [waking, setWaking] = useState(false)
  useEffect(() => {
    let cancelled = false
    let timerId = null
    let failed = false
    const onSlow = (event) => setSlow(Boolean(event.detail))
    window.addEventListener(SERVER_SLOW_EVENT, onSlow)
    const wakePing = (attempt = 0) => {
      api
        .get('/ping')
        .then(() => {
          if (!cancelled && failed) {
            setWaking(false)
            if (typeof window.dispatchEvent === 'function')
              window.dispatchEvent(new CustomEvent(SERVER_AWAKE_EVENT))
          }
        })
        .catch((err) => {
          if (cancelled) return
          if (isColdStartError(err) && attempt < MAX_WAKE_ATTEMPTS) {
            failed = true
            setWaking(true)
            timerId = setTimeout(() => wakePing(attempt + 1), WAKE_RETRY_MS)
          } else if (failed) {
            setWaking(false)
          }
        })
    }
    wakePing()
    return () => {
      cancelled = true
      clearTimeout(timerId)
      window.removeEventListener(SERVER_SLOW_EVENT, onSlow)
    }
  }, [])
  if (!slow && !waking) return null
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-0 z-[60] flex justify-center px-3 pt-3 motion-safe:animate-pulse"
    >
      <p className="max-w-xl rounded-xl border border-amber-400/60 bg-panel px-4 py-2 text-center text-sm text-ink shadow-lg">
        <strong className="font-semibold">{t('ui.wake.title')}</strong>{' '}
        <span className="text-sub">{t('ui.wake.body')}</span>
      </p>
    </div>
  )
}
