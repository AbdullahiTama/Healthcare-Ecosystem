// Bulk SMS for a business. Every tab reads and writes through database functions or /api/sms, which check this person's switches
// again. Docs: docs/bulk-sms/BULK_SMS_ARCHITECTURE.md
// The dashboard remounts on every navigation (App.jsx keys <Routes> on location.key), so nothing here may live only in memory across a
// tab change: the campaign being read or edited is in the address (?campaign=), and what starts a new one, and the line that
// confirms an action, travel in the router's state.
import { useLocation, useSearchParams } from 'react-router-dom'
import { Card, Empty, SectionHead } from '../../components/ui'
import { TabBar, TabPanel, useResource } from '../hr/components/common'
import { useTabParam } from '../../hooks/useTabParam'
import RouteNotice from '../clinical-care/components/RouteNotice'
import { smsRepository } from './repositories/smsRepository'
import { canEditCampaign, smsCapabilities } from './services/labels'
import { View } from './components/shared'
import DashboardPanel from './components/DashboardPanel'
import ComposePanel from './components/ComposePanel'
import RecipientsPanel from './components/RecipientsPanel'
import WalletPanel from './components/WalletPanel'
import HistoryPanel from './components/HistoryPanel'
import CampaignDetail from './components/CampaignDetail'
import ReportsPanel from './components/ReportsPanel'
import SendersPanel from './components/SendersPanel'
import SettingsPanel from './components/SettingsPanel'

const toForm = (c) => ({ title: c.title, purpose: c.purpose, body: c.body, fallback_name: c.fallback_name || '', sender_id: c.sender_id || '', segment: c.segment })

// The composer on a saved draft, read again from the database so it always starts from the last saved version.
function EditDraft({ id, onOpen, ...rest }) {
  const { businessId, repo, caps } = rest
  const res = useResource(() => repo.campaign(businessId, id, null, 1, 0), [businessId, id, repo])
  return (
    <View resource={res} loadingText='Loading draft…'>
      {({ campaign: c }) => (c.status === 'draft' && canEditCampaign(c, caps)
        ? <ComposePanel {...rest} initial={{ id, ...toForm(c) }} />
        : <Card><Empty title='This campaign cannot be edited' description={c.status === 'draft' ? 'Your role does not include reading or writing this message.' : 'It is no longer a draft.'} action='Open campaign' onAction={() => onOpen(id)} /></Card>)}
    </View>
  )
}

export default function BulkSms({ brand, role, perms, showToast = () => {}, repo = smsRepository, redirect }) {
  const caps = smsCapabilities(role, perms)
  const businessId = brand?.id
  const tabs = [
    { key: 'dashboard', label: 'SMS Dashboard' },
    caps.send && { key: 'compose', label: 'Compose Campaign' },
    (caps.send || caps.contacts) && { key: 'recipients', label: 'Recipients' },
    { key: 'wallet', label: 'SMS Wallet' },
    { key: 'history', label: 'Campaign History' },
    { key: 'reports', label: 'SMS Reports' },
    { key: 'senders', label: 'Sender IDs' },
    { key: 'settings', label: 'SMS Settings' },
  ].filter(Boolean)
  const [tab] = useTabParam(tabs.map((t) => t.key))
  const [params, setParams] = useSearchParams()
  const { state, key } = useLocation()
  const open = params.get('campaign')
  const allowed = !!businessId && caps.view
  const options = useResource(() => (allowed ? repo.options(businessId) : Promise.resolve(null)), [allowed, businessId, repo])

  const intro = <SectionHead title='Bulk SMS' sub='Message customers who agreed to hear from you, and see what was delivered' />
  if (!businessId) return <div>{intro}<Card><Empty title='No business selected' description='Choose a business to see its SMS.' /></Card></div>
  if (!caps.view) return <div>{intro}<Card><Empty title='No Bulk SMS access' description='Your role does not include Bulk SMS. The owner can change this in Staff.' /></Card></div>

  // One navigation for the tab, the campaign and what travels with them.
  const show = (tabKey, { campaign, ...carried } = {}) => {
    setParams((p) => { const n = new URLSearchParams(p); for (const k of ['campaign', 'reference', 'trxref']) n.delete(k); n.set('tab', tabKey); if (campaign) n.set('campaign', campaign); return n }, { replace: true, state: carried })
    window.scrollTo?.(0, 0)
  }
  const go = (tabKey) => show(tabKey)
  const openCampaign = (id, notice) => show('history', { campaign: id, notice })
  const common = { businessId, repo, caps, showToast, options, tz: options.data?.timezone || brand.timezone || 'Africa/Lagos', onTab: go, onOpen: (id) => openCampaign(id), onChanged: options.reload }
  const composer = { ...common, onDone: (id, r) => openCampaign(id, r.repeated ? 'This campaign was already confirmed' : r.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign confirmed. Sending starts shortly.') }
  return (
    <div>
      {intro}
      <RouteNotice />
      <TabBar label='Bulk SMS' idPrefix='sms' tabs={tabs} value={tab} onChange={go} />
      <TabPanel id={tab} idPrefix='sms'>
        {tab === 'dashboard' && <DashboardPanel {...common} />}
        {tab === 'compose' && (open ? <EditDraft key={open} id={open} {...composer} /> : <ComposePanel key={key} {...composer} initial={state?.start} />)}
        {tab === 'recipients' && <RecipientsPanel {...common} onCompose={(ids) => show('compose', { start: { segment: { type: 'selected', ...ids } } })} />}
        {tab === 'wallet' && <WalletPanel {...common} redirect={redirect} />}
        {tab === 'history' && (open ? <CampaignDetail key={open} id={open} {...common} onBack={(notice) => show('history', { notice })}
          onEdit={() => show('compose', { campaign: open })} onCopy={(c) => show('compose', { start: { ...toForm(c), title: `${c.title.slice(0, 95)} copy` } })} /> : <HistoryPanel {...common} />)}
        {tab === 'reports' && <ReportsPanel {...common} />}
        {tab === 'senders' && <SendersPanel {...common} />}
        {tab === 'settings' && <SettingsPanel {...common} />}
      </TabPanel>
    </div>
  )
}
