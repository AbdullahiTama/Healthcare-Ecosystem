// Bulk SMS for a business. Every tab reads and writes through database functions or /api/sms, which check this person's switches
// again. Docs: docs/bulk-sms/BULK_SMS_ARCHITECTURE.md
import { useState } from 'react'
import { Card, Empty, SectionHead } from '../../components/ui'
import { TabBar, TabPanel, useResource, useTabParam } from '../hr/components/common'
import { smsRepository } from './repositories/smsRepository'
import { smsCapabilities } from './services/labels'
import DashboardPanel from './components/DashboardPanel'
import ComposePanel from './components/ComposePanel'
import RecipientsPanel from './components/RecipientsPanel'
import WalletPanel from './components/WalletPanel'
import HistoryPanel from './components/HistoryPanel'
import CampaignDetail from './components/CampaignDetail'
import ReportsPanel from './components/ReportsPanel'
import SendersPanel from './components/SendersPanel'
import SettingsPanel from './components/SettingsPanel'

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
  const [tab, setTab] = useTabParam(tabs.map((t) => t.key))
  const [open, setOpen] = useState(null) // the campaign shown in History
  const [draft, setDraft] = useState({ n: 0, initial: null }) // n: a new composer for every start
  const allowed = !!businessId && caps.view
  const options = useResource(() => (allowed ? repo.options(businessId) : Promise.resolve(null)), [allowed, businessId, repo])

  const intro = <SectionHead title='Bulk SMS' sub='Message customers who agreed to hear from you, and see what was delivered' />
  if (!businessId) return <div>{intro}<Card><Empty title='No business selected' description='Choose a business to see its SMS.' /></Card></div>
  if (!caps.view) return <div>{intro}<Card><Empty title='No Bulk SMS access' description='Your role does not include Bulk SMS. The owner can change this in Staff.' /></Card></div>

  const go = (key) => { setOpen(null); setTab(key); window.scrollTo?.(0, 0) }
  const compose = (initial) => { setDraft((d) => ({ n: d.n + 1, initial })); go('compose') }
  const openCampaign = (id) => { setTab('history'); setOpen(id); window.scrollTo?.(0, 0) }
  const common = { businessId, repo, caps, showToast, options, tz: options.data?.timezone || brand.timezone || 'Africa/Lagos', onTab: go, onOpen: openCampaign, onChanged: options.reload }
  return (
    <div>
      {intro}
      <TabBar label='Bulk SMS' idPrefix='sms' tabs={tabs} value={tab} onChange={go} />
      <TabPanel id={tab} idPrefix='sms'>
        {tab === 'dashboard' && <DashboardPanel {...common} />}
        {tab === 'compose' && <ComposePanel key={draft.n} {...common} initial={draft.initial} onDone={(id, r) => {
          showToast(r.repeated ? 'This campaign was already confirmed' : r.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign confirmed. Sending starts shortly.')
          setDraft((d) => ({ n: d.n + 1, initial: null })); openCampaign(id)
        }} />}
        {tab === 'recipients' && <RecipientsPanel {...common} onCompose={(ids) => compose({ segment: { type: 'selected', ...ids } })} />}
        {tab === 'wallet' && <WalletPanel {...common} redirect={redirect} />}
        {tab === 'history' && (open ? <CampaignDetail key={open} id={open} {...common} onBack={() => setOpen(null)}
          onEdit={(c) => compose({ id: c.id, title: c.title, purpose: c.purpose, body: c.body, fallback_name: c.fallback_name || '', sender_id: c.sender_id || '', segment: c.segment })} /> : <HistoryPanel {...common} />)}
        {tab === 'reports' && <ReportsPanel {...common} />}
        {tab === 'senders' && <SendersPanel {...common} />}
        {tab === 'settings' && <SettingsPanel {...common} />}
      </TabPanel>
    </div>
  )
}
