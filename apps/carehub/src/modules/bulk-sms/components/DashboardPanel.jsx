import { Wallet, Lock } from 'lucide-react'
import { Empty, GhostBtn, MetricGrid, StatCard, TealBtn } from '../../../components/ui'
import { Section, useResource } from '../../hr/components/common'
import { formatKobo } from '../services/labels'
import { CampaignMetrics, MessageMetrics } from './Metrics'
import CampaignTable from './CampaignTable'
import { SendingNotice, View } from './shared'

export default function DashboardPanel({ businessId, repo, caps, tz, onTab, onOpen, options }) {
  const res = useResource(() => repo.dashboard(businessId), [businessId, repo])
  return (
    <View resource={res} loadingText='Loading your SMS dashboard…'>
      {(d) => (
        <>
          <SendingNotice options={options.data} />
          <Section title='SMS balance' description='Used only for Bulk SMS. It is separate from your business wallet and your subscription.'
            actions={<>{caps.send && <TealBtn onClick={() => onTab('compose')}>New campaign</TealBtn>}<GhostBtn onClick={() => onTab('wallet')}>{caps.wallet ? 'Recharge' : 'See wallet'}</GhostBtn></>}>
            <MetricGrid label='SMS balance'>
              <StatCard icon={<Wallet />} label='Available' value={formatKobo(d.available_kobo)} />
              <StatCard icon={<Lock />} label='Held for campaigns' value={formatKobo(d.reserved_kobo)} sub='Unused amounts come back' />
            </MetricGrid>
          </Section>
          <Section title='Messages' description='All time'><MessageMetrics d={d} /></Section>
          <Section title='Campaigns'><CampaignMetrics d={d} /></Section>
          <Section title='Recent campaigns' actions={d.recent.length > 0 && <GhostBtn onClick={() => onTab('history')}>See all</GhostBtn>}>
            <CampaignTable rows={d.recent} tz={tz} onOpen={onOpen}
              empty={<Empty title='No campaigns yet' description='Campaigns you prepare or send appear here.' action={caps.send ? 'New campaign' : undefined} onAction={() => onTab('compose')} />} />
          </Section>
        </>
      )}
    </View>
  )
}
