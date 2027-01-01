// Admin console › Bulk SMS (platform admins with the "Bulk-SMS" permission). Every action is an sms_admin_* database function that
// checks is_platform_admin(), needs a reason and writes the audit log. Provider keys are never shown: only whether one is set.
import { useState } from 'react'
import { Banknote, Clock, Layers, Wallet } from 'lucide-react'
import { DataTable, Empty, GhostBtn, Input, MetricGrid, StatCard, TealBtn, Toast, useToast } from '../../../components/ui'
import { Details, Section, StatusPill, TabBar, TabPanel, useResource } from '../../hr/components/common'
import { addDays, hrErrorMessage, todayIn } from '../../hr/services/hrService'
import UsagePanel, { restoreSms, stopSms } from './UsagePanel'
import AlertsPanel, { CampaignDialog } from './AlertsPanel'
import ActionDialog from '../../affiliate/admin/ActionDialog'
import { newUuid } from '../../../lib/uuid'
import { smsRepository } from '../repositories/smsRepository'
import { ACCESS, ROUTES, SENDER_STATUS, TRANSACTION_TYPES, formatKobo, formatWhen } from '../services/labels'
import { parseNaira } from '../services/money'
import { toFilters } from '../components/HistoryPanel'
import { Notice, Row, View } from '../components/shared'

const PROVIDER = { disabled: ['Off', 'gray'], sandbox: ['Test mode', 'amber'], live: ['Live', 'green'] }
const PROBLEMS = { wrong_address: 'The API address is missing or is not the provider\'s own', key_missing: 'No key on the server', live_key_in_test_mode: 'The server holds a live key while the provider is in test mode', test_key_in_live_mode: 'The server holds a test key while the provider is live', no_adapter: 'No code for this provider' }
const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]
const yn = (b) => (b ? 'yes' : 'no')
const REASON = { name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 10, helperText: 'Kept in the audit log.' }
const naira = (text, label) => { const v = parseNaira(text); if (v == null) throw new Error(`${label}: enter an amount in naira.`); return v }
const percent = (text) => { const v = parseNaira(text || '0'); if (v == null || v < 0) throw new Error('Enter the VAT as a percentage, such as 7.5.'); return v } // 7.5% = 750 basis points
const TABS = [['usage', 'Overview'], ['alerts', 'Alerts'], ['wallets', 'Businesses'], ['pricing', 'Prices and packages'], ['senders', 'Sender IDs'], ['providers', 'Providers'], ['finance', 'Finance'], ['overview', 'Switches and health'], ['audit', 'Audit']].map(([key, label]) => ({ key, label }))

export default function SmsAdmin({ repo = smsRepository }) {
  const api = repo.admin
  const [tab, setTab] = useState('usage')
  const [dialog, setDialog] = useState(null)
  const { msg, type, show } = useToast()
  const res = useResource(() => api.overview(), [repo])
  const server = useResource(() => api.health(), [repo])
  const [past, setPast] = useState(0) // page of past alerts
  const alerts = useResource(() => api.alerts(past), [repo, past])
  const [checking, setChecking] = useState(false)
  const [campaign, setCampaign] = useState(null)
  const [wallet, setWallet] = useState(null)
  async function checkNow() {
    setChecking(true)
    try { const r = await api.checkNow(); show(r.ok ? 'Checked' : r.reason === 'already_running' ? 'A check is already running' : 'Some checks could not run', { type: r.ok ? 'success' : 'error' }); alerts.reload() } catch (e) { show(hrErrorMessage(e), { type: 'error' }) } finally { setChecking(false) }
  }
  const tabs = alerts.data ? TABS.map((t) => (t.key === 'alerts' ? { ...t, count: alerts.data.critical + alerts.data.warning } : t)) : TABS
  // One dialog for every change: collects the fields and a reason, then reloads.
  const change = (title, fields, submit, extra = {}) => setDialog({ title, fields: [...fields, REASON], ...extra, onSubmit: async (v) => { try { await submit(v) } catch (e) { throw new Error(hrErrorMessage(e)) } show('Saved', { type: 'success' }); res.reload(); server.reload(); alerts.reload(); extra.after?.() } })
  return (
    <div>
      <TabBar label='Bulk SMS administration' idPrefix='smsa' tabs={tabs} value={tab} onChange={setTab} />
      <TabPanel id={tab} idPrefix='smsa'>
        {['usage', 'overview'].includes(tab) && <AlertsNotice alerts={alerts} onAlerts={() => setTab('alerts')} />}
        <View resource={res} loadingText='Loading Bulk SMS…'>
          {(d) => {
            const p = { d, api, change }
            const alertsPanel = tab === 'alerts' && <AlertsPanel {...{ alerts, api, change, checking }} onCheck={checkNow} offset={past} onOffset={setPast} onCampaign={setCampaign} onProviders={() => setTab('providers')} onSettle={() => setTab('overview')} onWallet={(b) => { setWallet(b); setTab('wallets') }} />
            return {
              alerts: alertsPanel,
              usage: <UsagePanel {...p} onBusiness={(b) => { setWallet(b); setTab('wallets') }} />,
              overview: <Overview {...p} server={server} />, providers: <Providers {...p} server={server} />, pricing: <Pricing {...p} />, senders: <Senders {...p} />, wallets: <Wallets {...p} repo={repo} initial={wallet} />, finance: <Finance api={api} />,
              audit: <Section title='Audit log'><DataTable pageSize={25} rows={d.audit} empty={<Empty title='No changes yet' />} columns={[{ key: 'created_at', label: 'When', render: (a) => formatWhen(a.created_at) }, { key: 'actor_email', label: 'Who' }, { key: 'action', label: 'Change', render: (a) => a.action.replace(/_/g, ' ') }, { key: 'reason', label: 'Reason' }]} /></Section>,
            }[tab]
          }}
        </View>
      </TabPanel>
      <CampaignDialog id={campaign} api={api} onClose={() => setCampaign(null)} />
      <ActionDialog open={!!dialog} title={dialog?.title} intro={dialog?.intro} fields={dialog?.fields || []} danger={dialog?.danger} confirmLabel={dialog?.confirmLabel || 'Save'} onSubmit={dialog?.onSubmit} onClose={() => setDialog(null)} />
      <Toast msg={msg} type={type} />
    </div>
  )
}

function AlertsNotice({ alerts, onAlerts }) {
  const a = alerts.data
  return (
    <>
      {a?.critical > 0 && <Notice tone='danger' action='Open alerts' onAction={onAlerts}>{a.critical === 1 ? 'One critical alert needs' : `${a.critical} critical alerts need`} attention: {a.open.find((x) => x.severity === 'critical')?.title}.</Notice>}
      {alerts.status === 'unavailable' && <Notice tone='warning'>Nothing is watching Bulk SMS yet: the database update for alerts has not been applied to this environment.</Notice>}
      {alerts.status === 'error' && <Notice tone='warning' action='Try again' onAction={alerts.reload}>The alerts could not be loaded.</Notice>}
    </>
  )
}

// What decides whether anything is sent at all. Approved businesses need nothing here (carehub_20270463).
function Overview({ d, change, api, server }) {
  const s = d.settings, h = d.health
  const automatic = s.review_daily_messages != null // false until the database update is applied
  const edit = () => change('Bulk SMS switches', [
    { name: 'sending_enabled', label: 'Sending on', type: 'select', options: YES_NO, initial: yn(s.sending_enabled), required: true }, { name: 'recharge_enabled', label: 'Paystack recharges on', type: 'select', options: YES_NO, initial: yn(s.recharge_enabled), required: true, helperText: 'Takes real money. Needs the owner\'s approval of prices and packages.' },
    { name: 'wallet_pay_enabled', label: 'Payments from the business wallet on', type: 'select', options: YES_NO, initial: yn(s.wallet_pay_enabled), required: true, helperText: 'The account owner buys credit with money in their CareHub wallet, using their withdrawal PIN.' }, { name: 'wallet_pay_daily_cap', label: 'Most a business can pay that way in 24 hours (naira)', initial: String((s.wallet_pay_daily_cap_kobo ?? 10_000_000) / 100), required: true },
    { name: 'default_provider', label: 'Provider', type: 'select', options: d.providers.map((p) => ({ value: p.key, label: p.name })), initial: s.default_provider || '' },
    { name: 'allow_custom_amount', label: 'Allow custom recharge amounts', type: 'select', options: YES_NO, initial: yn(s.allow_custom_amount), required: true }, { name: 'max_recipients', label: 'Most recipients in one campaign', type: 'number', initial: String(s.max_recipients), required: true },
    ...(automatic ? [{ name: 'review_daily_messages', label: 'Hold a campaign that takes a business over this many messages in 24 hours', type: 'number', initial: String(s.review_daily_messages), required: true, helperText: 'From 100 to 1,000,000. Someone here then releases or refuses it.' }] : []),
    { name: 'promo_start', label: 'Marketing starts at', type: 'time', initial: s.promo_start.slice(0, 5), required: true }, { name: 'promo_end', label: 'Marketing ends at', type: 'time', initial: s.promo_end.slice(0, 5), required: true },
  ], (v) => api.saveSettings({ sending_enabled: v.sending_enabled === 'yes', recharge_enabled: v.recharge_enabled === 'yes', wallet_pay_enabled: v.wallet_pay_enabled === 'yes', wallet_pay_daily_cap_kobo: naira(v.wallet_pay_daily_cap, 'Daily limit'), default_provider: v.default_provider || null, allow_custom_amount: v.allow_custom_amount === 'yes', max_recipients: Number(v.max_recipients), ...(automatic ? { review_daily_messages: Number(v.review_daily_messages) } : {}), promo_start: v.promo_start, promo_end: v.promo_end }, v.reason))
  const pilot = (ids) => (v) => api.saveSettings({ pilot_business_ids: ids }, v.reason)
  return (
    <>
      <Section title='Switches' actions={<TealBtn onClick={edit}>Change</TealBtn>}>
        <Details items={[['Sending', s.sending_enabled ? 'On' : 'Off'], ['Recharges', s.recharge_enabled ? 'On' : 'Off'], ['Business wallet payments', s.wallet_pay_enabled ? `On, up to ${formatKobo(s.wallet_pay_daily_cap_kobo)} a day` : 'Off'], ['Open to', automatic || !s.pilot_only ? 'Every approved business' : 'Test businesses only'], ['Provider', d.providers.find((p) => p.key === s.default_provider)?.name || 'None chosen'], ['Marketing hours', `${s.promo_start.slice(0, 5)} to ${s.promo_end.slice(0, 5)}`], ['Largest campaign', s.max_recipients.toLocaleString()], automatic && ['Held for review over', `${s.review_daily_messages.toLocaleString()} messages a day`],
          ['Live sending on the server', server.data ? (server.data.live_sending ? 'Allowed' : 'Not allowed') : 'Checking'], ['Worker secret', server.data ? (server.data.worker_secret ? 'Set' : 'Missing') : 'Checking']]} />
        {server.status === 'error' && <Notice tone='warning' action='Try again' onAction={server.reload}>The server settings could not be checked.</Notice>}
      </Section>
      <Section title='Test businesses' description='They can send while the provider is in test mode. Other businesses wait, so nobody pays for messages that reach no phone. Add one from Businesses.'>
        <DataTable rows={s.pilot} columns={[{ key: 'name', label: 'Business' }]} empty={<Empty title='No test businesses' />} actions={(b) => <GhostBtn aria-label={`Remove ${b.name}`} onClick={() => change(`Remove ${b.name} from the test businesses`, [], pilot(s.pilot.filter((x) => x.id !== b.id).map((x) => x.id)), { danger: true })}>Remove</GhostBtn>} />
      </Section>
      <Section title='Health'>
        <MetricGrid label='Health'>
          <StatCard icon={<Layers />} label='Batches waiting' value={h.queued} sub={h.oldest_waiting ? `Oldest due ${formatWhen(h.oldest_waiting)}` : 'None overdue'} /><StatCard icon={<Clock />} label='Being sent' value={h.in_progress} />
          <StatCard icon={<Clock />} label='Without an answer' value={h.unknown} alert={h.unknown > 0} /><StatCard icon={<Clock />} label='Unmatched reports' value={h.unmatched_reports} alert={h.unmatched_reports > 0} />
          <StatCard icon={<Wallet />} label='Wallet mismatches' value={h.wallet_mismatches} tone={h.wallet_mismatches ? 'danger' : undefined} sub='Must be 0' /><StatCard icon={<Banknote />} label='Payments to refund' value={h.recharges_to_refund} alert={h.recharges_to_refund > 0} />
        </MetricGrid>
      </Section>
      <Section title='Messages without an answer' description='Look these up in the provider&apos;s own records before deciding. They are never sent again automatically.'>
        <DataTable rows={d.unresolved} empty={<Empty title='Nothing to check' />} columns={[{ key: 'business', label: 'Business' }, { key: 'title', label: 'Campaign' }, { key: 'recipients', label: 'Messages' }, { key: 'held_kobo', label: 'Held', render: (u) => formatKobo(u.held_kobo) }, { key: 'confirmed_at', label: 'Confirmed', render: (u) => formatWhen(u.confirmed_at) }]}
          actions={(u) => <GhostBtn aria-label={`Settle ${u.title}`} onClick={() => change('Settle unanswered messages', [{ name: 'sent', label: 'What do the provider\'s records show?', type: 'select', required: true, options: [{ value: 'yes', label: 'The provider took them: charge the business' }, { value: 'no', label: 'The provider never took them: return the money' }] }], (v) => api.resolveUnknown(u.id, v.sent === 'yes', v.reason))}>Settle</GhostBtn>} />
      </Section>
      <Section title='Recent problems'>
        <DataTable pageSize={25} rows={d.failures} empty={<Empty title='No failures' />} columns={[{ key: 'business', label: 'Business' }, { key: 'title', label: 'Campaign' }, { key: 'last_error', label: 'Error' }, { key: 'attempts', label: 'Tries' }, { key: 'updated_at', label: 'When', render: (f) => formatWhen(f.updated_at) }]} />
      </Section>
    </>
  )
}

function Providers({ d, change, api, server }) {
  const edit = (p) => change(p.name, [
    { name: 'status', label: 'State', type: 'select', required: true, initial: p.status, options: Object.entries(PROVIDER).map(([value, [label]]) => ({ value, label })), helperText: 'Live sends real messages and spends CareHub\'s money with the provider.' },
    { name: 'base_url', label: 'API address', initial: p.base_url || '', helperText: 'From the provider\'s own documentation. Must start with https.' },
    { name: 'requests_per_minute', label: 'Messages a minute', type: 'number', required: true, initial: String(p.requests_per_minute) }, { name: 'batch_size', label: 'Messages in a batch', type: 'number', required: true, initial: String(p.batch_size) },
    { name: 'charges_undelivered', label: 'Provider charges for undelivered messages', type: 'select', required: true, options: YES_NO, initial: yn(p.charges_undelivered), helperText: 'No means an undelivered message is refunded to the business.' },
    { name: 'approval_reference', label: 'Owner\'s approval reference', helperText: `Write the reference of this approval each time you go live.${p.approval_reference ? ` Last recorded: ${p.approval_reference}.` : ''}` },
  ], (v) => api.saveProvider(p.key, { status: v.status, base_url: v.base_url.trim() || null, requests_per_minute: Number(v.requests_per_minute), batch_size: Number(v.batch_size), charges_undelivered: v.charges_undelivered === 'yes', approval_reference: v.approval_reference }, v.reason))
  return d.providers.map((p) => {
    const s = server.data?.providers.find((x) => x.key === p.key)
    return (
      <Section key={p.key} title={p.name} actions={<GhostBtn onClick={() => edit(p)}>Change</GhostBtn>}>
        {s?.problem && <Notice tone='warning'>{PROBLEMS[s.problem] || s.problem}.</Notice>}
        <Details items={[['State', <StatusPill key='s' map={PROVIDER} value={p.status} />], ['API address', p.base_url || 'Not set'], ['API key', s ? (s.key_present ? 'Set on the server' : `Missing (${p.secret_name})`) : 'Checking'], ['Report signing key', s ? (s.webhook_secret_present ? 'Set on the server' : `Missing (${p.webhook_secret_name})`) : 'Checking'],
          ['Speed', `${p.requests_per_minute} a minute`], ['Charges for undelivered', p.charges_undelivered ? 'Yes' : 'No'], ['Approval', p.approved_at ? `${p.approval_reference}, ${formatWhen(p.approved_at)}` : 'Not approved for live use'], ['Last success', formatWhen(p.last_success_at) || 'None'], ['Last failure', p.last_error_at ? `${formatWhen(p.last_error_at)} ${p.last_error || ''}` : 'None']]} />
      </Section>
    )
  })
}

function Pricing({ d, change, api }) {
  const add = () => change('New price', [
    { name: 'provider_key', label: 'Provider', type: 'select', required: true, options: d.providers.map((p) => ({ value: p.key, label: p.name })), initial: d.settings.default_provider || d.providers[0]?.key }, { name: 'route', label: 'Route', type: 'select', required: true, options: Object.entries(ROUTES).map(([value, label]) => ({ value, label })) },
    { name: 'provider_cost', label: 'Provider cost for one SMS part (naira)', required: true }, { name: 'provider_vat', label: 'VAT on provider cost (%)', initial: '0' }, { name: 'selling', label: 'Selling price for one SMS part (naira)', required: true, helperText: 'What the business pays, VAT included.' }, { name: 'selling_vat', label: 'VAT inside the selling price (%)', initial: '0' }, { name: 'note', label: 'Note' },
  ], (v) => api.addPrice({ provider_key: v.provider_key, route: v.route, provider_cost_kobo: naira(v.provider_cost, 'Provider cost'), provider_vat_bps: percent(v.provider_vat), selling_price_kobo: naira(v.selling, 'Selling price'), selling_vat_bps: percent(v.selling_vat), note: v.note }, v.reason),
  { intro: 'This replaces the current price for the route from now on. Campaigns already confirmed keep the price they were shown. Selling prices need the owner\'s approval.', confirmLabel: 'Set price' })
  const pack = (k) => change(k ? `Change ${k.name}` : 'New package', [{ name: 'name', label: 'Name', required: true, initial: k?.name }, { name: 'price', label: 'Price (naira)', required: true, initial: k ? String(k.price_kobo / 100) : '' }, { name: 'credit', label: 'SMS credit (naira)', required: true, initial: k ? String(k.credit_kobo / 100) : '' }, { name: 'active', label: 'On sale', type: 'select', required: true, options: YES_NO, initial: yn(k?.active) }, { name: 'sort_order', label: 'Order', type: 'number', initial: String(k?.sort_order ?? 0) }],
    (v) => api.savePackage(k?.id || null, { name: v.name, price_kobo: naira(v.price, 'Price'), credit_kobo: naira(v.credit, 'SMS credit'), active: v.active === 'yes', sort_order: Number(v.sort_order || 0) }, v.reason))
  return (
    <>
      <Section title='Prices' description='For one SMS part. Old prices are kept.' actions={<TealBtn onClick={add}>New price</TealBtn>}>
        <DataTable pageSize={25} rows={d.prices} empty={<Empty title='No prices set' description='Nothing can be sent until a price is set.' />} columns={[{ key: 'provider_key', label: 'Provider' }, { key: 'route', label: 'Route', render: (p) => ROUTES[p.route] }, { key: 'provider_cost_kobo', label: 'Cost', render: (p) => `${formatKobo(p.provider_cost_kobo)} plus ${p.provider_vat_bps / 100}% VAT` },
          { key: 'selling_price_kobo', label: 'Selling', render: (p) => `${formatKobo(p.selling_price_kobo)}, ${p.selling_vat_bps / 100}% VAT inside` }, { key: 'effective_from', label: 'From', render: (p) => formatWhen(p.effective_from) }, { key: 'effective_to', label: 'Until', render: (p) => formatWhen(p.effective_to) || 'Current' }, { key: 'created_by', label: 'By' }]}
          actions={(p) => (p.effective_to ? null : <GhostBtn aria-label={`End the ${ROUTES[p.route]} price`} onClick={() => change('End this price', [], (v) => api.endPrice(p.id, v.reason), { danger: true, intro: 'Nothing can be sent on this route until a new price is set.', confirmLabel: 'End price' })}>End</GhostBtn>)} />
      </Section>
      <Section title='Recharge packages' actions={<TealBtn onClick={() => pack(null)}>New package</TealBtn>}>
        <DataTable rows={d.packages} empty={<Empty title='No packages yet' />} columns={[{ key: 'name', label: 'Name' }, { key: 'price_kobo', label: 'Price', render: (k) => formatKobo(k.price_kobo) }, { key: 'credit_kobo', label: 'SMS credit', render: (k) => formatKobo(k.credit_kobo) }, { key: 'active', label: 'On sale', render: (k) => (k.active ? 'Yes' : 'No') }]} actions={(k) => <GhostBtn aria-label={`Change ${k.name}`} onClick={() => pack(k)}>Change</GhostBtn>} />
      </Section>
    </>
  )
}

function Senders({ d, change, api }) {
  const decide = (s) => change(s ? `${s.sender}, ${s.business || 'shared'}` : 'Shared CareHub sender ID', [
    ...(s ? [] : [{ name: 'sender', label: 'Sender ID', required: true }, { name: 'route', label: 'Route', type: 'select', required: true, options: Object.entries(ROUTES).map(([value, label]) => ({ value, label })) }]),
    { name: 'status', label: 'Decision', type: 'select', required: true, initial: s?.status, options: Object.entries(SENDER_STATUS).filter(([k]) => !['draft', 'expired'].includes(k)).map(([value, [label]]) => ({ value, label })), helperText: 'Approve only after the provider confirms it.' },
    { name: 'provider_key', label: 'Registered with', type: 'select', initial: s?.provider_key || '', options: d.providers.map((p) => ({ value: p.key, label: p.name })) }, { name: 'networks', label: 'Approved networks', initial: (s?.networks || []).join(', '), helperText: 'Separate with commas: mtn, airtel, glo, 9mobile.' },
    { name: 'expires_at', label: 'Expires on', type: 'date', initial: s?.expires_at?.slice(0, 10) || '' }, { name: 'cost', label: 'Registration cost (naira)', initial: s?.registration_cost_kobo != null ? String(s.registration_cost_kobo / 100) : '' }, { name: 'admin_note', label: 'Note to the business', type: 'textarea', initial: s?.admin_note || '' },
  ], (v) => { const networks = v.networks.toLowerCase().split(/[\s,]+/).filter(Boolean); return api.decideSender(s?.id || null, { sender: v.sender, route: v.route, status: v.status, provider_key: v.provider_key, ...(networks.length ? { networks } : {}), expires_at: v.expires_at, registration_cost_kobo: v.cost ? String(naira(v.cost, 'Registration cost')) : '', admin_note: v.admin_note }, v.reason) })
  return (
    <Section title='Sender ID requests' actions={<GhostBtn onClick={() => decide(null)}>Add a shared sender ID</GhostBtn>}>
      <DataTable pageSize={25} rows={d.senders} empty={<Empty title='No requests' />} columns={[{ key: 'sender', label: 'Sender ID' }, { key: 'business', label: 'Business', render: (s) => s.business || 'Every business' }, { key: 'route', label: 'Route', render: (s) => ROUTES[s.route] }, { key: 'status', label: 'Status', render: (s) => <StatusPill map={SENDER_STATUS} value={s.status} /> }, { key: 'use_case', label: 'Use' }, { key: 'networks', label: 'Networks', render: (s) => (s.networks || []).join(', ') || 'None' }]}
        actions={(s) => <GhostBtn aria-label={`Decide ${s.sender}`} onClick={() => decide(s)}>Decide</GhostBtn>} />
    </Section>
  )
}

function Wallets({ d, repo, api, change, initial = null }) {
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(initial) // from an alert: that business's transactions
  const res = useResource(() => api.wallets(search), [repo, search])
  const detail = useResource(() => (open ? repo.wallet(open.id) : Promise.resolve(null)), [repo, open?.id])
  const adjust = (b) => { const request = newUuid(); change(`Adjust ${b.name}`, [{ name: 'amount', label: 'Amount (naira)', required: true, helperText: 'Use a minus sign to take credit away.' }], (v) => api.adjust(request, b.id, naira(v.amount, 'Amount'), v.reason), { intro: `Available now: ${formatKobo(b.available_kobo)}. The change is added to the ledger and the business sees the reason.`, after: () => { res.reload(); detail.reload() } }) }
  const after = () => res.reload()
  const inPilot = new Set(d.settings.pilot.map((p) => p.id))
  return (
    <>
      <Section title='Businesses' description='Every approved business can send without being added here. Stop SMS for one when something is wrong.'>
        <form onSubmit={(e) => { e.preventDefault(); setSearch(text.trim()) }}><Row style={{ marginBottom: 12 }}><Input label='Business name' type='search' value={text} onChange={setText} style={{ flex: '1 1 240px', maxWidth: 360 }} /><TealBtn type='submit'>Search</TealBtn></Row></form>
        <View resource={res}>{(w) => <DataTable pageSize={25} rows={w.rows} empty={<Empty title={search ? 'No business matches' : 'No SMS wallets yet'} description='Search to find any business.' />} columns={[{ key: 'name', label: 'Business' }, { key: 'available_kobo', label: 'Available', render: (b) => formatKobo(b.available_kobo) }, { key: 'reserved_kobo', label: 'Held', render: (b) => formatKobo(b.reserved_kobo) }, { key: 'sent_30_days', label: 'Sent in 30 days', render: (b) => (b.sent_30_days ?? 0).toLocaleString() }, { key: 'access', label: 'SMS', render: (b) => (b.access ? <span><StatusPill map={ACCESS} value={b.access} />{b.restricted_reason && <><br /><small>{b.restricted_reason}</small></>}</span> : 'Not known yet') }]}
          actions={(b) => <><GhostBtn aria-label={`Transactions of ${b.name}`} onClick={() => setOpen(b)}>Transactions</GhostBtn> <GhostBtn aria-label={`Adjust ${b.name}`} onClick={() => adjust(b)}>Adjust</GhostBtn> {!inPilot.has(b.id) && <GhostBtn aria-label={`Make ${b.name} a test business`} onClick={() => change(`Make ${b.name} a test business`, [], (v) => api.saveSettings({ pilot_business_ids: [...inPilot, b.id] }, v.reason))}>Make a test business</GhostBtn>} {b.access && (b.restricted ? <GhostBtn aria-label={`Restore SMS for ${b.name}`} onClick={() => restoreSms(change, api, b, after)}>Restore SMS</GhostBtn> : <GhostBtn aria-label={`Stop SMS for ${b.name}`} onClick={() => stopSms(change, api, b, after)}>Stop SMS</GhostBtn>)}</>} />}</View>
      </Section>
      {open && <Section title={`Transactions of ${open.name}`} actions={<GhostBtn onClick={() => setOpen(null)}>Close</GhostBtn>}><View resource={detail}>{(w) => (w ? <DataTable pageSize={25} rows={w.transactions} empty={<Empty title='No transactions' />} columns={[{ key: 'created_at', label: 'When', render: (t) => formatWhen(t.created_at) }, { key: 'type', label: 'Type', render: (t) => TRANSACTION_TYPES[t.type] || t.type }, { key: 'available_delta_kobo', label: 'Available', render: (t) => formatKobo(t.available_delta_kobo) }, { key: 'reserved_delta_kobo', label: 'Held', render: (t) => formatKobo(t.reserved_delta_kobo) }, { key: 'available_after_kobo', label: 'After', render: (t) => formatKobo(t.available_after_kobo) }, { key: 'reason', label: 'Reason', render: (t) => t.reason || 'None' }, { key: 'actor', label: 'By', render: (t) => t.actor || 'System' }]} /> : null)}</View></Section>}
    </>
  )
}

function Finance({ api }) {
  const today = todayIn()
  const [range, setRange] = useState({ from: addDays(today, -29), to: today })
  const f = toFilters(range, 'Africa/Lagos')
  const ready = !!f.from && !!f.to
  const res = useResource(() => (ready ? api.finance(f.from, f.to) : Promise.resolve(null)), [api, f.from, f.to])
  return (
    <>
      <Section title='Finance' description='From the ledger and the prices in force when each message was accepted. Provider cost is what CareHub expects to be billed; compare it with the provider&apos;s own statement.'>
        <Row><Input label='From' type='date' value={range.from} onChange={(from) => setRange((r) => ({ ...r, from }))} /><Input label='To' type='date' value={range.to} onChange={(to) => setRange((r) => ({ ...r, to }))} /></Row>
      </Section>
      <View resource={res}>{(d) => (d ? (
        <>
          <Section title='Usage and margin'><Details items={[['Messages accepted', d.messages.toLocaleString()], ['SMS parts charged', d.segments.toLocaleString()], ['Charged to businesses', formatKobo(d.charges_kobo)], ['VAT inside that', formatKobo(d.output_vat_kobo)], ['Revenue without VAT', formatKobo(d.net_revenue_kobo)], ['Expected provider cost', formatKobo(d.provider_cost_kobo)], ['Gross margin', formatKobo(d.gross_margin_kobo)]]} /></Section>
          <Section title='Money received'><Details items={[['Recharges', d.recharges.toLocaleString()], ['Paid for credit', formatKobo(d.recharged_kobo)], ['Of that, from business wallets', formatKobo(d.from_business_wallets_kobo || 0)], ['Processing fees collected', formatKobo(d.fees_kobo)], ['Credit given', formatKobo(d.credits_kobo)], ['Bonus credit', formatKobo(d.bonus_kobo)], ['Adjustments', formatKobo(d.adjustments_kobo)], ['Refunds', formatKobo(d.refunds_kobo)], ['Credit owed to businesses now', formatKobo(d.owed_to_businesses_kobo)]]} /></Section>
        </>
      ) : <Empty title='Choose both dates' />)}</View>
    </>
  )
}
