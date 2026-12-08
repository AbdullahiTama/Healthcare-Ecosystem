// The dashboard shows only what get_dashboard_summary actually counted. Each metric is read on its own on the server,
// so one failed source shows "Unavailable" on its own card and never a 0. Metrics outside the admin's role are not
// sent, so their cards do not appear. Every card opens the section that holds the work. When any figure could not be
// read, a notice above the cards says how many, so a partly failed refresh is never mistaken for a quiet day.
//
// "Last 7 days" counts rows created in that window; no earlier period is stored, so no growth rate is shown. Recent
// activity comes from the real audit log and only for roles with the audit_log permission (the server checks it too).
import { createElement } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { Card, ErrorState, Loading, StatCard } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, Notice, timeAgo, RefreshButton } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { useAdminQuery, describeQueryError } from '../hooks/useAdminQuery.js'
import { DASHBOARD_GROUPS, METRICS, attentionItems, unavailableMetrics } from '../lib/dashboardMetrics.js'
import RecentAdminActivity from '../components/RecentAdminActivity.jsx'
import { findNavItem } from '../navigation.js'

const SUMMARY_OPTIONS = { refetchInterval: 60_000, staleTime: 30_000 }

const GROUP_NOTES = {
  recent: 'Added in the last 7 days and still on CareFind. Earlier periods are not stored, so no change is shown.',
}

function MetricCard({ metricKey, metric, onOpenSection, canOpen }) {
  const def = METRICS[metricKey]
  const nav = findNavItem(def.section)
  const icon = nav?.icon ? createElement(nav.icon, { 'aria-hidden': true }) : null
  const unavailable = Boolean(metric.error)
  const value = unavailable ? 'Unavailable' : metric.value.toLocaleString()
  const needsAction = def.attention && !unavailable && metric.value > 0
  return (
    <StatCard
      icon={icon}
      label={def.label}
      value={value}
      tone={unavailable ? undefined : needsAction ? (def.tone || 'warning') : undefined}
      sub={unavailable ? 'This count could not be read. Use Refresh to try again.' : nav && canOpen ? `Go to ${nav.label}` : undefined}
      onClick={canOpen ? () => onOpenSection(def.section) : undefined}
    />
  )
}

export default function DashboardSection({ onOpenSection }) {
  const { admin, can } = useAdmin()
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('get_dashboard_summary', {}, SUMMARY_OPTIONS)
  const metrics = data?.metrics || {}
  const attention = attentionItems(metrics)
  const attentionKeys = DASHBOARD_GROUPS.find((g) => g.id === 'attention').metrics.filter((k) => metrics[k])
  const allClear = attentionKeys.length > 0 && attention.length === 0 && !attentionKeys.some((k) => metrics[k].error)
  const firstName = (admin?.full_name || '').split(' ')[0]
  const unavailable = unavailableMetrics(metrics)
  const showActivity = can('audit_log')

  return (
    <div>
      <AdminPageHeader title={firstName ? `Welcome back, ${firstName}` : 'Dashboard'} subtitle={data?.generatedAt ? `Counts as of ${timeAgo(data.generatedAt)}. They refresh every minute.` : 'What needs attention across CareFind.'}>
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
      </AdminPageHeader>

      {isLoading && <Loading text="Loading the dashboard…" />}
      {!isLoading && error && (() => {
        const e = describeQueryError(error)
        return <ErrorState message={`The dashboard could not be loaded: ${e.message}`} onRetry={e.retryable ? () => refetch() : undefined} />
      })()}

      {!isLoading && !error && (
        <>
          {unavailable.length > 0 && (
            <Notice
              tone="warning"
              title={`${unavailable.length} figure${unavailable.length === 1 ? '' : 's'} could not be read`}
              action={<RefreshButton busy={isFetching} onClick={() => refetch()} label="Try again" />}
              style={{ marginBottom: 18 }}
            >
              Cards marked Unavailable are not zero: their source did not answer. The other figures are current.
            </Notice>
          )}

          {allClear && (
            <Card style={{ padding: 14, marginBottom: 18, display: 'flex', gap: 10, alignItems: 'center' }} role="status">
              <CheckCircle2 size={18} color={theme.tealDeep} aria-hidden="true" />
              <span style={{ fontSize: 13.5, color: theme.textDark }}>Nothing is waiting for review in the areas you look after.</span>
            </Card>
          )}

          {DASHBOARD_GROUPS.map((group) => {
            const keys = group.metrics.filter((k) => metrics[k])
            if (!keys.length) return null
            return (
              <section key={group.id} aria-labelledby={`dash-${group.id}`} style={{ marginBottom: 24 }}>
                <h2 id={`dash-${group.id}`} style={{ margin: GROUP_NOTES[group.id] ? '0 0 2px' : '0 0 10px', fontSize: 15, fontWeight: 800, color: theme.textDark }}>{group.title}</h2>
                {GROUP_NOTES[group.id] && <p style={{ margin: '0 0 10px', fontSize: 12.5, color: theme.textMid }}>{GROUP_NOTES[group.id]}</p>}
                <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 210px), 1fr))' }}>
                  {keys.map((k) => (
                    <MetricCard key={k} metricKey={k} metric={metrics[k]} onOpenSection={onOpenSection} canOpen={can(METRICS[k].section)} />
                  ))}
                </div>
              </section>
            )
          })}

          {showActivity && <RecentAdminActivity onOpenAuditLog={() => onOpenSection('audit_log')} />}

          {Object.keys(metrics).length === 0 && (
            <Card style={{ padding: 18, fontSize: 13.5, color: theme.textMid }}>
              Your role does not include any area with figures to show here. Use the menu to open the sections you can work in.
            </Card>
          )}
        </>
      )}
    </div>
  )
}
