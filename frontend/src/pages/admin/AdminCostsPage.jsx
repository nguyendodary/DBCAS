import { useMemo, useState } from 'react'
import { dateOnly, number, t, useLocale } from '../../i18n'
import {
  Badge,
  Card,
  CardTitle,
  PageHeader,
  StatTile,
  TableShell,
  btnGhost,
  inputCls,
  selectCls,
  thCls,
} from '../../components/ui'
import { EmptyState } from '../../components/States'
import {
  DEMO_AI_COST_BY_FEATURE,
  DEMO_COST_SAMPLE,
  DEMO_PLAN_DISTRIBUTION,
  DEMO_TRANSACTIONS,
  DEMO_PRO_PRICE_VND,
  DemoTag,
  demoCostTotals,
  formatVnd,
} from '../../demo/freePro'

function change(current, previous) {
  if (!previous) return null
  return Math.round(((current - previous) / previous) * 100)
}

// Costs rising is a warning; revenue or balance rising is good.
function ChangeTag({ value, cost = false }) {
  if (value == null) return null
  const good = cost ? value <= 0 : value >= 0
  return (
    <Badge tone={good ? 'green' : 'amber'}>
      {value >= 0 ? '+' : ''}
      {value}%
    </Badge>
  )
}

// Grouped horizontal bars per month; a visually hidden table carries the
// same numbers for assistive technology.
function MonthlyChart({ rows }) {
  const max = Math.max(...rows.map((row) => Math.max(row.revenue, row.ai + row.hosting)))
  const series = [
    ['revenue', 'bg-cyan-400'],
    ['ai', 'bg-violet-400'],
    ['hosting', 'bg-amber-400'],
  ]
  return (
    <div className="space-y-4 p-5">
      <ul className="flex flex-wrap gap-4 text-xs text-sub" aria-hidden="true">
        {series.map(([key, color]) => (
          <li key={key} className="flex items-center gap-1.5">
            <span className={`h-2.5 w-2.5 rounded-sm ${color}`} />
            {t(`ui.demo.${key === 'ai' ? 'aiCost' : key}`)}
          </li>
        ))}
      </ul>
      <div className="space-y-3" aria-hidden="true">
        {rows.map((row) => (
          <div key={row.month} className="grid grid-cols-[4.5rem_1fr] items-center gap-3">
            <span className="text-xs tabular-nums text-mute">{row.month}</span>
            <div className="space-y-1">
              {series.map(([key, color]) => (
                <div key={key} className="h-2 overflow-hidden rounded-full bg-elev">
                  <div
                    className={`h-full rounded-full ${color}`}
                    style={{ width: `${Math.max(2, Math.round((row[key] / max) * 100))}%` }}
                  />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <table className="sr-only">
        <caption>{t('ui.demo.monthlyTitle')}</caption>
        <thead>
          <tr>
            <th>{t('ui.demo.month')}</th>
            <th>{t('ui.demo.revenue')}</th>
            <th>{t('ui.demo.aiCost')}</th>
            <th>{t('ui.demo.hosting')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.month}>
              <td>{row.month}</td>
              <td>{formatVnd(row.revenue)}</td>
              <td>{formatVnd(row.ai)}</td>
              <td>{formatVnd(row.hosting)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function downloadCsv(rows) {
  const header = 'month,revenue_vnd,ai_cost_vnd,hosting_vnd,balance_vnd'
  const body = rows.map((row) =>
    [row.month, row.revenue, row.ai, row.hosting, row.revenue - row.ai - row.hosting].join(','),
  )
  const blob = new Blob([[header, ...body].join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'dbcas-demo-costs.csv'
  link.click()
  // Revoke after the click has been handled so every browser starts the download.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export default function AdminCostsPage() {
  useLocale()
  const [query, setQuery] = useState('')
  const [month, setMonth] = useState('')
  const { latest, previous, balance, previousBalance } = demoCostTotals()
  const featureTotal = DEMO_AI_COST_BY_FEATURE.reduce((sum, row) => sum + row.cost, 0)
  const accounts = DEMO_PLAN_DISTRIBUTION.free + DEMO_PLAN_DISTRIBUTION.pro
  const transactions = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return DEMO_TRANSACTIONS.filter(
      (row) =>
        (!needle || row.account.includes(needle) || row.id.toLowerCase().includes(needle)) &&
        (!month || row.date.startsWith(month)),
    )
  }, [query, month])
  const months = [...new Set(DEMO_TRANSACTIONS.map((row) => row.date.slice(0, 7)))]

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={t('ui.demo.adminEyebrow')}
        title={t('ui.demo.adminTitle')}
        subtitle={t('ui.demo.adminSubtitle')}
      >
        <div className="flex items-center gap-2">
          <DemoTag />
          <button type="button" className={btnGhost} onClick={() => downloadCsv(DEMO_COST_SAMPLE)}>
            {t('ui.demo.exportCsv')}
          </button>
        </div>
      </PageHeader>

      <p className="rounded-md border border-amber-400/30 bg-amber-400/[0.07] p-3 text-sm text-amber-200">
        {t('ui.demo.adminNotice')}
      </p>

      <section
        aria-label={t('ui.demo.overview')}
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <StatTile
          label={t('ui.demo.revenue')}
          value={formatVnd(latest.revenue)}
          icon="trend"
          hint={latest.month}
          tag={<ChangeTag value={change(latest.revenue, previous?.revenue)} />}
        />
        <StatTile
          label={t('ui.demo.aiCost')}
          value={formatVnd(latest.ai)}
          icon="spark"
          hint={latest.month}
          tag={<ChangeTag cost value={change(latest.ai, previous?.ai)} />}
        />
        <StatTile
          label={t('ui.demo.hosting')}
          value={formatVnd(latest.hosting)}
          icon="database"
          hint={latest.month}
          tag={<ChangeTag cost value={change(latest.hosting, previous?.hosting)} />}
        />
        <StatTile
          label={t('ui.demo.balance')}
          value={formatVnd(balance)}
          icon="chart"
          hint={latest.month}
          tag={<ChangeTag value={change(balance, previousBalance)} />}
        />
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card>
          <CardTitle title={t('ui.demo.monthlyTitle')}>
            <DemoTag />
          </CardTitle>
          <MonthlyChart rows={DEMO_COST_SAMPLE} />
        </Card>

        <div className="space-y-6">
          <Card>
            <CardTitle title={t('ui.demo.aiBreakdownTitle', { month: latest.month })} />
            <ul className="space-y-3 p-5 text-sm">
              {DEMO_AI_COST_BY_FEATURE.map((row) => {
                const share = Math.round((row.cost / featureTotal) * 100)
                return (
                  <li key={row.key}>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-ink">{t(`ui.demo.feature.${row.key}`)}</span>
                      <span className="tabular-nums text-sub">
                        {formatVnd(row.cost)} · {share}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-elev">
                      <div
                        className="h-full rounded-full bg-violet-400"
                        style={{ width: `${share}%` }}
                      />
                    </div>
                    <p className="mt-1 text-xs text-mute">
                      {t('ui.demo.calls', { count: row.calls, value: number(row.calls) })}
                    </p>
                  </li>
                )
              })}
            </ul>
          </Card>

          <Card>
            <CardTitle title={t('ui.demo.plansTitle')} />
            <div className="space-y-3 p-5 text-sm">
              <div className="flex h-3 overflow-hidden rounded-full bg-elev" aria-hidden="true">
                <div
                  className="bg-slate-400"
                  style={{ width: `${(DEMO_PLAN_DISTRIBUTION.free / accounts) * 100}%` }}
                />
                <div
                  className="bg-violet-400"
                  style={{ width: `${(DEMO_PLAN_DISTRIBUTION.pro / accounts) * 100}%` }}
                />
              </div>
              <dl className="grid grid-cols-3 gap-3">
                <div>
                  <dt className="text-xs text-mute">{t('ui.demo.accounts')}</dt>
                  <dd className="text-lg font-semibold tabular-nums text-ink">{accounts}</dd>
                </div>
                <div>
                  <dt className="flex items-center gap-1.5 text-xs text-mute">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-slate-400" />
                    Free
                  </dt>
                  <dd className="text-lg font-semibold tabular-nums text-ink">
                    {DEMO_PLAN_DISTRIBUTION.free}
                  </dd>
                </div>
                <div>
                  <dt className="flex items-center gap-1.5 text-xs text-mute">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-violet-400" />
                    Pro
                  </dt>
                  <dd className="text-lg font-semibold tabular-nums text-ink">
                    {DEMO_PLAN_DISTRIBUTION.pro}
                  </dd>
                </div>
              </dl>
            </div>
          </Card>
        </div>
      </div>

      <Card className="overflow-hidden">
        <CardTitle title={t('ui.demo.ordersTitle')}>
          <DemoTag />
        </CardTitle>
        <div className="flex flex-wrap gap-3 border-b border-edge/70 p-4">
          <label className="min-w-56 flex-1">
            <span className="sr-only">{t('ui.demo.searchOrders')}</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('ui.demo.searchOrders')}
              className={inputCls}
            />
          </label>
          <label>
            <span className="sr-only">{t('ui.demo.filterMonth')}</span>
            <select value={month} onChange={(e) => setMonth(e.target.value)} className={selectCls}>
              <option value="">{t('ui.demo.allMonths')}</option>
              {months.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        </div>
        {transactions.length === 0 ? (
          <div className="p-5">
            <EmptyState title={t('ui.demo.noOrders')} />
          </div>
        ) : (
          <TableShell>
            <thead>
              <tr>
                <th className={`${thCls} px-4 py-2.5`}>{t('ui.demo.orderId')}</th>
                <th className={`${thCls} px-4 py-2.5`}>{t('ui.demo.date')}</th>
                <th className={`${thCls} px-4 py-2.5`}>{t('ui.demo.account')}</th>
                <th className={`${thCls} px-4 py-2.5`}>{t('ui.demo.plan')}</th>
                <th className={`${thCls} px-4 py-2.5 text-right`}>{t('ui.demo.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {transactions.map((row) => (
                <tr key={row.id} className="border-b border-edge/60 last:border-0">
                  <td className="px-4 py-2.5 font-mono text-xs text-sub">{row.id}</td>
                  <td className="px-4 py-2.5 text-sub">{dateOnly(row.date)}</td>
                  <td className="px-4 py-2.5 text-ink">{row.account}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone="violet">Pro</Badge>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-ink">
                    {formatVnd(DEMO_PRO_PRICE_VND)}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Card>
    </div>
  )
}
