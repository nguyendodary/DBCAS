import { Link } from 'react-router-dom'
import { t } from '../../i18n'
import { btnGhost } from '../../components/ui'
import { AdminPageHeader } from '../../components/admin'

export default function ReviewHeader({ requests = false, onRefresh, busy = false }) {
  return (
    <div className="space-y-3">
      <AdminPageHeader title={t('supervisor.reviewTitle')}>
        {onRefresh && (
          <button type="button" className={btnGhost} disabled={busy} onClick={onRefresh}>
            {t('dashboard.refresh')}
          </button>
        )}
      </AdminPageHeader>
      <ReviewTabs requests={requests} />
    </div>
  )
}

function ReviewTabs({ requests }) {
  const tab = (active) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      active ? 'bg-accentdim text-ink' : 'text-sub hover:text-ink'
    }`
  return (
    <nav
      aria-label={t('supervisor.queues')}
      className="inline-flex flex-wrap gap-1 rounded-xl border border-edge bg-panel p-1"
    >
      <Link
        className={tab(!requests)}
        aria-current={requests ? undefined : 'page'}
        to="/admin/grading"
      >
        {t('supervisor.queueSubmissions')}
      </Link>
      <Link
        className={tab(requests)}
        aria-current={requests ? 'page' : undefined}
        to="/admin/grading?queue=review-requests"
      >
        {t('ui.grading.requestsTab')}
      </Link>
    </nav>
  )
}
