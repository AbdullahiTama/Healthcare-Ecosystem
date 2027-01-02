// Admin console › Business wallets. Every read and change is a business_wallet_admin_* database function that checks is_platform_admin();
// a change needs a reason and is written to a record nobody can edit. A balance is never set, only adjusted by a ledger entry.
import { useEffect, useState } from 'react'
import { Banknote, Lock, TrendingDown, TrendingUp, Wallet } from 'lucide-react'
import { DataTable, Empty, GhostBtn, Input, MetricGrid, StatCard, TealBtn, Toast, useToast } from '../../../components/ui'
import { Details, Section, StatusPill, TabBar, TabPanel, useResource } from '../../hr/components/common'
import { addDays, hrErrorMessage, todayIn } from '../../hr/services/hrService'
import ActionDialog from '../../affiliate/admin/ActionDialog'
import { formatKobo, parseNaira } from '../../bulk-sms/services/money'
import { formatWhen } from '../../bulk-sms/services/labels'
import { toFilters } from '../../bulk-sms/components/HistoryPanel'
import { Notice, Pages, Row, View } from '../../bulk-sms/components/shared'
import { newUuid } from '../../../lib/uuid'
import { walletRepository } from '../repositories'
import { fetchWalletState } from '../topupApi'
import { CATEGORIES, PAYMENTS } from '../walletView'

const LIMIT = 50, TZ = 'Africa/Lagos'
const TABS = [['overview', 'Overview'], ['businesses', 'Businesses'], ['payments', 'Payments to check'], ['issues', 'Mismatches'], ['largest', 'Largest transactions'], ['audit', 'Audit']].map(([key, label]) => ({ key, label }))
const REASON = { name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 10, helperText: 'Kept for good in the audit record.' }
const ACTIONS = { adjustment: 'Adjusted a balance', suspend: 'Paused spending', resume: 'Resumed spending', settings: 'Changed the limits' }
const naira = (text, label) => { const v = parseNaira(text); if (v == null) throw new Error(`${label}: enter an amount in naira.`); return v }

export default function WalletAdmin({ repo = walletRepository, state = fetchWalletState }) {
  const today = todayIn()
  const [range, setRange] = useState({ from: addDays(today, -29), to: today })
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [tab, setTab] = useState('overview')
  const [dialog, setDialog] = useState(null)
  const { msg, type, show } = useToast()
  const f = toFilters(range, TZ), ready = !!f.from && !!f.to
  useEffect(() => { const t = setTimeout(() => { setSearch(text.trim()); setOffset(0) }, 300); return () => clearTimeout(t) }, [text])
  // Asked first, so a database without the update is never sent a call it does not know (CODE_AUDIT A179).
  const res = useResource(async () => (!ready ? null : (await state()).unified ? repo.adminOverview(f.from, f.to, search, LIMIT, offset) : { unified: false }), [repo, state, f.from, f.to, search, offset])
  const change = (title, fields, submit, extra = {}) => setDialog({ title, fields: [...fields, REASON], ...extra, onSubmit: async (v) => { try { await submit(v) } catch (e) { throw new Error(hrErrorMessage(e)) } show('Saved', { type: 'success' }); res.reload() } })
  const adjust = (b) => { const request = newUuid(); change(`Adjust ${b.name}`, [{ name: 'amount', label: 'Amount (naira)', required: true, helperText: 'Use a minus sign to take money away. Up to ₦1,000,000.' }], (v) => repo.adminAdjust(request, b.id, naira(v.amount, 'Amount'), v.reason), { intro: `Available now: ${formatKobo(b.available_kobo)}. The change is a new entry in the ledger, and the business sees the reason.` }) }
  const suspend = (b) => change(b.suspended ? `Resume spending for ${b.name}` : `Pause spending for ${b.name}`, [], (v) => repo.adminSuspend(b.id, !b.suspended, v.reason), b.suspended ? { confirmLabel: 'Resume spending' } : { danger: true, confirmLabel: 'Pause spending', intro: 'Nothing new can be paid for from this wallet. Messages waiting to go are paused with their money still held. Money can still be added and returned.' })
  const limits = (s) => change('Change the limits', [['min', 'Smallest amount to add (naira)', s.min_topup_kobo], ['max', 'Largest amount to add (naira)', s.max_topup_kobo], ['move', 'Most earnings a business can move in 24 hours (naira)', s.move_daily_cap_kobo]].map(([name, label, v]) => ({ name, label, required: true, initial: String(v / 100) })), (v) => repo.adminSaveSettings(naira(v.min, 'Smallest'), naira(v.max, 'Largest'), naira(v.move, 'Daily limit'), v.reason))
  const pay = (d, k) => d.payments[k] || { count: 0, kobo: 0 }
  return (
    <div>
      <Section title='Business wallets' description='Prepaid money for CareHub services. Customers&apos; payments waiting for withdrawal are shown apart and are never spending money.'>
        <Row><Input label='From' type='date' value={range.from} onChange={(from) => setRange((r) => ({ ...r, from }))} /><Input label='To' type='date' value={range.to} onChange={(to) => setRange((r) => ({ ...r, to }))} /><Input label='Business name' type='search' value={text} onChange={(v) => { setText(v); if (v && tab === 'overview') setTab('businesses') }} style={{ flex: '1 1 220px', maxWidth: 340 }} /></Row>
      </Section>
      <View resource={res} loadingText='Loading business wallets…' unavailableText='The database update for Business wallets has not been applied to this environment yet.'>
        {(d) => {
          if (!d) return <Empty title='Choose both dates' />
          if (!d.unified) return <Section title='Not switched on yet'><Empty title='SMS credit and wallets are still separate' description='The switch-over to one wallet has not been run. See Unified-Business-Wallet in the architecture documents.' /></Section>
          const tabs = TABS.map((t) => (t.key === 'issues' ? { ...t, count: d.issues.length } : t.key === 'payments' ? { ...t, count: d.attention.length } : t))
          return (
            <>
              {d.issues.length > 0 && tab !== 'issues' && <Notice tone='danger' action='Open' onAction={() => setTab('issues')}>{d.issues.length === 1 ? 'One wallet does' : `${d.issues.length} wallets do`} not match its record.</Notice>}
              <TabBar label='Business wallets' idPrefix='bwa' tabs={tabs} value={tab} onChange={setTab} />
              <TabPanel id={tab} idPrefix='bwa'>
                {tab === 'overview' && <>
                  <Section title='Now' description='All businesses.'>
                    <MetricGrid label='Now'>
                      <StatCard icon={<Wallet />} label='Total prepaid' value={formatKobo(d.available_kobo + d.reserved_kobo)} sub='Available and reserved' /><StatCard icon={<Wallet />} label='Available' value={formatKobo(d.available_kobo)} /><StatCard icon={<Lock />} label='Reserved' value={formatKobo(d.reserved_kobo)} />
                      <StatCard icon={<Banknote />} label='Customers’ payments' value={formatKobo(d.earnings_kobo)} sub='Owed to businesses, not spending money' />
                    </MetricGrid>
                  </Section>
                  <Section title='In these dates'>
                    <MetricGrid label='In these dates'>
                      <StatCard icon={<TrendingUp />} label='Money added' value={formatKobo(d.funded_kobo)} sub='Through Paystack' /><StatCard icon={<TrendingUp />} label='Moved from earnings' value={formatKobo(d.moved_kobo)} />
                      <StatCard icon={<TrendingDown />} label='Spent' value={formatKobo(d.spending.reduce((s, x) => s + x.spent_kobo, 0))} sub='After refunds' /><StatCard icon={<Banknote />} label='Adjusted' value={formatKobo(d.adjusted_kobo)} />
                    </MetricGrid>
                  </Section>
                  <Section title='Spending by service'><DataTable rows={d.spending.map((s) => ({ ...s, id: s.category }))} empty={<Empty title='Nothing spent in these dates' />} columns={[{ key: 'category', label: 'Service', render: (s) => CATEGORIES[s.category] || s.category }, { key: 'spent_kobo', label: 'Spent', render: (s) => formatKobo(s.spent_kobo) }, { key: 'charges', label: 'Charges', render: (s) => s.charges.toLocaleString() }]} /></Section>
                  <Section title='Payments'><Details items={[['settled', 'Successful'], ['pending', 'Pending'], ['failed', 'Failed or not completed'], ['reversed', 'Refunded'], ['needs_refund', 'To refund']].map(([k, l]) => [l, `${pay(d, k).count.toLocaleString()}, ${formatKobo(pay(d, k).kobo)}`])} /></Section>
                  <Section title='Limits' description='Plan prices, SMS prices and the payment gateway&apos;s keys are kept with their own services, not here.' actions={<TealBtn onClick={() => limits(d.settings)}>Change</TealBtn>}><Details items={[['Smallest amount to add', formatKobo(d.settings.min_topup_kobo)], ['Largest amount to add', formatKobo(d.settings.max_topup_kobo)], ['Earnings a business can move in 24 hours', formatKobo(d.settings.move_daily_cap_kobo)]]} /></Section>
                </>}
                {tab === 'businesses' && <Section title='Businesses'>
                  <DataTable rows={d.businesses} empty={<Empty title={search ? 'No wallet matches' : 'No wallets yet'} />} columns={[{ key: 'name', label: 'Business', render: (b) => <span>{b.name}{b.suspended && <><br /><small>Spending paused: {b.suspended_reason}</small></>}</span> }, { key: 'available_kobo', label: 'Available', render: (b) => formatKobo(b.available_kobo) }, { key: 'reserved_kobo', label: 'Reserved', render: (b) => formatKobo(b.reserved_kobo) }, { key: 'earnings_kobo', label: 'Earnings', render: (b) => formatKobo(b.earnings_kobo + b.earnings_held_kobo) }]}
                    actions={(b) => <><GhostBtn aria-label={`Adjust ${b.name}`} onClick={() => adjust(b)}>Adjust</GhostBtn> <GhostBtn aria-label={`${b.suspended ? 'Resume' : 'Pause'} spending for ${b.name}`} onClick={() => suspend(b)}>{b.suspended ? 'Resume spending' : 'Pause spending'}</GhostBtn></>} />
                  <Pages label='Businesses' offset={offset} limit={LIMIT} total={d.total} onChange={setOffset} />
                </Section>}
                {tab === 'payments' && <Section title='Payments to check' description='Paid, but not added to a wallet. “To refund” did not match what was asked: refund it on Paystack.'><DataTable pageSize={25} rows={d.attention.map((p) => ({ ...p, id: p.reference }))} empty={<Empty title='Nothing to check' />} columns={[{ key: 'created_at', label: 'When', render: (p) => formatWhen(p.created_at) }, { key: 'business', label: 'Business' }, { key: 'expected_kobo', label: 'Asked', render: (p) => formatKobo(p.expected_kobo) }, { key: 'paid_kobo', label: 'Paid', render: (p) => formatKobo(p.paid_kobo) }, { key: 'status', label: 'Status', render: (p) => <StatusPill map={{ ...PAYMENTS, needs_refund: ['To refund', 'red'] }} value={p.status} /> }, { key: 'reason', label: 'Why', render: (p) => String(p.reason || '').replace(/_/g, ' ') }, { key: 'reference', label: 'Reference' }]} /></Section>}
                {tab === 'issues' && <Section title='Mismatches' description='A balance that its entries do not explain. Find out why before changing anything.'><DataTable pageSize={25} rows={d.issues.map((x, k) => ({ ...x, id: k }))} empty={<Empty title='Every balance matches its record' />} columns={[{ key: 'business', label: 'Business' }, { key: 'problem', label: 'Problem' }]} /></Section>}
                {tab === 'largest' && <Section title='Largest transactions' description='The twenty largest in these dates, to spot anything unusual.'><DataTable rows={d.largest.map((x) => ({ ...x, id: x.reference }))} empty={<Empty title='No transactions in these dates' />} columns={[{ key: 'created_at', label: 'When', render: (x) => formatWhen(x.created_at) }, { key: 'business', label: 'Business' }, { key: 'description', label: 'What' }, { key: 'amount_kobo', label: 'Amount', render: (x) => formatKobo(x.amount_kobo) }, { key: 'actor', label: 'By', render: (x) => x.actor || 'System' }]} /></Section>}
                {tab === 'audit' && <Section title='Audit record' description='Every change made on this page. Nobody can edit or delete it.'><DataTable pageSize={25} rows={d.audit} empty={<Empty title='No changes yet' />} columns={[{ key: 'created_at', label: 'When', render: (a) => formatWhen(a.created_at) }, { key: 'actor_email', label: 'Who' }, { key: 'action', label: 'Change', render: (a) => ACTIONS[a.action] || a.action }, { key: 'business', label: 'Business', render: (a) => a.business || 'All' }, { key: 'reason', label: 'Reason' }]} /></Section>}
              </TabPanel>
            </>
          )
        }}
      </View>
      <ActionDialog open={!!dialog} title={dialog?.title} intro={dialog?.intro} fields={dialog?.fields || []} danger={dialog?.danger} confirmLabel={dialog?.confirmLabel || 'Save'} onSubmit={dialog?.onSubmit} onClose={() => setDialog(null)} />
      <Toast msg={msg} type={type} />
    </div>
  )
}
