import { BarElement, CategoryScale, Chart as ChartJS, Legend, LinearScale, Tooltip } from 'chart.js'
import { Bar } from 'react-chartjs-2'
import { Card } from './ui'
import { useChartTheme } from './CompetencyCharts'
import { useLocale } from '../i18n'

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip, Legend)

const TASK_LABELS = {
  ai_practice: { vi: 'Luyện tập AI', en: 'Adaptive AI practice' },
  attempt_evaluation: { vi: 'Chấm & phân tích bài', en: 'Attempt evaluation' },
  two_ai_analysis: { vi: 'Phân tích AI 2 bước', en: 'Two-stage AI analysis' },
  essay_score: { vi: 'Chấm tự luận', en: 'Essay scoring' },
  practice_generation: { vi: 'Sinh đề luyện tập', en: 'Practice generation' },
  gen_question: { vi: 'Tạo câu hỏi đề xuất', en: 'Question generation' },
  gen_document_question: { vi: 'Sinh câu hỏi tài liệu', en: 'Document generation' },
  question_translation_draft: { vi: 'Dịch câu hỏi', en: 'Question translation' },
  gap_explain: { vi: 'Giải thích lỗ hổng', en: 'Skill gap explanation' },
  clo_map: { vi: 'Ánh xạ CLO', en: 'CLO mapping' },
  tag: { vi: 'Gắn thẻ khái niệm', en: 'Concept tagging' },
  question_clo_tag: { vi: 'Gắn thẻ CLO câu hỏi', en: 'Question CLO tagging' },
}

function taskLabel(taskType, locale) {
  const entry = TASK_LABELS[taskType]
  if (entry) return entry[locale === 'en' ? 'en' : 'vi']
  return taskType
}

function formatMoney(value, locale, currency = 'VND') {
  const amount = Number(value)
  if (!Number.isFinite(amount)) return '—'
  return new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'vi-VN', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'VND' ? 0 : 6,
  }).format(amount)
}

function formatDay(isoDate) {
  const [, month, day] = String(isoDate).split('-')
  return day && month ? `${day}/${month}` : isoDate
}

export function CostCharts({ daily = [], byTask = [], currency = 'VND' }) {
  const { locale } = useLocale()
  const isEn = locale === 'en'
  const theme = useChartTheme()
  const numFmt = new Intl.NumberFormat(isEn ? 'en-US' : 'vi-VN')

  const dailyData = {
    labels: daily.map((row) => formatDay(row.date)),
    datasets: [
      {
        label: isEn ? 'Revenue' : 'Doanh thu',
        data: daily.map((row) => Number(row.revenue || 0)),
        backgroundColor: theme.barColors[2],
        hoverBackgroundColor: theme.barHoverColors[2],
        borderRadius: 6,
        minBarLength: 4,
      },
      {
        label: isEn ? 'AI cost' : 'Chi phí AI',
        data: daily.map((row) => Number(row.ai_cost || 0)),
        backgroundColor: theme.barColors[1],
        hoverBackgroundColor: theme.barHoverColors[1],
        borderRadius: 6,
        minBarLength: 4,
      },
    ],
  }

  const dailyOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: theme.legend,
      tooltip: {
        ...theme.tooltipOptions,
        callbacks: {
          label: (ctx) => {
            const row = daily[ctx.dataIndex]
            const moneyText = formatMoney(ctx.parsed.y, locale, currency)
            if (ctx.datasetIndex === 1 && row) {
              return isEn
                ? `${ctx.dataset.label}: ${moneyText} (${numFmt.format(row.ai_calls)} calls)`
                : `${ctx.dataset.label}: ${moneyText} (${numFmt.format(row.ai_calls)} lượt)`
            }
            return `${ctx.dataset.label}: ${moneyText}`
          },
        },
      },
    },
    scales: {
      x: theme.xScale,
      y: {
        min: 0,
        beginAtZero: true,
        grid: theme.yScale.grid,
        border: theme.yScale.border,
        ticks: {
          color: theme.muted,
          padding: 8,
          callback: (value) => formatMoney(value, locale, currency),
        },
      },
    },
  }

  const taskData = {
    labels: byTask.map((row) => taskLabel(row.task_type, locale)),
    datasets: [
      {
        label: isEn ? 'AI cost' : 'Chi phí AI',
        data: byTask.map((row) => Number(row.ai_cost || 0)),
        backgroundColor: theme.barColors[0],
        hoverBackgroundColor: theme.barHoverColors[0],
        borderRadius: 6,
        minBarLength: 4,
      },
    ],
  }

  const taskOptions = {
    indexAxis: 'y',
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        ...theme.tooltipOptions,
        callbacks: {
          label: (ctx) => {
            const row = byTask[ctx.dataIndex]
            const moneyText = formatMoney(ctx.parsed.x, locale, currency)
            if (!row) return moneyText
            const tokens = numFmt.format(
              Number(row.prompt_tokens || 0) + Number(row.completion_tokens || 0),
            )
            return isEn
              ? `${moneyText} · ${numFmt.format(row.calls)} calls · ${tokens} tokens ($${row.ai_cost_usd})`
              : `${moneyText} · ${numFmt.format(row.calls)} lượt · ${tokens} token ($${row.ai_cost_usd})`
          },
        },
      },
    },
    scales: {
      x: {
        min: 0,
        beginAtZero: true,
        grid: theme.yScale.grid,
        border: theme.xScale.border,
        ticks: {
          color: theme.muted,
          padding: 8,
          callback: (value) => formatMoney(value, locale, currency),
        },
      },
      y: {
        ticks: { color: theme.label, padding: 8 },
        grid: { display: false },
        border: theme.yScale.border,
      },
    },
  }

  return (
    <section
      className="grid gap-4 lg:grid-cols-2"
      aria-label={isEn ? 'Cost and revenue charts' : 'Biểu đồ chi phí và doanh thu'}
    >
      <Card className="min-w-0 p-5">
        <h2 className="text-base font-semibold text-ink">
          {isEn ? 'Daily AI cost & revenue' : 'Chi phí AI & doanh thu theo ngày'}
        </h2>
        <p className="mt-1 text-xs text-mute">
          {isEn
            ? 'Grouped by Vietnam calendar date (Asia/Ho_Chi_Minh).'
            : 'Thống kê theo từng ngày trong tháng (giờ Việt Nam).'}
        </p>
        {daily.length ? (
          <div className="relative mt-4 h-60">
            <Bar
              className="chart-canvas"
              role="img"
              aria-label={
                isEn
                  ? 'Daily AI cost and revenue chart'
                  : 'Biểu đồ chi phí AI và doanh thu theo ngày'
              }
              data={dailyData}
              options={dailyOptions}
            />
          </div>
        ) : (
          <p className="mt-6 text-sm text-sub">
            {isEn
              ? 'No cost or revenue records for this month.'
              : 'Chưa có dữ liệu thu chi trong tháng này.'}
          </p>
        )}
      </Card>

      <Card className="min-w-0 p-5">
        <h2 className="text-base font-semibold text-ink">
          {isEn ? 'AI cost by task' : 'Cơ cấu chi phí AI theo loại tác vụ'}
        </h2>
        <p className="mt-1 text-xs text-mute">
          {isEn
            ? 'Computed from recorded provider charges and token usage.'
            : 'Tính từ chi phí provider và số lượng token thực tế theo tác vụ.'}
        </p>
        {byTask.length ? (
          <div className="relative mt-4 h-60">
            <Bar
              className="chart-canvas"
              role="img"
              aria-label={isEn ? 'AI cost by task chart' : 'Biểu đồ chi phí AI theo loại tác vụ'}
              data={taskData}
              options={taskOptions}
            />
          </div>
        ) : (
          <p className="mt-6 text-sm text-sub">
            {isEn ? 'No AI calls recorded for this month.' : 'Chưa có lượt gọi AI trong tháng này.'}
          </p>
        )}
      </Card>
    </section>
  )
}
