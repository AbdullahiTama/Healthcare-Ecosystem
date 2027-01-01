import { AlertTriangle, CheckCircle2, Send, Wallet } from 'lucide-react'
import { Empty, GhostBtn, MetricGrid, StatCard, TealBtn } from '../../../components/ui'
import { Section, useResource } from '../../hr/components/common'
import { canSendNow, formatKobo } from '../services/labels'
import CampaignTable from './CampaignTable'
import { SendingNotice, View } from './shared'

const n = (v) => Number(v || 0).toLocaleString()

export default function DashboardPanel({ businessId, repo, caps, tz, onTab, onOpen, options }) {
  const res = useResource(() => repo.dashboard(businessId), [businessId, repo])
  const canSend = caps.send && canSendNow(options.data)
  return (
    <View resource={res} loadingText='Loading your SMS overview…'>
      {(d) => (
        <>
          <SendingNotice options={options.data} />
          <Section title='Your SMS' description='All messages so far. SMS credit is separate from your business wallet and your subscription.'
            actions={<>{canSend && <TealBtn onClick={() => onTab('compose')}>Send New SMS</TealBtn>}<GhostBtn size='md' onClick={() => onTab('wallet')}>{caps.wallet ? 'Buy credit' : 'See credit'}</GhostBtn></>}>
            <MetricGrid label='Your SMS'>
              <StatCard icon={<Wallet />} label='Available balance' value={formatKobo(d.available_kobo)} sub={d.reserved_kobo ? `${formatKobo(d.reserved_kobo)} more is held for messages on their way` : undefined} />
              <StatCard icon={<Send />} label='Sent' value={n(d.accepted)} sub='Accepted by the SMS provider' />
              <StatCard icon={<CheckCircle2 />} label='Delivered' value={n(d.delivered)} sub={d.awaiting_report ? `${n(d.awaiting_report)} not confirmed yet` : 'Confirmed by the networks'} />
              <StatCard icon={<AlertTriangle />} label='Failed' value={n(d.failed)} tone={d.failed ? 'danger' : undefined} sub='Refused or not delivered' />
            </MetricGrid>
          </Section>
          <Section title='Recent messages' actions={d.recent.length > 0 && <GhostBtn onClick={() => onTab('history')}>See all</GhostBtn>}>
            <CampaignTable rows={d.recent} tz={tz} onOpen={onOpen}
              empty={<Empty title='No messages yet' description='What you write or send appears here.' action={canSend ? 'Send New SMS' : undefined} onAction={() => onTab('compose')} />} />
          </Section>
        </>
      )}
    </View>
  )
}
