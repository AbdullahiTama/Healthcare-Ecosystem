// The numbers of the dashboard and the reports. "Accepted" and "delivered" are different things and are never added together.
import { Send, CheckCircle2, Layers, AlertTriangle, Wallet, Clock, CalendarClock, ListChecks } from 'lucide-react'
import { MetricGrid, StatCard } from '../../../components/ui'
import { formatKobo } from '../services/labels'

const n = (v) => Number(v || 0).toLocaleString()

export function MessageMetrics({ d }) {
  const reported = d.delivered + d.undelivered
  return (
    <MetricGrid label='Messages'>
      <StatCard icon={<Send />} label='Accepted by provider' value={n(d.accepted)} sub='Handed over for delivery' />
      <StatCard icon={<CheckCircle2 />} label='Delivered' value={n(d.delivered)} sub={reported ? `${Math.round((d.delivered / reported) * 100)}% of ${n(reported)} with a final report` : 'No delivery reports yet'} />
      <StatCard icon={<Clock />} label='No report yet' value={n(d.awaiting_report)} sub='Accepted, delivery not confirmed' />
      <StatCard icon={<AlertTriangle />} label='Failed' value={n(d.failed)} tone={d.failed ? 'danger' : undefined} sub='Refused or not delivered' />
      <StatCard icon={<Layers />} label='SMS parts charged' value={n(d.segments)} sub='Long messages use more than one' />
      <StatCard icon={<Wallet />} label='Spent' value={formatKobo(d.spent_kobo)} sub='After refunds' />
    </MetricGrid>
  )
}

export function CampaignMetrics({ d }) {
  return (
    <MetricGrid label='Campaigns'>
      <StatCard icon={<ListChecks />} label='Completed' value={n(d.campaigns_completed)} />
      <StatCard icon={<Clock />} label='In progress' value={n(d.campaigns_pending)} />
      <StatCard icon={<CalendarClock />} label='Scheduled' value={n(d.campaigns_scheduled)} />
      <StatCard icon={<AlertTriangle />} label='Not sent' value={n(d.campaigns_failed)} tone={d.campaigns_failed ? 'danger' : undefined} />
    </MetricGrid>
  )
}
