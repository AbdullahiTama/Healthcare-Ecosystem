// Admin console › Bulk SMS › Overview: how much is sent, by whom, how well it arrives, and the few things that need a person (sms_admin_usage).
import { useState } from 'react'
import { AlertTriangle, Banknote, Building2, CheckCircle2, Send, Wallet } from 'lucide-react'
import { Card, DataTable, Empty, GhostBtn, Input, MetricGrid, StatCard, TealBtn } from '../../../components/ui'
import { Details, Section, StatusPill, useResource } from '../../hr/components/common'
import { addDays, todayIn } from '../../hr/services/hrService'
import { ACCESS, REVIEW_REASONS, formatKobo, formatWhen, reasonText } from '../services/labels'
import { toFilters } from '../components/HistoryPanel'
import { MessageText, Row, View } from '../components/shared'

const n = (v) => Number(v || 0).toLocaleString()
const share = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : 'No reports yet')

// Stopping or restoring SMS for one business, from this page and from Businesses.
export const stopSms = (change, api, b, after) => change(`Stop SMS for ${b.name}`, [], (v) => api.restrict(b.id, true, v.reason), { danger: true, confirmLabel: 'Stop SMS', after, intro: 'Nothing more is sent and no credit can be bought. The rest of its account is not affected, and its credit stays. The business is asked to contact support; it does not see your reason.' })
export const restoreSms = (change, api, b, after) => change(`Restore SMS for ${b.name}`, [], (v) => api.restrict(b.id, false, v.reason), { confirmLabel: 'Restore SMS', after, intro: 'It can send and buy credit again at once. Messages that were stopped part way stay paused until the business resumes them.' })

export default function UsagePanel(props) {
  // Asked of a function that already exists: calling one that does not is very slow for the whole database (CODE_AUDIT A179).
  if (props.d.settings.review_daily_messages == null) return <Card><Empty title='Not switched on yet' description='The database update for usage and automatic access has not been applied to this environment yet.' /></Card>
  return <Usage {...props} />
}

function Usage({ api, change, onBusiness }) {
  const today = todayIn()
  const [range, setRange] = useState({ from: addDays(today, -29), to: today })
  const f = toFilters(range, 'Africa/Lagos')
  const res = useResource(() => (f.from && f.to ? api.usage(f.from, f.to) : Promise.resolve(null)), [api, f.from, f.to])
  const review = (h, release) => change(release ? `Release “${h.title}”` : `Refuse “${h.title}”`, [], (v) => api.review(h.id, release, v.reason), { danger: !release, confirmLabel: release ? 'Release' : 'Refuse', after: res.reload,
    intro: release ? `It is sent to ${n(h.recipients)} people as ${h.business} wrote it.` : `It is not sent, and ${formatKobo(h.estimated_kobo)} goes back to ${h.business}.` })
  return (
    <>
      <Section title='Period'><Row><Input label='From' type='date' value={range.from} onChange={(from) => setRange((r) => ({ ...r, from }))} /><Input label='To' type='date' value={range.to} onChange={(to) => setRange((r) => ({ ...r, to }))} /></Row></Section>
      <View resource={res} loadingText='Loading usage…'>
        {(d) => (!d ? <Empty title='Choose both dates' /> : (
          <>
            {d.held.length > 0 && (
              <Section title='Held for review' description='Stopped automatically before anything was sent. Every other message goes out without anyone here.'>
                {d.held.map((h) => (
                  <article key={h.id} aria-label={h.title} style={{ borderTop: '1px solid var(--border)', padding: '14px 0' }}>
                    <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>{h.business}: {h.title}</h3>
                    <Details items={[['Why', REVIEW_REASONS[h.review_reason] || h.review_reason], ['Recipients', n(h.recipients)], ['Held', formatKobo(h.estimated_kobo)], ['Confirmed', `${formatWhen(h.confirmed_at)} by ${h.confirmed_by || 'not known'}`], h.scheduled_at && ['Scheduled for', formatWhen(h.scheduled_at)]]} />
                    <div style={{ margin: '12px 0' }}><MessageText>{h.body}</MessageText></div>
                    <Row><TealBtn onClick={() => review(h, true)}>Release</TealBtn><GhostBtn size='md' onClick={() => review(h, false)}>Refuse</GhostBtn><GhostBtn size='md' onClick={() => stopSms(change, api, { id: h.business_id, name: h.business }, res.reload)}>Stop SMS for this business</GhostBtn></Row>
                  </article>
                ))}
              </Section>
            )}
            <Section title='Usage' description='Messages confirmed in this period'>
              <MetricGrid label='Usage'>
                <StatCard icon={<Send />} label='Messages sent' value={n(d.messages)} sub={`${n(d.campaigns)} campaigns`} />
                <StatCard icon={<CheckCircle2 />} label='Delivered' value={n(d.delivered)} sub={`${n(d.awaiting_report)} not confirmed yet`} />
                <StatCard icon={<AlertTriangle />} label='Failed' value={n(d.failed)} sub={`${n(d.campaigns_failed)} failed campaigns`} tone={d.failed ? 'danger' : undefined} />
                <StatCard icon={<Building2 />} label='Businesses sending' value={n(d.active_businesses)} sub={`${n(d.approved_businesses)} can use Bulk SMS`} />
                <StatCard icon={<Wallet />} label='Credit bought' value={formatKobo(d.purchased_kobo)} sub={`${n(d.purchases)} purchases`} />
                <StatCard icon={<Banknote />} label='SMS revenue' value={formatKobo(d.revenue_kobo)} sub='Charged for messages, after refunds' />
              </MetricGrid>
            </Section>
            <Section title='Delivery by provider'>
              <DataTable rows={d.providers} empty={<Empty title='Nothing sent in this period' />} columns={[{ key: 'name', label: 'Provider' }, { key: 'accepted', label: 'Accepted', render: (p) => n(p.accepted) }, { key: 'delivered', label: 'Delivered', render: (p) => n(p.delivered) }, { key: 'undelivered', label: 'Not delivered', render: (p) => n(p.undelivered) }, { key: 'awaiting', label: 'No report yet', render: (p) => n(p.awaiting) }, { key: 'rate', label: 'Delivered, of those reported', render: (p) => share(p.delivered, p.delivered + p.undelivered) }]} />
            </Section>
            <Section title='Businesses sending most'>
              <DataTable pageSize={25} rows={d.businesses} empty={<Empty title='Nothing sent in this period' />} columns={[{ key: 'name', label: 'Business' }, { key: 'messages', label: 'Sent', render: (b) => n(b.messages) }, { key: 'delivered', label: 'Delivered', render: (b) => n(b.delivered) }, { key: 'failed', label: 'Failed', render: (b) => n(b.failed) }, { key: 'paid_kobo', label: 'Revenue', render: (b) => formatKobo(b.paid_kobo) }]}
                actions={(b) => <GhostBtn aria-label={`Open the wallet of ${b.name}`} onClick={() => onBusiness(b)}>Open wallet</GhostBtn>} />
            </Section>
            <Section title='Failed campaigns'>
              <DataTable rows={d.failures} empty={<Empty title='None failed' />} columns={[{ key: 'business', label: 'Business' }, { key: 'title', label: 'Campaign' }, { key: 'recipients', label: 'Recipients', render: (x) => n(x.recipients) }, { key: 'status_reason', label: 'Why', render: (x) => reasonText(x.status_reason) || 'No message was accepted' }, { key: 'confirmed_at', label: 'Confirmed', render: (x) => formatWhen(x.confirmed_at) }]} />
            </Section>
            <Section title='Businesses whose SMS is stopped'>
              <DataTable rows={d.stopped} empty={<Empty title='None' />} columns={[{ key: 'name', label: 'Business' }, { key: 'access', label: 'Status', render: (b) => <StatusPill map={ACCESS} value={b.access} /> }, { key: 'reason', label: 'Reason', render: (b) => b.reason || 'The whole account is suspended' }, { key: 'created_by', label: 'By', render: (b) => b.created_by || 'Business approvals' }, { key: 'created_at', label: 'Since', render: (b) => formatWhen(b.created_at) }]}
                actions={(b) => (b.reason ? <GhostBtn aria-label={`Restore SMS for ${b.name}`} onClick={() => restoreSms(change, api, b, res.reload)}>Restore</GhostBtn> : null)} />
            </Section>
          </>
        ))}
      </View>
    </>
  )
}
