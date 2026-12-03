// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import api from '../api'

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
