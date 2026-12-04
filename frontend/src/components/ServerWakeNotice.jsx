import { useEffect, useState } from 'react'
import api, { SERVER_SLOW_EVENT } from '../api'
import { t, useLocale } from '../i18n'

// Explains a cold start of the free demo host instead of a silent spinner.
// Loading the app also sends one cheap ping so the API starts waking up while
// the visitor is still on the landing or sign-in page.
export default function ServerWakeNotice() {
  useLocale()
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const onSlow = (event) => setSlow(Boolean(event.detail))
    window.addEventListener(SERVER_SLOW_EVENT, onSlow)
    api.get('/ping').catch(() => {
      /* The page that needs data shows its own error state. */
    })
    return () => window.removeEventListener(SERVER_SLOW_EVENT, onSlow)
  }, [])
  if (!slow) return null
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
