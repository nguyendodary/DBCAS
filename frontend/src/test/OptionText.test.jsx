import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import OptionText, { optionPlainText, parseResultTable } from '../components/OptionText'
import { sessionTitle, sessionKind, isGenericTitle } from '../sessionTitle'

const table = '{"columns":["id","grp","value"],"rows":[[1,"A","ALPHA"],[5,"A",""],[6,"A",null]]}'

describe('OptionText', () => {
  it('renders a result-table option as a table with explicit NULL and empty values', () => {
    render(<OptionText text={table} />)
    const grid = screen.getByRole('table')
    expect(
      within(grid)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['id', 'grp', 'value'])
    const rows = within(grid).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(3)
    expect(
      within(rows[0])
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['1', 'A', 'ALPHA'])
    expect(within(rows[1]).getAllByRole('cell')[2].textContent).toBe("''")
    expect(within(rows[2]).getAllByRole('cell')[2].textContent).toBe('NULL')
    expect(screen.queryByText(/"columns"/)).toBeNull()
  })

  it('keeps ordinary option text, including text with braces, unchanged', () => {
    const { container, rerender } = render(<OptionText text="WHERE" />)
    expect(container.textContent).toBe('WHERE')
    expect(screen.queryByRole('table')).toBeNull()
    rerender(<OptionText text='{"note": "not a result table"}' />)
    expect(container.textContent).toBe('{"note": "not a result table"}')
    rerender(<OptionText text='{"columns":["a","b"],"rows":[[1]]}' />)
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows an empty result table explicitly', () => {
    render(<OptionText text='{"columns":["id"],"rows":[]}' />)
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByText(/không có dòng nào|no rows/)).toBeInTheDocument()
  })

  it('gives a readable plain-text form for labels', () => {
    expect(optionPlainText(table)).toBe("id | grp | value; 1 | A | ALPHA; 5 | A | ''; 6 | A | NULL")
    expect(optionPlainText('WHERE')).toBe('WHERE')
    expect(parseResultTable('{bad json')).toBeNull()
  })
})

describe('sessionTitle', () => {
  it('names a learner-defined session by its real kind', () => {
    expect(isGenericTitle('Luyện tập tự chọn')).toBe(true)
    expect(sessionKind({ purpose: 'TEST' })).toBe('test')
    expect(sessionKind({ runner_mode: 'fixed' })).toBe('test')
    expect(sessionKind({ purpose: 'PRACTICE', runner_mode: 'adaptive' })).toBe('adaptive')
    expect(sessionKind({ purpose: 'PRACTICE' })).toBe('practice')
    const test = sessionTitle({ assessment_title: 'Luyện tập tự chọn', purpose: 'TEST' })
    const practice = sessionTitle({ assessment_title: 'Luyện tập tự chọn', purpose: 'PRACTICE' })
    expect(test).not.toBe(practice)
    expect(test).toMatch(/kiểm tra|test/i)
  })

  it('localizes the stored title of a Mode 2 AI adaptive session', () => {
    const stored = 'Luyện tập AI thích ứng'
    expect(isGenericTitle(stored)).toBe(true)
    const adaptive = {
      assessment_title: stored,
      purpose: 'TEST',
      runner_mode: 'ai_adaptive',
      result_kind: 'estimated_ability',
    }
    expect(sessionKind(adaptive)).toBe('adaptive')
    expect(sessionTitle(adaptive)).not.toBe(stored)
    expect(sessionTitle(adaptive)).toMatch(/adaptive|thích ứng/i)
  })

  it('keeps the stored title of a named assessment', () => {
    expect(sessionTitle({ assessment_title: 'Midterm SQL', purpose: 'TEST' })).toBe('Midterm SQL')
    expect(sessionTitle({ assessment_title: 'Luyện tập tự chọn' }, 'test')).toMatch(
      /kiểm tra|test/i,
    )
  })
})
