import { t } from './i18n'

// Learner-defined sessions all store one generic snapshot title, whatever the
// mode, so a test was listed as "practice". Show a localized title for the
// session's real kind; titles of named assessments are shown as stored.
// "Luyện tập AI thích ứng" is the snapshot title of a Mode 2 (AI adaptive)
// session; without it here the English interface showed it in Vietnamese.
const GENERIC_TITLES = new Set([
  'Luyện tập tự chọn',
  'Custom practice',
  'Bài kiểm tra tự chọn',
  'Custom test',
  'Luyện tập AI thích ứng',
  'Bài thích ứng tự chọn',
  'Custom adaptive session',
])

export function sessionKind(session, fallback = 'practice') {
  if (!session) return fallback
  if (
    session.runner_mode === 'adaptive' ||
    session.result_kind === 'estimated_ability' ||
    session.assembly_mode === 'ADAPTIVE'
  ) {
    return 'adaptive'
  }
  if (session.purpose === 'TEST' || session.runner_mode === 'fixed') return 'test'
  if (session.purpose === 'PRACTICE') return 'practice'
  return fallback
}

export function isGenericTitle(title) {
  return GENERIC_TITLES.has(String(title || '').trim())
}

export function sessionTitle(session, fallbackKind) {
  const title = session?.assessment_title
  if (!isGenericTitle(title)) return title
  return t(`sessionTitle.${sessionKind(session, fallbackKind)}`)
}
