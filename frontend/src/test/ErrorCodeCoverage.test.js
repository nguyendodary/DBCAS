// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import en from '../i18n/en.json'

const BACKEND = join(__dirname, '..', '..', '..', 'backend', 'app')

function pythonFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__pycache__' ? [] : pythonFiles(path)
    return entry.name.endsWith('.py') ? [path] : []
  })
}

// apiMessage() shows "unknown error" for any code without errors.<code>, so
// every literal AppError code the API can return needs a translation.
it('translates every error code the backend raises', () => {
  const codes = new Set()
  for (const file of pythonFiles(BACKEND)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/AppError\(\s*\d{3},\s*"([a-z0-9_]+)"/g))
      codes.add(match[1])
    // The SQL run re-raises a SandboxError as AppError(503, exc.code, ...).
    for (const match of source.matchAll(/SandboxError\(\s*"([a-z0-9_]+)"/g)) codes.add(match[1])
  }
  expect(codes.size).toBeGreaterThan(100)
  const missing = [...codes].filter((code) => !Object.hasOwn(en.errors, code)).sort()
  expect(missing).toEqual([])
})
