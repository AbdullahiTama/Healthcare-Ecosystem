// The one business wallet: what can be spent, what is held, every movement, where the money went, payments, and customers' money apart.
// Shown only after the switch-over (Wallet.jsx). Reads are database functions that check this person may see this wallet.
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Banknote, Download, Lock, PlusCircle, TrendingDown, TrendingUp, Wallet as WalletIcon } from 'lucide-react'
import { DataTable, Empty, GhostBtn, Input, MetricGrid, Modal, SectionHead, Select, StatCard, TealBtn, Toast, useToast } from '../../components/ui'
import { Details, FormError, Section, StatusPill, TabBar, TabPanel, useResource } from '../hr/components/common'
import { hrErrorMessage } from '../hr/services/hrService'
import { formatKobo, parseNaira } from '../bulk-sms/services/money'
import { formatWhen, zonedToUtc } from '../bulk-sms/services/labels'
import { Notice, Pages, Row, View } from '../bulk-sms/components/shared'
import { newUuid } from '../../lib/uuid'
import { walletRepository } from './repositories'
import { moveEarnings, verifyWalletTopup } from './topupApi'
import WithdrawalPinField from './WithdrawalPinField'
import { CATEGORIES, DIRECTIONS, PAYMENTS, STATUSES, canCheck } from './walletView'

const TABS = [['overview', 'Overview'], ['transactions', 'Transactions'], ['spending', 'Spending'], ['payments', 'Payments'], ['earnings', 'Earnings']].map(([key, label]) => ({ key, label }))
const LIMIT = 25
const EMPTY = { search: '', category: '', direction: '', status: '', from: '', to: '' }
const dayAfter = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
const inZone = (f, tz) => ({ ...f, from: f.from ? zonedToUtc(`${f.from}T00:00`, tz) : '', to: f.to ? zonedToUtc(`${dayAfter(f.to)}T00:00`, tz) : '' })
const options = (map) => Object.entries(map).map(([value, l]) => ({ value, label: Array.isArray(l) ? l[0] : l }))
const Mono = ({ children }) => <code style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>{children}</code>
const money = (v) => (v > 0 ? formatKobo(v) : '—')
const isPayment = (r) => r.type === 'payment' // started on Paystack and never credited: its amount is not a movement of money

const columns = (tz) => [
  { key: 'at', label: 'Date', render: (r) => formatWhen(r.at, tz) },
  { key: 'description', label: 'Description', render: (r) => <span>{r.description}{isPayment(r) ? ` for ${formatKobo(r.moved_kobo)}` : ''}<br /><small>{CATEGORIES[r.category] || r.category}</small></span> },
  { key: 'credit_kobo', label: 'In', render: (r) => money(r.credit_kobo) },
  { key: 'debit_kobo', label: 'Out', render: (r) => money(r.debit_kobo) },
  { key: 'moved_kobo', label: 'Held or moved', render: (r) => (isPayment(r) ? '—' : money(r.moved_kobo)) },
  { key: 'balance_after_kobo', label: 'Available after', render: (r) => (r.balance_after_kobo == null ? '—' : formatKobo(r.balance_after_kobo)) },
  { key: 'status', label: 'Status', render: (r) => <StatusPill map={STATUSES} value={r.status} /> },
]

export default function BusinessWallet({ brand, isOwner, branchId, next, withdrawals, onAdd, onWithdraw, repo = walletRepository }) {
  const businessId = brand.id, tz = brand.timezone || 'Africa/Lagos'
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'overview'
  const reference = params.get('reference') || params.get('trxref')
  const res = useResource(() => repo.overview(businessId), [businessId, repo])
  const [check, setCheck] = useState(null) // { reference, state: checking | done | waiting | refund, message }
  const [entry, setEntry] = useState(null)
  const { msg, type, show: showToast } = useToast()
  const asked = useRef('')

  // A payment is credited by the server after it asks Paystack; this only asks it to look now. Asking twice is harmless.
  async function verify(ref, back) {
    setCheck({ reference: ref, state: 'checking' })
    const out = await verifyWalletTopup(ref, branchId)
    if (out.ok) {
      const message = out.data.alreadyProcessed ? 'This payment is already in your wallet.' : `Payment received. ${formatKobo(out.data.newAvailable)} is now available.`
      if (back) { navigate(back, { replace: true, state: { notice: message } }); return }
      setCheck({ reference: ref, state: 'done', message }); res.reload()
    } else setCheck({ reference: ref, state: out.data?.needsRefund ? 'refund' : 'waiting', message: out.data?.error || 'The payment is not confirmed yet.' })
  }
  // Paystack returns with ?reference=. It stays in the address until the person changes tab: removing it remounts the page (App.jsx).
  useEffect(() => { if (isOwner && reference && asked.current !== reference) { asked.current = reference; verify(reference, next) } }, [reference, isOwner]) // eslint-disable-line react-hooks/exhaustive-deps
  const wantsAdd = isOwner && params.get('add') === '1' && !reference
  useEffect(() => { if (wantsAdd) onAdd() }, [wantsAdd]) // eslint-disable-line react-hooks/exhaustive-deps

  const go = (key) => setParams((p) => { const n = new URLSearchParams(p); for (const k of ['reference', 'trxref', 'add', 'need']) n.delete(k); n.set('tab', key); return n }, { replace: true })
  const common = { businessId, repo, tz, onOpen: setEntry, showToast }
  return (
    <div>
      <SectionHead title='Business Wallet' sub='One balance for every CareHub service' actions={isOwner ? <TealBtn onClick={onAdd}><PlusCircle size={14} style={{ marginRight: 6 }} />Add Money</TealBtn> : undefined} />
      {check?.state === 'checking' && <Notice>Checking your payment with Paystack…</Notice>}
      {check?.state === 'done' && <Notice tone='success'>{check.message}</Notice>}
      {check?.state === 'waiting' && <Notice tone='warning' action='Check again' onAction={() => verify(check.reference, next)}>{check.message} If you paid, do not pay again: the money is added as soon as Paystack confirms it. Reference {check.reference}.</Notice>}
      {check?.state === 'refund' && <Notice tone='danger'>{check.message} It was not added to your wallet. Contact support@carehub.ng with the reference {check.reference}.</Notice>}
      {next && check?.state !== 'checking' && <Notice action='Go back' onAction={() => navigate(next)}>Your work is saved. Go back to it when you are ready.</Notice>}
      {!isOwner && <Notice>You can look at this wallet. Only the business owner can add, move or withdraw money.</Notice>}
      <TabBar label='Business Wallet' idPrefix='bw' tabs={TABS} value={tab} onChange={go} />
      <TabPanel id={tab} idPrefix='bw'>
        <View resource={res} loadingText='Loading your wallet…' unavailableText='The database update for the Business Wallet has not been applied yet.'>
          {(w) => (
            <>
              {w.suspended && <Notice tone='danger'>CareHub has paused spending from this wallet. Your money is safe. Contact support@carehub.ng.</Notice>}
              {tab === 'overview' && <Overview {...common} w={w} onTab={go} onAdd={isOwner ? onAdd : undefined} />}
              {tab === 'transactions' && <Transactions {...common} />}
              {tab === 'spending' && <Spending w={w} />}
              {tab === 'payments' && <Payments w={w} tz={tz} onCheck={isOwner ? (ref) => verify(ref) : undefined} checking={check?.state === 'checking'} onAdd={isOwner ? onAdd : undefined} />}
              {tab === 'earnings' && <Earnings w={w} tz={tz} isOwner={isOwner} businessId={businessId} withdrawals={withdrawals} onWithdraw={onWithdraw} onMoved={(kobo) => { showToast(`Moved. ${formatKobo(kobo)} is now available for CareHub services.`, { type: 'success' }); res.reload() }} />}
            </>
          )}
        </View>
      </TabPanel>
      <Modal show={!!entry} title='Transaction' onClose={() => setEntry(null)}>
        {entry && <Details items={[
          ['Date', formatWhen(entry.at, tz)], ['Status', STATUSES[entry.status]?.[0] || entry.status], ['Description', entry.description], ['Category', CATEGORIES[entry.category] || entry.category],
          entry.credit_kobo > 0 && ['Money in', formatKobo(entry.credit_kobo)], entry.debit_kobo > 0 && ['Money out', formatKobo(entry.debit_kobo)], entry.moved_kobo > 0 && [isPayment(entry) ? 'Amount' : 'Held or moved', formatKobo(entry.moved_kobo)],
          entry.balance_after_kobo != null && [entry.before_switch ? 'SMS balance after' : 'Available after', formatKobo(entry.balance_after_kobo)], ['By', entry.actor || 'System'], ['Reference', <Mono key='r'>{entry.reference}</Mono>],
        ]} />}
        {entry?.category === 'sms' && entry.service_ref && <Row style={{ marginTop: 16 }}><GhostBtn onClick={() => navigate(`/dashboard/bulk-sms?tab=history&campaign=${entry.service_ref}`)}>Open the SMS message</GhostBtn></Row>}
      </Modal>
      <Toast msg={msg} type={type} />
    </div>
  )
}

function Overview({ businessId, repo, tz, w, onTab, onAdd, onOpen }) {
  const recent = useResource(() => repo.history(businessId, {}, 5, 0), [businessId, repo, w])
  return (
    <>
      <Section title='What you can spend'>
        <MetricGrid label='Wallet'>
          <StatCard icon={<WalletIcon />} label='Available balance' value={formatKobo(w.available_kobo)} sub='For Bulk SMS, your plan and other services' />
          <StatCard icon={<Lock />} label='Reserved' value={formatKobo(w.reserved_kobo)} sub='Held for work on its way. What is not used comes back' />
          <StatCard icon={<TrendingUp />} label='Total funded' value={formatKobo(w.funded_kobo)} sub='All time' />
          <StatCard icon={<TrendingDown />} label='Total spent' value={formatKobo(w.spent_kobo)} sub='All time, after refunds' />
        </MetricGrid>
      </Section>
      {(w.earnings_kobo > 0 || w.earnings_held_kobo > 0) && <Notice action='See earnings' onAction={() => onTab('earnings')}>Customers&apos; payments are kept apart: {formatKobo(w.earnings_kobo)} can be withdrawn to your bank{w.earnings_held_kobo > 0 ? `, and ${formatKobo(w.earnings_held_kobo)} is not released yet` : ''}.</Notice>}
      <Section title='Recent transactions' actions={<GhostBtn onClick={() => onTab('transactions')}>View transactions</GhostBtn>}>
        <View resource={recent} loadingText='Loading transactions…'>
          {(d) => <DataTable rows={d.rows} columns={columns(tz)} onRowClick={onOpen} empty={<Empty title='Nothing yet' description='Money you add and spend appears here.' action={onAdd ? 'Add Money' : undefined} onAction={onAdd} />} />}
        </View>
      </Section>
    </>
  )
}

function Transactions({ businessId, repo, tz, onOpen, showToast }) {
  const [f, setF] = useState(EMPTY)
  const [query, setQuery] = useState(EMPTY)
  const [offset, setOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => { const t = setTimeout(() => { setQuery(f); setOffset(0) }, 300); return () => clearTimeout(t) }, [f])
  const res = useResource(() => repo.history(businessId, inZone(query, tz), LIMIT, offset), [businessId, repo, query, offset, tz])
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }))
  const filtered = Object.values(query).some(Boolean)
  async function download() {
    setBusy(true)
    try {
      const rows = []
      for (let at = 0; ; at += 500) { const d = await repo.history(businessId, inZone(query, tz), 500, at); rows.push(...d.rows); if (!d.rows.length || rows.length >= d.total || rows.length >= 20_000) break }
      const n = (v) => (v == null ? '' : (v / 100).toFixed(2))
      const cell = (v) => { const t = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"` } // a leading = or + would run as a formula in a spreadsheet
      const csv = [['Date', 'Reference', 'Description', 'Category', 'In', 'Out', 'Held or moved', 'Available after', 'Status', 'By'], ...rows.map((r) => [formatWhen(r.at, tz), r.reference, r.description, CATEGORIES[r.category] || r.category, n(r.credit_kobo), n(r.debit_kobo), n(r.moved_kobo), n(r.balance_after_kobo), STATUSES[r.status]?.[0] || r.status, r.actor || 'System'])].map((r) => r.map(cell).join(',')).join('\n')
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
      Object.assign(document.createElement('a'), { href: url, download: 'CareHub_Wallet_Transactions.csv' }).click()
      URL.revokeObjectURL(url)
    } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) } finally { setBusy(false) }
  }
  return (
    <Section title='Transactions' description='Every movement of money, in one list. Entries are never edited or deleted.' actions={<GhostBtn onClick={download} disabled={busy || !res.data?.total}><Download size={14} style={{ marginRight: 6 }} />{busy ? 'Preparing…' : 'Export'}</GhostBtn>}>
      <Row style={{ marginBottom: 12 }}>
        <Input label='Search' type='search' value={f.search} onChange={set('search')} placeholder='Reference or description' style={{ flex: '2 1 200px' }} />
        <Select label='Category' value={f.category} onChange={set('category')} placeholder='Any' options={options(CATEGORIES)} style={{ flex: '1 1 150px' }} />
        <Select label='Type' value={f.direction} onChange={set('direction')} placeholder='Any' options={options(DIRECTIONS)} style={{ flex: '1 1 140px' }} />
        <Select label='Status' value={f.status} onChange={set('status')} placeholder='Any' options={options(STATUSES)} style={{ flex: '1 1 140px' }} />
        <Input label='From' type='date' value={f.from} onChange={set('from')} style={{ flex: '1 1 140px' }} />
        <Input label='To' type='date' value={f.to} onChange={set('to')} style={{ flex: '1 1 140px' }} />
        {filtered && <GhostBtn onClick={() => setF(EMPTY)}>Clear</GhostBtn>}
      </Row>
      <View resource={res} loadingText='Loading transactions…'>
        {(d) => (
          <>
            <DataTable rows={d.rows} columns={[...columns(tz), { key: 'reference', label: 'Reference', render: (r) => <Mono>{r.reference}</Mono> }]} onRowClick={onOpen} actions={(r) => <GhostBtn aria-label={`Details of ${r.description}, ${r.reference}`} onClick={(e) => { e?.stopPropagation?.(); onOpen(r) }}>Details</GhostBtn>}
              empty={filtered ? <Empty cause='filter' title='No transactions match' description='Change or clear the filters.' /> : <Empty title='No transactions yet' description='Money you add and spend appears here.' />} />
            <Pages label='Transactions' offset={offset} limit={LIMIT} total={d.total} onChange={setOffset} />
          </>
        )}
      </View>
    </Section>
  )
}

function Spending({ w }) {
  return (
    <Section title='Where your money went' description='All time. Everything is paid from the same balance.'>
      <DataTable rows={w.spending.map((s) => ({ ...s, id: s.category }))} empty={<Empty title='Nothing spent yet' description='Services you pay for appear here.' />} columns={[
        { key: 'category', label: 'Service', render: (s) => CATEGORIES[s.category] || s.category }, { key: 'spent_kobo', label: 'Spent', render: (s) => formatKobo(s.spent_kobo) },
        { key: 'refunded_kobo', label: 'Given back', render: (s) => formatKobo(s.refunded_kobo) }, { key: 'share', label: 'Share', render: (s) => (w.spent_kobo > 0 ? `${Math.round((s.spent_kobo / w.spent_kobo) * 100)}%` : '') },
      ]} />
    </Section>
  )
}

function Payments({ w, tz, onCheck, checking, onAdd }) {
  return (
    <Section title='Payment history' description='Money added through Paystack, newest first. If you paid and it is not here as added, check it instead of paying again.'>
      <DataTable pageSize={25} rows={w.payments.map((p) => ({ ...p, id: p.reference }))} empty={<Empty title='No payments yet' action={onAdd ? 'Add Money' : undefined} onAction={onAdd} />} columns={[
        { key: 'created_at', label: 'Date', render: (p) => formatWhen(p.created_at, tz) }, { key: 'amount_kobo', label: 'Added', render: (p) => formatKobo(p.amount_kobo) }, { key: 'fee_kobo', label: 'Fee', render: (p) => formatKobo(p.fee_kobo) },
        { key: 'paid_kobo', label: 'You pay', render: (p) => formatKobo(p.paid_kobo) }, { key: 'status', label: 'Status', render: (p) => <StatusPill map={PAYMENTS} value={p.status} /> }, { key: 'reference', label: 'Reference', render: (p) => <Mono>{p.reference}</Mono> },
      ]} actions={(p) => (onCheck && p.purpose === 'business_wallet_topup' && canCheck(p.status) ? <GhostBtn disabled={checking} aria-label={`Check payment ${p.reference}`} onClick={() => onCheck(p.reference)}>Check payment</GhostBtn> : null)} />
    </Section>
  )
}

const WITHDRAWAL = { reserved: ['On its way', 'amber'], processing: ['On its way', 'amber'], completed: ['Completed', 'green'], failed: ['Failed', 'red'], reversed: ['Returned', 'red'], refunded: ['Returned', 'gray'] }
function Earnings({ w, tz, isOwner, businessId, withdrawals, onWithdraw, onMoved }) {
  const [moving, setMoving] = useState(false)
  return (
    <>
      <Section title='Earnings' description='What customers paid you on CareFindHub. It is your money to withdraw, and is never spent on CareHub services unless you move it.'
        actions={isOwner && <>{w.earnings_kobo > 0 && <TealBtn onClick={onWithdraw}>Withdraw</TealBtn>}{w.movable_kobo >= 10_000 && <GhostBtn size='md' onClick={() => setMoving(true)}>Move to wallet balance</GhostBtn>}</>}>
        <MetricGrid label='Earnings'>
          <StatCard icon={<Banknote />} label='Can be withdrawn' value={formatKobo(w.earnings_kobo)} />
          <StatCard icon={<Lock />} label='Not released yet' value={formatKobo(w.earnings_held_kobo)} sub='Until the service is completed' />
        </MetricGrid>
      </Section>
      <Section title='Withdrawals'>
        <DataTable pageSize={25} rows={withdrawals} empty={<Empty title='No withdrawals yet' />} columns={[
          { key: 'created_at', label: 'Date', render: (r) => formatWhen(r.created_at, tz) }, { key: 'amount', label: 'Amount', render: (r) => formatKobo(r.amount) }, { key: 'bank_name', label: 'Bank', render: (r) => `${r.bank_name} · ${r.account_number}` }, { key: 'status', label: 'Status', render: (r) => <StatusPill map={WITHDRAWAL} value={r.status} /> },
        ]} />
      </Section>
      {moving && <MoveDialog w={w} businessId={businessId} onClose={() => setMoving(false)} onMoved={(k) => { setMoving(false); onMoved(k) }} />}
    </>
  )
}

function MoveDialog({ w, businessId, onClose, onMoved }) {
  const [amount, setAmount] = useState('')
  const [pin, setPin] = useState('')
  const [needsPin, setNeedsPin] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(null) // pressing again after a lost answer repeats the same move, and never makes a second one
  const kobo = parseNaira(amount) ?? 0, most = Math.min(w.movable_kobo, w.limits.move_daily_kobo)
  async function move() {
    if (busy) return
    if (kobo < 10_000 || kobo > most) { setError(`Enter an amount from ₦100 to ${formatKobo(most)}.`); return }
    if (!/^\d{4,6}$/.test(pin)) { setError('Enter your withdrawal PIN.'); return }
    setBusy(true); setError('')
    if (request.current?.kobo !== kobo) request.current = { kobo, id: newUuid() }
    const out = await moveEarnings({ businessId, amountKobo: kobo, requestId: request.current.id, pin })
    if (out.ok) { onMoved(out.data.available_kobo); return }
    setNeedsPin(!!out.data?.needsPin); setError(out.data?.error || 'It could not be moved.'); setPin(''); setBusy(false)
  }
  return (
    <Modal show title='Move earnings to your wallet balance' onClose={busy ? () => {} : onClose} preventClose={busy}
      footer={<div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}><GhostBtn onClick={onClose} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={move} disabled={busy}>{busy ? 'Moving…' : 'Move'}</TealBtn></div>}>
      <Notice tone='warning'>Money you move can only be spent on CareHub services. It cannot be moved back or withdrawn.</Notice>
      <Input label='Amount in naira' inputMode='decimal' value={amount} onChange={setAmount} disabled={busy} helperText={`Up to ${formatKobo(most)}. No fee.`} style={{ marginBottom: 12 }} />
      <WithdrawalPinField pin={pin} onPinChange={setPin} needsPin={needsPin} disabled={busy} />
      <FormError message={error} />
    </Modal>
  )
}
