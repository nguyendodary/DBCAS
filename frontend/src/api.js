import axios from 'axios'
import { i18n, message, resources } from './i18n'

// Shared API client. Vite proxies /api to http://localhost:8000 (vite.config.js),
// so the SPA talks to the backend same-origin in development.
const api = axios.create({ baseURL: '/api/v1', timeout: 60_000 })
const renewal = axios.create({ baseURL: '/api/v1', timeout: 15_000 })
let renewing = null

api.interceptors.request.use(async (config) => {
  config.headers['Accept-Language'] = i18n.language || 'en'
  let token = localStorage.getItem('dbcas_token')
  if (token && config.url !== '/auth/renew') {
    let expires = 0
    let advance = 300000
    try {
      const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
      expires = claims.exp * 1000
      if (claims.iat && claims.exp > claims.iat)
        advance = Math.min(advance, (claims.exp - claims.iat) * 200)
    } catch {
      /* server validates malformed tokens */
    }
    const startsAssessment =
      config.method === 'post' && /^\/assessments\/\d+\/sessions$/.test(config.url)
    if (expires && (expires - Date.now() < advance || startsAssessment)) {
      if (!renewing) {
        const original = token
        const rotate = async () => {
          // Another tab may have renewed while this tab waited for the lock.
          if (localStorage.getItem('dbcas_token') !== original) return
          const refresh = localStorage.getItem('dbcas_refresh_token')
          const r = await (refresh
            ? renewal.post('/auth/refresh', { refresh_token: refresh })
            : renewal.post('/auth/renew', null, {
                headers: { Authorization: `Bearer ${original}` },
              }))
          // A logout or another sign-in during renewal takes precedence.
          if (localStorage.getItem('dbcas_token') === original) {
            localStorage.setItem('dbcas_token', r.data.access_token)
            if (r.data.refresh_token)
              localStorage.setItem('dbcas_refresh_token', r.data.refresh_token)
            window.dispatchEvent(new CustomEvent('dbcas:auth-renewed', { detail: r.data.account }))
          }
        }
        renewing = (
          navigator.locks?.request ? navigator.locks.request('dbcas:auth-renew', rotate) : rotate()
        ).finally(() => {
          renewing = null
        })
      }
      try {
        await renewing
      } catch (err) {
        if (err?.response?.status === 401) {
          if (localStorage.getItem('dbcas_token') === token) {
            localStorage.removeItem('dbcas_token')
            localStorage.removeItem('dbcas_refresh_token')
            if (!window.location.pathname.startsWith('/login')) window.location.assign('/login')
            throw err
          }
        }
        // A transient renewal failure leaves the valid token available.
      }
      token = localStorage.getItem('dbcas_token')
    }
  }
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// The free demo host sleeps after 15 idle minutes; the next request waits
// for a cold start (about 1-2 minutes). A request that is still open after
// SLOW_MS announces it so the UI can explain the wait, and an idempotent read
// that never reached the API (network error, timeout, 502/504 while the
// service boots) is retried instead of failing the page.
export const SERVER_SLOW_EVENT = 'dbcas:server-slow'
const SLOW_MS = 6000
const READ_RETRIES = 2
const RETRY_DELAY_MS = 3000
// The free host sleeps only after 15 idle minutes: a slow request soon after
// an answer is slow work (AI, SQL), not a cold start.
const AWAKE_MS = 10 * 60 * 1000
let openRequests = 0
let slowTimer = null
let slow = false
let lastAnswerAt = 0

function mayBeAsleep() {
  const now = Date.now()
  return !lastAnswerAt || now < lastAnswerAt || now - lastAnswerAt > AWAKE_MS
}

function announceSlow(value) {
  if (slow === value) return
  slow = value
  if (typeof window.dispatchEvent === 'function')
    window.dispatchEvent(new CustomEvent(SERVER_SLOW_EVENT, { detail: value }))
}

function requestStarted(config) {
  // Cold starts on the free demo host take ~1-2 minutes; give auth and OAuth more headroom.
  if (
    config.timeout === 60_000 &&
    /^\/auth\/(login|register|oauth\/(providers|complete))$/.test(config.url || '')
  )
    config.timeout = 90_000
  openRequests += 1
  if (!slowTimer) slowTimer = setTimeout(() => announceSlow(mayBeAsleep()), SLOW_MS)
  return config
}

function requestFinished(reachedServer) {
  openRequests = Math.max(0, openRequests - 1)
  if (reachedServer) {
    lastAnswerAt = Date.now()
    announceSlow(false)
  }
  if (openRequests === 0 || reachedServer) {
    clearTimeout(slowTimer)
    slowTimer = null
  }
}

function retryableRead(error) {
  const status = error?.response?.status
  // 503 is the API's own "busy, retry" answer (database pool or SQL sandbox).
  if (error?.response && ![502, 503, 504].includes(status)) return false
  const config = error?.config
  if (!config || (config.method || 'get') !== 'get' || error.code === 'ERR_CANCELED') return false
  return !config.signal?.aborted && (config.__readRetries || 0) < READ_RETRIES
}

api.interceptors.request.use(requestStarted)

// Authentication failures require a new sign-in. Infrastructure failures
// preserve the token and remain visible/retryable in the current page.
api.interceptors.response.use(
  (response) => {
    requestFinished(true)
    return response
  },
  async (error) => {
    const reached = Boolean(error?.response) && ![502, 504].includes(error.response.status)
    requestFinished(reached)
    if (retryableRead(error)) {
      // A 503 "busy" answer comes from an awake server; only a gateway error
      // without an answer can mean the host is still starting.
      announceSlow(mayBeAsleep())
      const config = { ...error.config, __readRetries: (error.config.__readRetries || 0) + 1 }
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
      return api(config)
    }
    // Nothing is pending any more: the page shows its own error state.
    if (openRequests === 0) announceSlow(false)
    if (
      error?.response?.status === 401 &&
      // The OAuth callback owns its failure route and localized explanation.
      error.config?.url !== '/auth/oauth/complete' &&
      (!error.config?.headers?.Authorization ||
        error.config.headers.Authorization === `Bearer ${localStorage.getItem('dbcas_token')}`) &&
      !window.location.pathname.startsWith('/login')
    ) {
      localStorage.removeItem('dbcas_token')
      localStorage.removeItem('dbcas_refresh_token')
      window.location.assign('/login')
    }
    return Promise.reject(error)
  },
)

// The API always answers { error: { code, message } } on failure.
export function apiMessage(err, fallback) {
  if (err?.uiMessage) return err.uiMessage
  const code = err?.response?.data?.error?.code
  if (typeof code === 'string' && Object.hasOwn(resources.en.translation.errors, code))
    return message(`errors.${code}`)
  const status = err?.response?.status
  if (!code && [502, 504].includes(status))
    return message(mayBeAsleep() ? 'errors.server_starting' : 'errors.network')
  if (!err?.response && err?.code === 'ECONNABORTED' && (err?.isAxiosError ?? true))
    return message(mayBeAsleep() ? 'errors.server_starting' : 'errors.network')
  if (!err?.response && (err?.isAxiosError || err?.code === 'ERR_NETWORK'))
    return message('errors.network')
  // Never echo arbitrary provider/proxy/server exception text to the UI.
  return fallback?.translationKey ? fallback : message('errors.unknown')
}

export default api
