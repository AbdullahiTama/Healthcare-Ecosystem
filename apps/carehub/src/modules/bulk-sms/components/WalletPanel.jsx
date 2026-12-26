import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Lock, RotateCcw, Wallet } from 'lucide-react'
import { DataTable, Empty, GhostBtn, Input, MetricGrid, StatCard, TealBtn } from '../../../components/ui'
import { FormError, Section, StatusPill, useResource } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { goToPaystack } from '../../wallet/topupApi'
import { TRANSACTION_TYPES, formatKobo, formatWhen } from '../services/labels'
import { parseNaira } from '../services/money'
import { Notice, Row, View } from './shared'

const RECHARGE = { created: ['Not completed', 'gray'], pending: ['Waiting for payment', 'amber'], settled: ['Credited', 'green'], failed: ['Failed', 'red'], expired: ['Expired', 'gray'], verified: ['Being credited', 'blue'], needs_refund: ['Being checked', 'amber'], refunded: ['Refunded', 'gray'] }
const signed = (v) => (v > 0 ? `+${formatKobo(v)}` : formatKobo(v))

export default function WalletPanel({ businessId, repo, tz, showToast, onChanged, redirect = goToPaystack }) {
  const res = useResource(() => repo.wallet(businessId), [businessId, repo])
  const [older, setOlder] = useState({ rows: [], done: false, busy: false })
  const [verify, setVerify] = useState(null) // { reference, state: checking | done | waiting, message }
  const asked = useRef('')

  async function check(reference) {
    setVerify({ reference, state: 'checking' })
    try {
      const r = await repo.verifyRecharge(businessId, reference)
      setVerify({ reference, state: 'done', message: r.repeated ? 'This payment is already in your SMS balance.' : `${formatKobo(r.credited_kobo)} was added to your SMS balance.` })
      setOlder({ rows: [], done: false, busy: false }); res.reload(); onChanged?.()
    } catch (e) { setVerify({ reference, state: 'waiting', message: e.message }) }
  }
  // Paystack returns with ?reference=. It stays in the address until the person leaves this tab: removing it is a navigation, which
  // remounts the page and would lose the answer. Asking again after a refresh is harmless.
  const reference = useSearchParams()[0].get('reference')
  useEffect(() => { if (reference && asked.current !== reference) { asked.current = reference; check(reference) } }, [reference]) // eslint-disable-line react-hooks/exhaustive-deps

  async function more(rows) {
    setOlder((o) => ({ ...o, busy: true }))
    try { const d = await repo.wallet(businessId, rows.at(-1).id); setOlder((o) => ({ rows: [...o.rows, ...d.transactions], done: d.transactions.length < 50, busy: false })) } catch (e) { setOlder((o) => ({ ...o, busy: false })); showToast(hrErrorMessage(e), { type: 'error' }) }
  }
  return (
    <View resource={res} loadingText='Loading your SMS wallet…'>
      {(w) => {
        const rows = [...w.transactions, ...older.rows]
        return (
          <>
            {verify?.state === 'checking' && <Notice>Checking your payment with Paystack…</Notice>}
            {verify?.state === 'done' && <Notice tone='success'>{verify.message}</Notice>}
            {verify?.state === 'waiting' && <Notice tone='warning' action='Check again' onAction={() => check(verify.reference)}>{verify.message} If you paid, it is added automatically once Paystack confirms it.</Notice>}
            <Section title='SMS balance' description='Prepaid credit for Bulk SMS only. It is not your business wallet and cannot be withdrawn or used for your subscription.'>
              <MetricGrid label='SMS balance'>
                <StatCard icon={<Wallet />} label='Available' value={formatKobo(w.available_kobo)} />
                <StatCard icon={<Lock />} label='Held for campaigns' value={formatKobo(w.reserved_kobo)} />
                <StatCard icon={<Wallet />} label='Recharged' value={formatKobo(w.totals.recharged)} sub='All time' />
                <StatCard icon={<Wallet />} label='Spent' value={formatKobo(w.totals.charged)} sub='All time' />
                <StatCard icon={<RotateCcw />} label='Refunded' value={formatKobo(w.totals.refunded)} sub='All time' />
              </MetricGrid>
            </Section>
            <Recharge businessId={businessId} repo={repo} config={w.recharge} redirect={redirect} />
            <Section title='Recharge history'>
              <DataTable pageSize={25} rows={w.recharges} empty={<Empty title='No recharges yet' />} columns={[
                { key: 'created_at', label: 'Date', render: (r) => formatWhen(r.created_at, tz) }, { key: 'package_name', label: 'Package', render: (r) => r.package_name || 'Custom amount' }, { key: 'amount_kobo', label: 'Paid', render: (r) => `${formatKobo(r.amount_kobo)} plus ${formatKobo(r.fee_kobo)} fee` },
                { key: 'credit_kobo', label: 'SMS credit', render: (r) => formatKobo(r.credit_kobo) }, { key: 'status', label: 'Status', render: (r) => <StatusPill map={RECHARGE} value={r.credited_at ? 'settled' : r.status} /> }, { key: 'reference', label: 'Reference', render: (r) => <code style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>{r.reference}</code> },
              ]} actions={(r) => (w.recharge.allowed && !r.credited_at && ['created', 'pending'].includes(r.status) ? <GhostBtn aria-label={`Check payment ${r.reference}`} onClick={() => check(r.reference)}>Check payment</GhostBtn> : null)} />
            </Section>
            <Section title='Transactions' description='Every change to your SMS balance. Entries are never edited or deleted.'>
              <DataTable rows={rows} empty={<Empty title='No transactions yet' />} columns={[
                { key: 'created_at', label: 'Date', render: (t) => formatWhen(t.created_at, tz) }, { key: 'type', label: 'What', render: (t) => <span>{TRANSACTION_TYPES[t.type] || t.type}{t.type === 'adjustment' && t.reason ? <><br /><small>{t.reason}</small></> : null}</span> },
                { key: 'available_delta_kobo', label: 'Available', render: (t) => signed(t.available_delta_kobo) }, { key: 'reserved_delta_kobo', label: 'Held', render: (t) => signed(t.reserved_delta_kobo) }, { key: 'available_after_kobo', label: 'Balance after', render: (t) => formatKobo(t.available_after_kobo) }, { key: 'actor', label: 'By', render: (t) => t.actor || 'System' },
              ]} />
              {rows.length >= 50 && !older.done && <Row style={{ justifyContent: 'center', marginTop: 12 }}><GhostBtn disabled={older.busy} onClick={() => more(rows)}>{older.busy ? 'Loading…' : 'Show older'}</GhostBtn></Row>}
            </Section>
          </>
        )
      }}
    </View>
  )
}

function Recharge({ businessId, repo, config, redirect }) {
  const [choice, setChoice] = useState('')
  const [custom, setCustom] = useState('')
  const [rate, setRate] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const live = config.enabled && config.allowed
  useEffect(() => { if (live) repo.feeRate(businessId).then((r) => setRate(r.fee_rate)).catch(() => setRate(null)) }, [live, businessId, repo])
  if (!config.allowed) return null
  if (!config.enabled) return <Section title='Recharge' description='SMS recharges are not open for your business yet. CareHub will let you know when they are.' />
  if (!config.packages.length && !config.custom) return <Section title='Recharge' description='No SMS packages are available yet.' />

  const pack = config.packages.find((p) => p.id === choice)
  const amount = pack ? pack.price_kobo : choice === 'custom' ? parseNaira(custom) : null
  const valid = !!pack || (amount != null && amount >= config.min_kobo && amount <= config.max_kobo)
  const fee = valid && rate != null ? Math.round(amount * rate) : null
  async function pay() {
    if (!valid || busy) { if (!valid) setError(choice === 'custom' ? `Enter an amount from ${formatKobo(config.min_kobo)} to ${formatKobo(config.max_kobo)}.` : 'Choose a package.'); return }
    setBusy(true); setError('')
    try { redirect((await repo.recharge(businessId, { packageId: pack?.id, amountKobo: pack ? null : amount, callbackUrl: `${window.location.origin}/dashboard/bulk-sms?tab=wallet` })).authorization_url) } catch (e) { setError(e.message); setBusy(false) }
  }
  return (
    <Section title='Recharge' description='You pay on Paystack. Credit is added only after Paystack confirms the payment.'>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>SMS package</legend>
        {config.packages.map((p) => <label key={p.id} style={{ fontSize: 13.5 }}><input type='radio' name='sms-package' checked={choice === p.id} onChange={() => setChoice(p.id)} /> <strong>{p.name}</strong>: pay {formatKobo(p.price_kobo)}, get {formatKobo(p.credit_kobo)} of SMS credit</label>)}
        {config.custom && <label style={{ fontSize: 13.5 }}><input type='radio' name='sms-package' checked={choice === 'custom'} onChange={() => setChoice('custom')} /> <strong>Another amount</strong></label>}
      </fieldset>
      {choice === 'custom' && <Input label='Amount in naira' inputMode='decimal' value={custom} onChange={setCustom} style={{ maxWidth: 260, marginTop: 10 }} helperText={`From ${formatKobo(config.min_kobo)} to ${formatKobo(config.max_kobo)}.`} />}
      {valid && <p role='status' style={{ fontSize: 13 }}>{fee == null ? 'A processing fee is added at payment.' : `Processing fee ${formatKobo(fee)}. You pay ${formatKobo(amount + fee)}.`}</p>}
      <FormError message={error} />
      <Row style={{ marginTop: 12 }}><TealBtn onClick={pay} disabled={busy || !choice}>{busy ? 'Opening Paystack…' : 'Pay with Paystack'}</TealBtn></Row>
    </Section>
  )
}
