// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import api, { SERVER_SLOW_EVENT, apiMessage } from '../api'
import { resolveMessage } from '../i18n'

const original = api.defaults.adapter

afterEach(() => {
  api.defaults.adapter = original
  vi.useRealTimers()
})

function answer(statuses) {
  const seen = []
  api.defaults.adapter = async (config) => {
    seen.push(config.method)
    const status = statuses.shift()
    const response = { status, data: {}, headers: {}, config, statusText: '' }
    if (status >= 400) {
      const error = new Error(`HTTP ${status}`)
      Object.assign(error, { config, response, isAxiosError: true })
      throw error
    }
    return response
  }
  return seen
}

it.each([502, 503, 504])('retries an idempotent read after HTTP %s', async (status) => {
  vi.useFakeTimers()
  const seen = answer([status, 200])
  const request = api.get('/sessions/history')
  await vi.runAllTimersAsync()
  await expect(request).resolves.toMatchObject({ status: 200 })
  expect(seen).toEqual(['get', 'get'])
})

it('never repeats a write after a busy answer', async () => {
  const seen = answer([503])
  await expect(api.post('/sessions/1/sql-run', {})).rejects.toMatchObject({
    response: { status: 503 },
  })
  expect(seen).toEqual(['post'])
})

function slowNotices() {
  const seen = []
  const listener = (event) => seen.push(event.detail)
  window.addEventListener(SERVER_SLOW_EVENT, listener)
  return { seen, stop: () => window.removeEventListener(SERVER_SLOW_EVENT, listener) }
}

function answerAfter(ms, fail = false) {
  api.defaults.adapter = (config) =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        if (!fail) return resolve({ status: 200, data: {}, headers: {}, config, statusText: '' })
        const error = new Error('Network Error')
        reject(Object.assign(error, { config, code: 'ERR_NETWORK', isAxiosError: true }))
      }, ms),
    )
}

it('explains a slow request as a cold start only when the server has been silent', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
  const notices = slowNotices()
  try {
    answerAfter(8000)
    const first = api.get('/ping')
    await vi.advanceTimersByTimeAsync(8000)
    await first
    expect(notices.seen).toEqual([true, false])
    // Right after an answer the host is awake: a slow AI or SQL call is not a
    // cold start and must not show the banner.
    const second = api.post('/practice/start', {})
    await vi.advanceTimersByTimeAsync(8000)
    await second
    expect(notices.seen).toEqual([true, false])
  } finally {
    notices.stop()
  }
})

it('clears the cold-start notice when the last request fails without an answer', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2031-01-01T00:00:00Z'))
  const notices = slowNotices()
  try {
    answerAfter(8000, true)
    const request = api.post('/auth/login', {})
    const failed = expect(request).rejects.toMatchObject({ code: 'ERR_NETWORK' })
    await vi.advanceTimersByTimeAsync(8000)
    await failed
    expect(notices.seen).toEqual([true, false])
  } finally {
    notices.stop()
  }
})

it('explains gateway 502/504 and timeout errors while starting, and network errors when awake', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2032-01-01T00:00:00Z'))
  expect(resolveMessage(apiMessage({ response: { status: 502 }, isAxiosError: true }))).toContain(
    'demo server is still starting up',
  )
  expect(resolveMessage(apiMessage({ code: 'ECONNABORTED', isAxiosError: true }))).toContain(
    'demo server is still starting up',
  )

  api.defaults.adapter = async (config) => ({
    status: 200,
    data: {},
    headers: {},
    config,
    statusText: '',
  })
  await api.get('/ping')

  expect(resolveMessage(apiMessage({ response: { status: 504 }, isAxiosError: true }))).toContain(
    'Cannot connect to DBCAS',
  )
})
