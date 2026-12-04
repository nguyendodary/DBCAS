import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import QuestionPrompt, {
  cleanPrompt,
  formatSql,
  promptBlocks,
  sqlLiterals,
} from '../components/QuestionPrompt'

// Stored prompts from the local demo bank (case questions keep their parts on
// separate lines). The first one is the Unicode/special-character variant.
const CASE_PROMPT =
  "Yêu cầu nghiệp vụ: phát hiện danh sách dấu phẩy trong thuộc tính mà miền chỉ cho một nhãn không có dấu phẩy. Quy tắc: Với miền nhãn nguyên tố đã nêu, mã hóa nhiều nhãn bằng dấu phẩy vi phạm yêu cầu; kiểu array không tự quyết định chuẩn hóa cho mọi miền.\nDữ liệu PostgreSQL cố định (Unicode và định danh cần trích dẫn):\nCREATE TABLE cases(id integer PRIMARY KEY,grp text,n numeric,b numeric,txt text,flag boolean,doc jsonb,arr integer[],day date); INSERT INTO cases VALUES (1,'A',31.25,2,'Đà Nẵng',NULL,'{\"score\": 31.25, \"nullable\": true}','{-1,0}','2024-12-30'),(2,'A',9.95,0,'a\"b',NULL,'{\"nullable\": false}','{0,-1}','2024-12-31'),(3,'A',NULL,NULL,'An',false,'{\"score\": null}','{1,-2}','2025-01-01'),(4,'B',20,3,'a_b',true,'{\"score\": 20, \"nullable\": false}','{}','2025-02-28'),(5,'B',19.99,5,'a%b',NULL,'{\"nullable\": false}',NULL,'2025-03-01'),(6,'B',0,2,NULL,false,'{\"score\": null}','{3,NULL}',NULL);\nTruy vấn dưới đây trả bảng kết quả nào?\nSELECT id,grp,(position(',' IN txt)>0)::text AS value FROM cases c ORDER BY id\nChọn toàn bộ bảng đúng, kể cả NULL và số lần lặp."
const WHITESPACE_PROMPT =
  "Yêu cầu nghiệp vụ: phát hiện danh sách dấu phẩy trong thuộc tính mà miền chỉ cho một nhãn không có dấu phẩy. Quy tắc: Với miền nhãn nguyên tố đã nêu, mã hóa nhiều nhãn bằng dấu phẩy vi phạm yêu cầu; kiểu array không tự quyết định chuẩn hóa cho mọi miền.\nDữ liệu PostgreSQL cố định (làm tròn âm và khoảng trắng):\nCREATE TABLE cases(id integer PRIMARY KEY,grp text,n numeric,b numeric,txt text,flag boolean,doc jsonb,arr integer[],day date); INSERT INTO cases VALUES (1,'A',-1.5,2,' Alice ',false,'{\"score\": -1.5, \"nullable\": true}','{}','2000-02-28'),(2,'A',-2.5,0,'alice',NULL,'{\"nullable\": false}','{1}','2000-02-29'),(3,'A',1.5,NULL,'rates',true,'{\"score\": null}','{1,2}','2000-03-01'),(4,'A',2.5,3,' rated ',false,'{\"score\": 2.5, \"nullable\": false}','{NULL,3}',NULL),(5,'A',NULL,5,NULL,NULL,'{\"nullable\": false}',NULL,'2000-12-31'),(6,'B',20,2,'a',true,'{\"score\": null}','{4,NULL}','2001-01-01');\nPhân tích truy vấn:\nSELECT id,grp,(position(',' IN txt)>0)::text AS value FROM cases c ORDER BY id\nGiải thích quy tắc, lần lượt bước tính, đưa toàn bộ kết quả và phân tích NULL/giá trị biên. Đối chiếu thêm dữ liệu biên sau:\nCREATE TABLE cases(id integer PRIMARY KEY,grp text,n numeric,b numeric,txt text,flag boolean,doc jsonb,arr integer[],day date); INSERT INTO cases VALUES (6,'A',20,2,'a',true,'{\"score\": null}','{4,NULL}','2001-01-01'),(3,'A',NULL,NULL,'rates',true,'{\"score\": null}','{1,2}','2000-03-01'),(1,'A',-1.5,2,' Alice ',false,'{\"score\": -1.5, \"nullable\": true}','{}','2000-02-28');\nNêu giới hạn mô hình nếu bài dùng snapshot."

const nonSpace = (text) => text.replace(/\s+/g, '')
const blockText = (blocks) =>
  blocks
    .map((block) => (block.caption || '') + (block.lead || '') + (block.code || block.text))
    .join('')

describe('promptBlocks', () => {
  it('splits a case prompt into rule, dataset, query and final question', () => {
    const blocks = promptBlocks(CASE_PROMPT)
    expect(blocks.map((block) => block.type)).toEqual([
      'text',
      'text',
      'code',
      'text',
      'code',
      'text',
    ])
    expect(blocks[0].lead).toBe('Yêu cầu nghiệp vụ:')
    expect(blocks[1].lead).toBe('Quy tắc:')
    expect(blocks[2].caption).toBe(
      'Dữ liệu PostgreSQL cố định (Unicode và định danh cần trích dẫn):',
    )
    expect(blocks[2].code.split('\n')[0]).toBe('CREATE TABLE cases(')
    expect(blocks[2].code).toContain('\nINSERT INTO cases VALUES\n  (1,')
    expect(blocks[3].text).toBe('Truy vấn dưới đây trả bảng kết quả nào?')
    expect(blocks[4].code).toBe(
      "SELECT id,grp,(position(',' IN txt)>0)::text AS value\nFROM cases c\nORDER BY id",
    )
    expect(blocks[5].text).toBe('Chọn toàn bộ bảng đúng, kể cả NULL và số lần lặp.')
  })

  it('keeps every non-space character in order', () => {
    for (const prompt of [CASE_PROMPT, WHITESPACE_PROMPT]) {
      expect(nonSpace(blockText(promptBlocks(prompt)))).toBe(nonSpace(prompt))
    }
  })

  it('never changes string literals, quoted identifiers, JSON or arrays', () => {
    for (const prompt of [CASE_PROMPT, WHITESPACE_PROMPT]) {
      const sourceLines = prompt.split('\n').filter((line) => /^(CREATE|SELECT|WITH)\b/.test(line))
      const literals = sourceLines.flatMap((line) => sqlLiterals(line))
      const codeBlocks = promptBlocks(prompt).filter((block) => block.type === 'code')
      expect(codeBlocks.flatMap((block) => sqlLiterals(block.code))).toEqual(literals)
    }
    const data = promptBlocks(CASE_PROMPT)[2].code
    for (const literal of [
      "'Đà Nẵng'",
      "'a\"b'",
      "'a_b'",
      "'a%b'",
      '\'{"score": 31.25, "nullable": true}\'',
      "'{-1,0}'",
      "'{}'",
    ])
      expect(data).toContain(literal)
    const spaced = promptBlocks(WHITESPACE_PROMPT).find((block) => block.type === 'code').code
    expect(spaced).toContain("' Alice '")
    expect(spaced).toContain("' rated '")
  })

  it('leaves the dataset to the schema cards for SQL questions', () => {
    const blocks = promptBlocks(CASE_PROMPT, { omitDataset: true })
    expect(blocks.some((block) => block.type === 'code' && /CREATE TABLE/.test(block.code))).toBe(
      false,
    )
    expect(
      blocks.some((block) => /Dữ liệu PostgreSQL cố định/.test(block.caption || block.text)),
    ).toBe(false)
    expect(blocks.find((block) => block.type === 'code').code).toMatch(/^SELECT id,grp/)
  })

  it('renders single-line prompts as before', () => {
    const prompt =
      'A column was created with CREATE TABLE t ("Total" numeric). Why does SELECT total FROM t fail?'
    expect(promptBlocks(prompt)).toEqual([{ type: 'text', lead: '', text: cleanPrompt(prompt) }])
  })
})

describe('formatSql', () => {
  it('only breaks lines outside literals and parentheses', () => {
    expect(
      formatSql(
        "SELECT 'a FROM b' AS x, f(y ORDER BY z) FROM t WHERE a IS DISTINCT FROM b ORDER BY 1",
      ),
    ).toBe(
      "SELECT 'a FROM b' AS x, f(y ORDER BY z)\nFROM t\nWHERE a IS DISTINCT FROM b\nORDER BY 1",
    )
    expect(
      formatSql(
        "CREATE TABLE t(a numeric(10,2),b text); INSERT INTO t VALUES (1.5,'x, y'),(2,NULL);",
      ),
    ).toBe(
      "CREATE TABLE t(\n  a numeric(10,2),\n  b text\n);\nINSERT INTO t VALUES\n  (1.5,'x, y'),\n  (2,NULL);",
    )
  })

  it('leaves SQL that already has line breaks unchanged', () => {
    const authored = 'SELECT a\n  FROM t'
    expect(formatSql(authored)).toBe(authored)
  })
})

describe('QuestionPrompt', () => {
  it('shows SQL as scrollable monospace blocks with the exact characters', () => {
    const { container } = render(<QuestionPrompt prompt={CASE_PROMPT} lang="vi" />)
    const blocks = container.querySelectorAll('pre')
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toHaveAttribute('tabindex', '0')
    expect(blocks[0].textContent).toBe(promptBlocks(CASE_PROMPT)[2].code)
    expect(blocks[0].textContent).toContain("'Đà Nẵng'")
    expect(screen.getByText('Truy vấn dưới đây trả bảng kết quả nào?')).toBeInTheDocument()
    expect(container.firstChild).toHaveAttribute('lang', 'vi')
  })
})
