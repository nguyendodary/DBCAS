import { act } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import { setLocale } from '../i18n'
import { selectionNoticeText } from '../selectionNotice'

beforeEach(async () => {
  await act(() => setLocale('en'))
})

it('shows the stored Vietnamese selection notices in the interface language', () => {
  expect(
    selectionNoticeText('Đã bổ sung câu hỏi đã kiểm chứng từ ngân hàng để đủ số câu bạn chọn.'),
  ).toBe('Validated questions from the bank were added to reach the number of questions you chose.')
  expect(selectionNoticeText('Đã mở rộng độ khó hoặc khái niệm để đủ số câu bạn chọn.')).toBe(
    'The difficulty or concepts were widened to reach the number of questions you chose.',
  )
})

it('keeps the Vietnamese text in the Vietnamese interface and unknown notices as stored', async () => {
  await act(() => setLocale('vi'))
  const stored = 'Đã bổ sung câu hỏi từ mẫu đã kiểm chứng để đủ số câu bạn chọn.'
  expect(selectionNoticeText(stored)).toBe(stored)
  expect(selectionNoticeText('Some other notice')).toBe('Some other notice')
})
