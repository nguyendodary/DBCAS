import { useMemo } from 'react'
import { t, useLocale } from '../i18n'

// Question prompts are stored as plain text. Case questions keep their parts on
// separate lines (business rule, fixed dataset, query, final question); older
// prompts are a single line. Rendering keeps every character of the stored
// prompt: only whitespace between SQL tokens and between parts changes.

const METADATA_PREFIX =
  /^(?:Nội dung câu hỏi|Question content):[^.]+\.\s*(?:Hiển thị bản dịch[^.]*\.|Shows the approved translation[^.]*\.)\s*/i

// Bank prompts may start with authoring metadata that does not belong in the
// learner's question card.
export function stripPromptMetadata(prompt) {
  return (prompt || '').replace(/\r\n?/g, '\n').trim().replace(METADATA_PREFIX, '')
}

// Single-line prompts keep their earlier presentation.
export function cleanPrompt(prompt) {
  return stripPromptMetadata(prompt).replace(/\s+/g, ' ').trim()
}

export function stripDataset(prompt, schema) {
  let text = cleanPrompt(prompt)
  if (schema) {
    const index = text.indexOf(schema)
    if (index >= 0) text = `${text.slice(0, index)} ${text.slice(index + schema.length)}`
  }
  text = text
    .replace(/(?:Dữ liệu PostgreSQL cố định|Fixed PostgreSQL data)[^:]{0,160}:\s*/i, ' ')
    .replace(/\bCREATE\s+TABLE\b[\s\S]*?;\s*/gi, ' ')
    .replace(/\bINSERT\s+INTO\b[\s\S]*?;\s*/gi, ' ')
  return text.replace(/\s+/g, ' ').trim()
}

export function splitParagraphs(text, maxLength = 280) {
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ỹ0-9"“(])/u).filter(Boolean)
  const paragraphs = []
  let current = ''
  for (const sentence of sentences) {
    const next = current ? `${current} ${sentence}` : sentence
    if (current && (next.length > maxLength || current.split(/(?<=[.!?])/).length >= 2)) {
      paragraphs.push(current)
      current = sentence
    } else current = next
  }
  if (current) paragraphs.push(current)
  return paragraphs.length ? paragraphs : [text]
}

// ---------------------------------------------------------------- SQL layout

// Walk SQL outside string literals, quoted identifiers and comments. The
// callback sees each code character with its parenthesis depth.
function scanSql(sql, onCode) {
  let i = 0
  let depth = 0
  const n = sql.length
  while (i < n) {
    const char = sql[i]
    const next = sql[i + 1]
    if (char === "'" || char === '"') {
      // E'...' strings use backslash escapes; others double the quote.
      const backslash =
        char === "'" && /[eE]/.test(sql[i - 1] || '') && !/[\w$]/.test(sql[i - 2] || '')
      let j = i + 1
      while (j < n) {
        if (backslash && sql[j] === '\\') j += 2
        else if (sql[j] === char && sql[j + 1] === char) j += 2
        else if (sql[j] === char) break
        else j += 1
      }
      onCode({ kind: 'literal', start: i, end: Math.min(j + 1, n), depth })
      i = Math.min(j + 1, n)
      continue
    }
    if (char === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))
      if (tag && !/[\w$]/.test(sql[i - 1] || '')) {
        const close = sql.indexOf(tag[0], i + tag[0].length)
        const end = close < 0 ? n : close + tag[0].length
        onCode({ kind: 'literal', start: i, end, depth })
        i = end
        continue
      }
    }
    if (char === '-' && next === '-') {
      const close = sql.indexOf('\n', i)
      const end = close < 0 ? n : close
      onCode({ kind: 'comment', start: i, end, depth })
      i = end
      continue
    }
    if (char === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2)
      const end = close < 0 ? n : close + 2
      onCode({ kind: 'comment', start: i, end, depth })
      i = end
      continue
    }
    if (char === '(') depth += 1
    onCode({ kind: 'code', start: i, end: i + 1, depth: char === '(' ? depth - 1 : depth, char })
    if (char === ')') depth = Math.max(0, depth - 1)
    i += 1
  }
}

// String literals and quoted identifiers, in order; used by tests to prove
// that layout never changes them.
export function sqlLiterals(sql) {
  const literals = []
  scanSql(sql, (token) => {
    if (token.kind === 'literal') literals.push(sql.slice(token.start, token.end))
  })
  return literals
}

const SELECT_CLAUSES = [
  'FROM',
  'WHERE',
  'GROUP BY',
  'HAVING',
  'WINDOW',
  'ORDER BY',
  'LIMIT',
  'OFFSET',
  'UNION ALL',
  'UNION',
  'EXCEPT',
  'INTERSECT',
]

function keywordAt(sql, index, words) {
  if (/[\w$."]/.test(sql[index - 1] || '')) return null
  const rest = sql.slice(index, index + 12)
  for (const word of words) {
    const pattern = new RegExp('^' + word.replace(' ', '\\s+') + '(?![\\w$])', 'i')
    const match = pattern.exec(rest)
    if (match) return match[0]
  }
  return null
}

function previousWord(text) {
  const match = /([A-Za-z_]+)\s*$/.exec(text)
  return match ? match[1].toUpperCase() : ''
}

// Lay out one single-line SQL text: one statement per line, CREATE TABLE
// columns and INSERT rows one per line, SELECT clauses on their own lines.
// Only whitespace outside literals, identifiers and comments changes.
export function formatSql(sql) {
  if (!sql || sql.includes('\n')) return sql
  let out = ''
  let statement = ''
  let createParen = -1
  let insertValues = false
  let cte = false
  let pos = 0
  const indent = '\n  '
  const newline = (prefix) => {
    out = out.replace(/[ \t]+$/, '') + prefix
  }
  const skipSpaces = (from) => {
    let k = from
    while (k < sql.length && /[ \t]/.test(sql[k])) k += 1
    return k
  }
  const events = []
  scanSql(sql, (token) => events.push(token))
  for (const token of events) {
    if (token.start < pos) continue
    const text = sql.slice(token.start, token.end)
    if (token.kind !== 'code') {
      out += text
      statement += text
      pos = token.end
      continue
    }
    const char = token.char
    const atStatementStart = statement.trim() === ''
    if (atStatementStart && /\s/.test(char)) {
      pos = token.end
      continue
    }
    if (atStatementStart) {
      const head = sql.slice(token.start, token.start + 40).toUpperCase()
      createParen =
        /^CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:TEMP|TEMPORARY|UNLOGGED\s+)?\s*TABLE\b/.test(head)
          ? 0
          : -1
      insertValues = false
      cte = /^WITH\b/.test(head)
      statement = ''
    }
    const kind =
      statement.trimStart().slice(0, 6).toUpperCase() ||
      sql.slice(token.start, token.start + 6).toUpperCase()
    const isQuery = kind.startsWith('SELECT') || kind.startsWith('WITH')
    if (token.depth === 0 && isQuery && !atStatementStart) {
      if (cte) {
        const select = keywordAt(sql, token.start, ['SELECT'])
        if (select && previousWord(statement) !== 'AS') {
          cte = false
          newline('\n')
        }
      } else {
        const clause = keywordAt(sql, token.start, SELECT_CLAUSES)
        if (
          clause &&
          !(clause.toUpperCase().startsWith('FROM') && previousWord(statement) === 'DISTINCT')
        )
          newline('\n')
      }
    }
    if (token.depth === 0 && kind.startsWith('INSERT') && !insertValues) {
      const values = keywordAt(sql, token.start, ['VALUES'])
      if (values) {
        insertValues = true
        out += values
        statement += values
        newline(indent)
        pos = skipSpaces(token.start + values.length)
        continue
      }
    }
    if (char === ')' && createParen === 1 && token.depth === 1) {
      newline('\n')
      createParen = 2
    }
    out += char
    statement += char
    pos = token.end
    if (char === '(' && createParen === 0 && token.depth === 0) {
      createParen = 1
      newline(indent)
      pos = skipSpaces(pos)
    } else if (char === ',' && createParen === 1 && token.depth === 1) {
      newline(indent)
      pos = skipSpaces(pos)
    } else if (char === ',' && token.depth === 0 && (insertValues || cte)) {
      newline(indent)
      pos = skipSpaces(pos)
    } else if (char === ';' && token.depth === 0) {
      statement = ''
      const after = skipSpaces(pos)
      if (after < sql.length) {
        out += '\n'
        pos = after
      }
    }
  }
  return out
}

// ------------------------------------------------------------ prompt blocks

const SQL_START =
  /^(?:CREATE|INSERT|SELECT|WITH|UPDATE|DELETE|ALTER|DROP|BEGIN|COMMIT|ROLLBACK|EXPLAIN|VACUUM|ANALYZE|GRANT|REVOKE|TRUNCATE|COPY|SET|SHOW|CALL|MERGE|LOCK|REINDEX|CLUSTER|REFRESH|START TRANSACTION)\b/
const SQL_SHAPE = /[;(=*]|\b(?:FROM|INTO|TABLE|SET|AS|WHERE|VALUES|INDEX|TRANSACTION|BY|ON)\b/
const SQL_CONTINUE =
  /^(?:\s|\)|FROM\b|WHERE\b|AND\b|OR\b|GROUP\b|ORDER\b|HAVING\b|LIMIT\b|OFFSET\b|JOIN\b|LEFT\b|RIGHT\b|INNER\b|FULL\b|CROSS\b|ON\b|UNION\b|EXCEPT\b|INTERSECT\b|VALUES\b|RETURNING\b|WINDOW\b)/
const LABEL_THEN_SQL = /^(.{2,120}?:)[ \t]+(?=(?:CREATE TABLE|INSERT INTO|SELECT|WITH)\b)/
const LEAD_LABEL = /^([\p{Lu}][\p{L}\p{M} ]{1,30}:)\s/u
const RULE_SPLIT = /(?<=[.!?])\s+(?=(?:Quy tắc|Rules?):\s)/u

function isSqlLine(line) {
  return SQL_START.test(line) && SQL_SHAPE.test(line)
}

function isDataset(code) {
  const statements = code
    .split(/;\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
  return (
    statements.length > 0 &&
    statements.every((part) => /^(?:CREATE\s+TABLE|INSERT\s+INTO)\b/i.test(part))
  )
}

function textBlock(text) {
  const match = LEAD_LABEL.exec(text)
  return match
    ? { type: 'text', lead: match[1], text: text.slice(match[0].length) }
    : { type: 'text', lead: '', text }
}

// Turn a stored prompt into ordered text and SQL blocks. With omitDataset the
// CREATE TABLE/INSERT data (shown separately as table cards) is left out.
export function promptBlocks(
  prompt,
  { omitDataset = false, schema = '', stripMetadata = true } = {},
) {
  const source = stripMetadata
    ? stripPromptMetadata(prompt)
    : (prompt || '').replace(/\r\n?/g, '\n').trim()
  if (!source) return []
  if (!source.includes('\n')) {
    const text = omitDataset ? stripDataset(source, schema) : source.replace(/\s+/g, ' ').trim()
    const parts = omitDataset ? splitParagraphs(text) : [text]
    return parts.map((part) => ({ type: 'text', lead: '', text: part }))
  }
  const lines = []
  for (const raw of source.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) {
      lines.push({ kind: 'blank' })
      continue
    }
    const labelled = LABEL_THEN_SQL.exec(line)
    if (labelled && isSqlLine(line.slice(labelled[0].length))) {
      lines.push({ kind: 'text', text: labelled[1] })
      lines.push({ kind: 'sql', text: line.slice(labelled[0].length) })
    } else lines.push({ kind: isSqlLine(line.trim()) ? 'sql' : 'text', text: line })
  }
  const blocks = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.kind === 'blank') continue
    if (line.kind === 'sql') {
      const code = [line.text]
      while (
        i + 1 < lines.length &&
        (lines[i + 1].kind === 'sql' ||
          (lines[i + 1].kind === 'text' && SQL_CONTINUE.test(lines[i + 1].text)) ||
          (lines[i + 1].kind === 'text' && /[,(]\s*$/.test(code[code.length - 1])))
      ) {
        i += 1
        code.push(lines[i].text)
      }
      const formatted = code.map((part) => formatSql(part)).join('\n')
      const previous = blocks[blocks.length - 1]
      const caption =
        previous &&
        previous.type === 'text' &&
        !previous.lead &&
        previous.text.length <= 100 &&
        /:$/.test(previous.text)
          ? blocks.pop().text
          : ''
      if (omitDataset && isDataset(code.join(' '))) continue
      blocks.push({ type: 'code', caption, code: formatted })
      continue
    }
    for (const part of line.text.trim().split(RULE_SPLIT)) blocks.push(textBlock(part.trim()))
  }
  return blocks
}

export default function QuestionPrompt({
  prompt,
  lang,
  omitDataset = false,
  schema = '',
  stripMetadata = true,
  className = '',
}) {
  useLocale()
  const blocks = useMemo(
    () => promptBlocks(prompt, { omitDataset, schema, stripMetadata }),
    [prompt, omitDataset, schema, stripMetadata],
  )
  return (
    <div className={`question-prompt ${className}`.trim()} lang={lang}>
      {blocks.map((block, index) =>
        block.type === 'code' ? (
          <figure key={index} className="question-prompt-code">
            {block.caption && <figcaption>{block.caption}</figcaption>}
            <pre tabIndex={0} role="region" aria-label={block.caption || t('exam.promptCode')}>
              <code translate="no">{block.code}</code>
            </pre>
          </figure>
        ) : (
          <p key={index}>
            {block.lead && <strong className="question-prompt-lead">{block.lead}</strong>}
            {block.lead && ' '}
            {block.text}
          </p>
        ),
      )}
    </div>
  )
}
