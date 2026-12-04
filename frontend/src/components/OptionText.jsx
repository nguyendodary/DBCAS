import { t, useLocale } from '../i18n'

// Some bank questions ask which result table a query returns; their options
// are stored as {"columns": [...], "rows": [[...], ...]}. Parse only that exact
// shape so ordinary option text (which may legitimately contain braces) is
// never reinterpreted.
export function parseResultTable(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  let value
  try {
    value = JSON.parse(trimmed)
  } catch {
    return null
  }
  const { columns, rows } = value || {}
  if (!Array.isArray(columns) || !columns.length || !Array.isArray(rows)) return null
  if (!columns.every((column) => typeof column === 'string')) return null
  if (!rows.every((row) => Array.isArray(row) && row.length === columns.length)) return null
  if (rows.some((row) => row.some((cell) => cell !== null && typeof cell === 'object'))) return null
  return { columns, rows }
}

function cellText(cell) {
  if (cell === null) return 'NULL'
  if (cell === '') return "''"
  return String(cell)
}

// Plain-text equivalent for aria-labels and other single-line contexts.
export function optionPlainText(text, separator = '; ') {
  const table = parseResultTable(text)
  if (!table) return text
  const lines = [
    table.columns.join(' | '),
    ...table.rows.map((row) => row.map(cellText).join(' | ')),
  ]
  return lines.join(separator)
}

export default function OptionText({ text }) {
  useLocale()
  const table = parseResultTable(text)
  if (!table) return text
  return (
    <span className="mt-1 block max-w-full overflow-x-auto">
      <table className="min-w-max border-collapse text-xs tabular-nums">
        <caption className="sr-only">{t('exam.resultTable', { count: table.rows.length })}</caption>
        <thead>
          <tr>
            {table.columns.map((column, index) => (
              <th
                key={index}
                scope="col"
                className="border border-edge px-2 py-1 text-left font-semibold"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.length === 0 ? (
            <tr>
              <td colSpan={table.columns.length} className="border border-edge px-2 py-1 italic">
                {t('exam.emptyResult')}
              </td>
            </tr>
          ) : (
            table.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td
                    key={cellIndex}
                    className={`border border-edge px-2 py-1 ${
                      cell === null || cell === '' ? 'italic opacity-70' : ''
                    }`}
                  >
                    {cellText(cell)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </span>
  )
}
