import { RefreshCw, ClipboardList } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { queueSections, FOLLOW_UP_KIND_LABEL, ORDER_KIND_LABEL } from '../services/continuity'
import { shortTime } from '../services/radiology'
import { useLoad, sectionTitle, muted, grid } from '../nursing/shared'
import JobHealth from './JobHealth'

// The member's work queues (hospital_work_queues): pending consultations, unreviewed results, unsigned notes,
// outstanding orders and follow-up actions, each only where the member's modules allow, with their own tasks.

function itemLine(section, x) {
  if (section === 'outstanding_orders') return `${ORDER_KIND_LABEL[x.kind] || x.kind}: ${x.item || ''} · ${String(x.status || '').replace(/_/g, ' ')}`
  if (section === 'follow_up_actions') return `${FOLLOW_UP_KIND_LABEL[x.kind] || x.kind}${x.detail ? `: ${String(x.detail).replace(/_/g, ' ')}` : ''}`
  if (section === 'unreviewed_results') return x.test || ''
  if (section === 'unsigned_notes') return `${x.title || 'Note'}${x.author_name ? ` · ${x.author_name}` : ''}`
  return x.department || ''
}

export default function TodayPanel({ businessId, modules, canConfigure, repository, onOpen }) {
  const load = useLoad(() => repository.workQueues(businessId), businessId, { label: 'Care queues', enabled: !!businessId })
  const sections = queueSections(load.data)
  const tasks = load.data?.my_tasks
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={sectionTitle}>Your work queues</div>
        <GhostBtn onClick={load.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
      </div>
      {load.status === 'loading' && <Loading />}
      {load.status === 'error' && <ErrorState message={load.error} onRetry={load.reload} />}
      {load.status === 'ready' && (
        <>
          {tasks && (
            <Card style={{ padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontWeight: 800, color: theme.navy }}>Your tasks: {tasks.open} open</div>
                {tasks.overdue > 0 && <div style={{ fontSize: 13, color: theme.danger }}>{tasks.overdue} overdue</div>}
              </div>
              <GhostBtn onClick={() => onOpen('tasks')}>Open tasks</GhostBtn>
            </Card>
          )}
          {sections.length === 0 && <Empty icon={<ClipboardList size={40} />} message='No queues for your role.' />}
          <div style={grid(280)}>
            {sections.map((s) => (
              <Card key={s.key} style={{ padding: '14px 16px' }} aria-label={`${s.label}: ${s.count}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <h2 style={{ ...sectionTitle, margin: 0 }}>{s.label}</h2>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {s.critical > 0 && <Pill label={`${s.critical} critical`} type='red' />}
                    <Pill label={String(s.count)} type={s.count ? 'blue' : 'gray'} />
                  </div>
                </div>
                {s.count === 0 && <div style={{ ...muted, marginTop: 8 }}>{s.empty}</div>}
                <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 6 }}>
                  {s.items.slice(0, 8).map((x) => (
                    <li key={`${x.kind || s.key}-${x.id || x.subject_id || x.patient_id || x.document_id}`} style={{ fontSize: 13, color: theme.navy }}>
                      <strong>{x.name || 'Patient'}</strong>{x.reg_no ? <span style={muted}> {x.reg_no}</span> : null}
                      <div style={muted}>{itemLine(s.key, x)}{(x.since || x.due) ? ` · ${shortTime(x.since || x.due)}` : ''}</div>
                    </li>
                  ))}
                </ul>
                {s.count > 8 && <div style={{ ...muted, marginTop: 6 }}>and {s.count - 8} more</div>}
              </Card>
            ))}
          </div>
        </>
      )}
      {(modules.includes('reception') || canConfigure) && <JobHealth businessId={businessId} repository={repository} canConfigure={canConfigure} />}
    </div>
  )
}
