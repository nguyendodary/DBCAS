import { t } from './i18n'

// The backend stores the selection disclosure as a Vietnamese sentence in the
// session snapshot (practice_selection.disclosure). Stored sessions keep that
// text, so the known sentences are mapped to localized messages here; an
// unknown notice is shown as stored.
const KNOWN_NOTICES = {
  'Đã dùng câu dự phòng và mở rộng độ khó hoặc khái niệm để đủ số câu bạn chọn.': 'widenedFallback',
  'Đã mở rộng độ khó hoặc khái niệm để đủ số câu bạn chọn.': 'widened',
  'Đã bổ sung câu hỏi từ mẫu đã kiểm chứng để đủ số câu bạn chọn.': 'template',
  'Đã kết hợp câu SQL đã kiểm chứng từ ngân hàng với câu MCQ/tự luận do AI tạo.': 'bankSql',
  'Đã bổ sung câu hỏi đã kiểm chứng từ ngân hàng để đủ số câu bạn chọn.': 'fallback',
}

export function selectionNoticeText(notice) {
  const key = KNOWN_NOTICES[String(notice || '').trim()]
  return key ? t(`ui.exam.selectionNotice.${key}`) : notice
}
