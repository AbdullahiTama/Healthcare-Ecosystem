// Admin console › Bulk SMS › Alerts: what the database's own checks found (carehub_20270440), what it affects and what to do.
// The checks run every five minutes whether or not this page is open. Acknowledging and closing need a reason and are audited.
import { AlertTriangle, Clock, Inbox, Wallet } from 'lucide-react'
import { DataTable, Empty, GhostBtn, MetricGrid, Modal, StatCard, TealBtn } from '../../../components/ui'
import { Details, Section, StatusPill, useResource } from '../../hr/components/common'
import { CAMPAIGN_STATUS, RECIPIENT_STATUS, formatKobo, formatWhen } from '../services/labels'
import { Notice, Pages, Row, View } from '../components/shared'

export const ALERT_PAGE = 25
const SEVERITY = { critical: ['Critical', 'red'], warning: ['Warning', 'amber'], info: ['Information', 'blue'] }
const STATUS = { active: ['Active', 'red'], acknowledged: ['Acknowledged', 'amber'], resolved: ['Closed', 'green'] }
const CATEGORY = { worker: 'Worker', delivery: 'Delivery', wallet: 'Wallet and payments', provider: 'Provider', monitor: 'The checks' }
const WORKER = { working: 'Working', idle: 'Ready, nothing to send', off: 'Sending is off', failing: 'Failing', stopped: 'Stopped', not_configured: 'Not set up' }
const HEALTH = { ok: ['Working', 'green'], problem: ['Problem', 'red'], unused: ['Not used yet', 'gray'], off: ['Off', 'gray'] }
const BATCH = { queued: ['Waiting', 'gray'], leased: ['Taken by the worker', 'blue'], submitting: ['Being sent', 'blue'], done: ['Finished', 'green'], unknown: ['No answer', 'amber'], cancelled: ['Cancelled', 'gray'] }

export default function AlertsPanel({ alerts, api, change, onProviders, onWallet, onSettle, onCampaign, offset, onOffset, onCheck, checking }) {
  return (
    <View resource={alerts} loadingText='Loading alerts…' unavailableText='The database update for Bulk SMS alerts has not been applied to this environment yet. Nothing is watching Bulk SMS until it is.'>
      {(a) => {
        const act = (alert, action) => change(action === 'resolve' ? 'Close this alert' : 'Acknowledge this alert', [], (v) => api.alertAction(alert.id, action, v.reason),
          { intro: `${alert.title}. ${action === 'resolve' ? 'Close it when it has been dealt with. It opens again if it happens again.' : 'Daily reminders stop. The alert stays open until the problem ends.'}`, confirmLabel: action === 'resolve' ? 'Close alert' : 'Acknowledge' })
        const props = { act, onProviders, onWallet, onSettle, onCampaign }
        const critical = a.open.filter((x) => x.severity === 'critical'), warnings = a.open.filter((x) => x.severity === 'warning'), info = a.open.filter((x) => x.severity === 'info')
        return (
          <>
            {a.monitor.stale && <Notice tone='danger'>The checks have not run for more than 20 minutes, so this page may be out of date. In Supabase, check that the scheduled job sms-monitor is active.</Notice>}
            {a.monitor.email_error && <Notice tone='danger'>The last alert e-mail could not be queued ({a.monitor.email_error}). Until that is fixed, alerts are only shown here.</Notice>}
            <Section title='Now' description={a.monitor.ran_at ? `Last checked ${formatWhen(a.monitor.ran_at)}. Checked every five minutes.` : 'Not checked yet.'} actions={<TealBtn onClick={onCheck} disabled={checking}>{checking ? 'Checking…' : 'Check now'}</TealBtn>}>
              <MetricGrid label='Bulk SMS now'>
                <StatCard icon={<AlertTriangle />} label='Critical alerts' value={a.critical} tone={a.critical ? 'danger' : undefined} /><StatCard icon={<AlertTriangle />} label='Warnings' value={a.warning} alert={a.warning > 0} />
                <StatCard icon={<Clock />} label='Worker' value={WORKER[a.worker.status] || a.worker.status} tone={['failing', 'stopped'].includes(a.worker.status) ? 'danger' : undefined} sub={`Last useful run: ${formatWhen(a.worker.last_activity_at) || 'none yet'}`} />
                <StatCard icon={<Clock />} label='Oldest waiting campaign' value={a.oldest_campaign ? formatWhen(a.oldest_campaign.due_at) : 'None'} sub={a.oldest_campaign ? `${a.oldest_campaign.title}, ${a.oldest_campaign.business}` : 'Nothing is waiting'} />
                <StatCard icon={<Inbox />} label='Without a final report' value={a.unresolved_deliveries} /><StatCard icon={<Inbox />} label='Unmatched reports' value={a.unmatched_reports} alert={a.unmatched_reports > 0} />
                <StatCard icon={<Wallet />} label='Wallet mismatches' value={a.wallet_mismatches} tone={a.wallet_mismatches ? 'danger' : undefined} sub='Must be 0' />
              </MetricGrid>
              {a.oldest_campaign && <p style={{ margin: '12px 0 0' }}><GhostBtn onClick={() => onCampaign(a.oldest_campaign.id)}>Open the oldest waiting campaign</GhostBtn></p>}
            </Section>
            <Section title='Critical alerts' description='E-mailed to the platform administrators at once, then once a day until acknowledged.'>{critical.length ? critical.map((x) => <Alert key={x.id} a={x} {...props} />) : <Empty title='No critical alerts' />}</Section>
            <Section title='Warnings' description='E-mailed once.'>{warnings.length ? warnings.map((x) => <Alert key={x.id} a={x} {...props} />) : <Empty title='No warnings' />}</Section>
            {info.length > 0 && <Section title='Good to know'>{info.map((x) => <Alert key={x.id} a={x} {...props} />)}</Section>}
            <Section title='Provider health'>
              <DataTable rows={a.providers.map((p) => ({ ...p, id: p.key }))} empty={<Empty title='No providers' />} columns={[{ key: 'name', label: 'Provider' }, { key: 'health', label: 'Health', render: (p) => <StatusPill map={HEALTH} value={p.health} /> }, { key: 'last_success_at', label: 'Last success', render: (p) => formatWhen(p.last_success_at) || 'None' },
                { key: 'last_error_at', label: 'Last failure', render: (p) => (p.last_error_at ? `${formatWhen(p.last_error_at)} ${p.last_error || ''}` : 'None') }, { key: 'last_webhook_at', label: 'Last report received', render: (p) => formatWhen(p.last_webhook_at) || 'None' }]} />
            </Section>
            <Section title='Past alerts'>
              <DataTable pageSize={ALERT_PAGE} rows={a.history.rows} empty={<Empty title='No past alerts' />} columns={[{ key: 'title', label: 'Alert' }, { key: 'severity', label: 'Severity', render: (x) => <StatusPill map={SEVERITY} value={x.severity} /> }, { key: 'category', label: 'About', render: (x) => CATEGORY[x.category] || x.category }, { key: 'first_detected_at', label: 'First seen', render: (x) => formatWhen(x.first_detected_at) },
                { key: 'occurrences', label: 'Times found' }, { key: 'resolved_at', label: 'Closed', render: (x) => formatWhen(x.resolved_at) }, { key: 'resolution_reason', label: 'Why', render: (x) => (x.resolution === 'by_hand' ? `${x.resolved_by}: ${x.resolution_reason}` : x.resolution_reason) }]} />
              <Pages label='Past alerts pages' offset={offset} limit={ALERT_PAGE} total={a.history.total} onChange={onOffset} />
            </Section>
          </>
        )
      }}
    </View>
  )
}

function Alert({ a, act, onProviders, onWallet, onSettle, onCampaign }) {
  return (
    <article aria-label={a.title} style={{ borderTop: '1px solid var(--border)', padding: '14px 0' }}>
      <Row style={{ alignItems: 'center' }}><h3 style={{ margin: 0, fontSize: 14, flex: '1 1 220px' }}>{a.title}</h3><StatusPill map={SEVERITY} value={a.severity} /><StatusPill map={STATUS} value={a.status} /></Row>
      <p style={{ fontSize: 13, lineHeight: 1.5, margin: '6px 0' }}>{a.description}</p>
      <p style={{ fontSize: 13, lineHeight: 1.5, margin: '6px 0 12px' }}><strong>What to do: </strong>{a.action}</p>
      <Details items={[a.business && ['Business', a.business], a.campaign && ['Campaign', a.campaign], a.details?.reference && ['Payment reference', a.details.reference], ['First seen', formatWhen(a.first_detected_at)], ['Last seen', formatWhen(a.last_detected_at)], ['Times found', String(a.occurrences)], a.status === 'acknowledged' && ['Acknowledged by', `${a.acknowledged_by}, ${formatWhen(a.acknowledged_at)}`]]} />
      <Row style={{ marginTop: 12 }}>
        {a.campaign_id && <GhostBtn onClick={() => onCampaign(a.campaign_id)}>Open campaign</GhostBtn>}
        {a.kind === 'needs_reconciliation' && <GhostBtn onClick={onSettle}>Settle its messages</GhostBtn>}
        {a.category === 'wallet' && a.business_id && <GhostBtn onClick={() => onWallet({ id: a.business_id, name: a.business || 'this business' })}>Open wallet</GhostBtn>}
        {(a.category === 'provider' || a.provider_key) && <GhostBtn onClick={onProviders}>Open provider</GhostBtn>}
        {a.status === 'active' && <GhostBtn onClick={() => act(a, 'acknowledge')}>Acknowledge</GhostBtn>}
        <GhostBtn onClick={() => act(a, 'resolve')}>Close alert</GhostBtn>
      </Row>
    </article>
  )
}

// A business's campaign as an administrator may see it: progress and batches, never its words or anyone's number.
export function CampaignDialog({ id, api, onClose }) {
  const res = useResource(() => (id ? api.campaign(id) : Promise.resolve(null)), [api, id])
  return (
    <Modal show={!!id} wide title='Campaign' onClose={onClose} footer={<GhostBtn onClick={onClose}>Close</GhostBtn>}>
      <View resource={res} loadingText='Loading campaign…'>
        {(c) => (c ? (
          <>
            <Details items={[['Campaign', c.title], ['Business', c.business], ['Status', <StatusPill key='s' map={CAMPAIGN_STATUS} value={c.status} />], ['Provider', c.provider_key || 'None'], ['Confirmed', formatWhen(c.confirmed_at) || 'No'], ['Started', formatWhen(c.started_at) || 'No'], ['Last taken by the worker', formatWhen(c.last_claimed_at) || 'Never'], ['Held', formatKobo(c.reserved_kobo)], ['Charged', formatKobo(c.charged_kobo)], ['Refunded', formatKobo(c.refunded_kobo)],
              ...Object.entries(c.recipients).map(([k, n]) => [RECIPIENT_STATUS[k]?.[0] || k, String(n)])]} />
            <h3 style={{ fontSize: 14, margin: '18px 0 8px' }}>Batches</h3>
            <DataTable pageSize={25} rows={c.batches} empty={<Empty title='No batches' />} columns={[{ key: 'seq', label: 'Batch' }, { key: 'status', label: 'Status', render: (b) => <StatusPill map={BATCH} value={b.status} /> }, { key: 'attempts', label: 'Tries' }, { key: 'next_attempt_at', label: 'Next try', render: (b) => (b.status === 'queued' ? formatWhen(b.next_attempt_at) : '') }, { key: 'last_error', label: 'Error', render: (b) => b.last_error || 'None' }, { key: 'updated_at', label: 'Changed', render: (b) => formatWhen(b.updated_at) }]} />
          </>
        ) : null)}
      </View>
    </Modal>
  )
}
