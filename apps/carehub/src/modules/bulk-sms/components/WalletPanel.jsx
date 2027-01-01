import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Lock, RotateCcw, Wallet } from 'lucide-react'
import { DataTable, Empty, GhostBtn, Input, MetricGrid, StatCard, TealBtn } from '../../../components/ui'
import { FormError, Section, StatusPill, useResource } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { goToPaystack } from '../../wallet/topupApi'
import WithdrawalPinField from '../../wallet/WithdrawalPinField'
import { newUuid } from '../../../lib/uuid'
import { TRANSACTION_TYPES, formatKobo, formatWhen } from '../services/labels'
import { parseNaira } from '../services/money'
import { Notice, Row, View } from './shared'

const RECHARGE = { created: ['Not completed', 'gray'], pending: ['Waiting for payment', 'amber'], settled: ['Credited', 'green'], failed: ['Failed', 'red'], expired: ['Expired', 'gray'], verified: ['Being credited', 'blue'], needs_refund: ['Being checked', 'amber'], refunded: ['Refunded', 'gray'] }
// One price when both kinds of message cost the same, which is the usual case.
const priceText = (p) => (!p || (!p.promotional && !p.transactional) ? '' : p.promotional === p.transactional ? `One SMS part costs ${formatKobo(p.promotional)}. ` : `${[p.promotional && `One SMS part costs ${formatKobo(p.promotional)} for offers and news`, p.transactional && `${formatKobo(p.transactional)} for reminders and service messages`].filter(Boolean).join(', ')}. `)
const signed = (v) => (v > 0 ? `+${formatKobo(v)}` : formatKobo(v))

export default function WalletPanel({ businessId, repo, tz, showToast, onChanged, redirect = goToPaystack }) {
  const res = useResource(() => repo.wallet(businessId), [businessId, repo])
  const [older, setOlder] = useState({ rows: [], done: false, busy: false })
  const [verify, setVerify] = useState(null) // { reference, state: checking | done | waiting, message }
  const [bought, setBought] = useState(null) // the answer to a payment from the business wallet
  const asked = useRef('')

  async function check(reference) {
    setVerify({ reference, state: 'checking' })
    try {
      const r = await repo.verifyRecharge(businessId, reference)
      setVerify({ reference, state: 'done', message: r.repeated ? 'This payment is already in your SMS balance.' : `${formatKobo(r.credited_kobo)} was added to your SMS balance.` })
      setOlder({ rows: [], done: false, busy: false }); res.reload(); onChanged?.()
    } catch (e) { setVerify({ reference, state: 'waiting', message: e.message }) }
  }
  function paid(r) { setBought(r); setOlder({ rows: [], done: false, busy: false }); res.reload(); onChanged?.() }
  // Paystack returns with ?reference=. It stays in the address until the person leaves this tab: removing it is a navigation, which
  // remounts the page and would lose the answer. Asking again after a refresh is harmless.
  const reference = useSearchParams()[0].get('reference')
  useEffect(() => { if (reference && asked.current !== reference) { asked.current = reference; check(reference) } }, [reference]) // eslint-disable-line react-hooks/exhaustive-deps

  async function more(rows) {
    setOlder((o) => ({ ...o, busy: true }))
    try { const d = await repo.wallet(businessId, rows.at(-1).id); setOlder((o) => ({ rows: [...o.rows, ...d.transactions], done: d.transactions.length < 50, busy: false })) } catch (e) { setOlder((o) => ({ ...o, busy: false })); showToast(hrErrorMessage(e), { type: 'error' }) }
  }
  return (
    <View resource={res} loadingText='Loading your SMS credit…'>
      {(w) => {
        const rows = [...w.transactions, ...older.rows]
        return (
          <>
            {verify?.state === 'checking' && <Notice>Checking your payment with Paystack…</Notice>}
            {verify?.state === 'done' && <Notice tone='success'>{verify.message}</Notice>}
            {verify?.state === 'waiting' && <Notice tone='warning' action='Check again' onAction={() => check(verify.reference)}>{verify.message} If you paid, it is added automatically once Paystack confirms it.</Notice>}
            {bought && <Notice tone='success'>{formatKobo(bought.paid_kobo)} was paid from your business wallet, and {formatKobo(bought.credited_kobo)} was added to your SMS balance. Reference {bought.reference}.</Notice>}
            <Section title='SMS credit' description={`${priceText(w.prices)}Credit is for Bulk SMS only. It is separate from your business wallet and cannot be withdrawn.`}>
              <MetricGrid label='SMS credit'>
                <StatCard icon={<Wallet />} label='Available balance' value={formatKobo(w.available_kobo)} />
                <StatCard icon={<Lock />} label='Held for messages' value={formatKobo(w.reserved_kobo)} sub='Unused amounts come back' />
                <StatCard icon={<Wallet />} label='Bought' value={formatKobo(w.totals.recharged)} sub='All time' />
                <StatCard icon={<Wallet />} label='Used' value={formatKobo(w.totals.charged)} sub='All time' />
                <StatCard icon={<RotateCcw />} label='Given back' value={formatKobo(w.totals.refunded)} sub='All time' />
              </MetricGrid>
            </Section>
            <Recharge businessId={businessId} repo={repo} config={w.recharge} redirect={redirect} onPaid={paid} key={bought?.reference || 'new'} />
            <Section title='Purchases'>
              <DataTable pageSize={25} rows={w.recharges} empty={<Empty title='Nothing bought yet' />} columns={[
                { key: 'created_at', label: 'Date', render: (r) => formatWhen(r.created_at, tz) }, { key: 'package_name', label: 'Package', render: (r) => r.package_name || 'Custom amount' }, { key: 'amount_kobo', label: 'Paid', render: (r) => (r.source === 'business_wallet' ? `${formatKobo(r.amount_kobo)} from business wallet` : `${formatKobo(r.amount_kobo)} plus ${formatKobo(r.fee_kobo)} fee`) },
                { key: 'credit_kobo', label: 'SMS credit', render: (r) => formatKobo(r.credit_kobo) }, { key: 'status', label: 'Status', render: (r) => <StatusPill map={RECHARGE} value={r.credited_at ? 'settled' : r.status} /> }, { key: 'reference', label: 'Reference', render: (r) => <code style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>{r.reference}</code> },
              ]} actions={(r) => (w.recharge.allowed && r.source !== 'business_wallet' && !r.credited_at && ['created', 'pending'].includes(r.status) ? <GhostBtn aria-label={`Check payment ${r.reference}`} onClick={() => check(r.reference)}>Check payment</GhostBtn> : null)} />
            </Section>
            <Section title='Where your credit went' description='Every change to your SMS balance. Entries are never edited or deleted.'>
              <DataTable rows={rows} empty={<Empty title='Nothing yet' />} columns={[
                { key: 'created_at', label: 'Date', render: (t) => formatWhen(t.created_at, tz) }, { key: 'type', label: 'What', render: (t) => <span>{TRANSACTION_TYPES[t.type] || t.type}{t.campaign && <><br /><small>{t.campaign}</small></>}{t.type === 'adjustment' && t.reason ? <><br /><small>{t.reason}</small></> : null}</span> },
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

function Recharge({ businessId, repo, config, redirect, onPaid }) {
  const [choice, setChoice] = useState('')
  const [custom, setCustom] = useState('')
  const [method, setMethod] = useState('')
  const [rate, setRate] = useState(null)
  const [pin, setPin] = useState('')
  const [needsPin, setNeedsPin] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(null) // { for, id }: pressing again after a lost answer repeats the same purchase, and never makes a second one
  const paystack = config.enabled && config.allowed
  const wallet = config.wallet?.enabled && config.wallet.allowed ? config.wallet : null // the account owner only
  useEffect(() => { if (paystack) repo.feeRate(businessId).then((r) => setRate(r.fee_rate)).catch(() => setRate(null)) }, [paystack, businessId, repo])
  if (!config.allowed) return null
  if (!paystack && !wallet) return <Section title='Buy SMS credit' description='Credit cannot be bought right now.' />
  if (!config.packages.length && !config.custom) return <Section title='Buy SMS credit' description='No SMS packages are available yet.' />

  const pack = config.packages.find((p) => p.id === choice)
  const amount = pack ? pack.price_kobo : choice === 'custom' ? parseNaira(custom) : null
  const valid = !!pack || (amount != null && amount >= config.min_kobo && amount <= config.max_kobo)
  const fee = valid && rate != null ? Math.round(amount * rate) : null
  const from = !wallet ? 'paystack' : !paystack ? 'wallet' : method
  async function pay() {
    if (busy) return
    if (!valid) { setError(choice === 'custom' ? `Enter an amount from ${formatKobo(config.min_kobo)} to ${formatKobo(config.max_kobo)}.` : 'Choose a package.'); return }
    if (from === 'wallet' && amount > wallet.spendable_kobo) { setError(`Your business wallet can pay up to ${formatKobo(wallet.spendable_kobo)} right now.`); return }
    if (from === 'wallet' && !/^\d{4,6}$/.test(pin)) { setError('Enter your withdrawal PIN.'); return }
    setBusy(true); setError('')
    const what = { packageId: pack?.id, amountKobo: pack ? null : amount }
    if (from === 'paystack') {
      try { redirect((await repo.recharge(businessId, { ...what, callbackUrl: `${window.location.origin}/dashboard/bulk-sms?tab=wallet` })).authorization_url) } catch (e) { setError(e.message); setBusy(false) }
      return
    }
    const key = `${businessId}:${choice}:${amount}`
    if (request.current?.for !== key) request.current = { for: key, id: newUuid() }
    try {
      const r = await repo.payFromWallet(businessId, { ...what, requestId: request.current.id, pin })
      request.current = null
      onPaid(r)
    } catch (e) { setNeedsPin(e.code === 'pin_not_set'); setError(e.message); setPin(''); setBusy(false) }
  }
  return (
    <Section title='Buy SMS credit' description={wallet ? 'Credit is added after your payment is confirmed. It can only be used for Bulk SMS and cannot be moved back.' : 'You pay on Paystack. Credit is added only after Paystack confirms the payment.'}>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 8 }}>
        <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>SMS package</legend>
        {config.packages.map((p) => <label key={p.id} style={{ fontSize: 13.5 }}><input type='radio' name='sms-package' checked={choice === p.id} onChange={() => setChoice(p.id)} /> <strong>{p.name}</strong>: pay {formatKobo(p.price_kobo)}, get {formatKobo(p.credit_kobo)} of SMS credit</label>)}
        {config.custom && <label style={{ fontSize: 13.5 }}><input type='radio' name='sms-package' checked={choice === 'custom'} onChange={() => setChoice('custom')} /> <strong>Another amount</strong></label>}
      </fieldset>
      {choice === 'custom' && <Input label='Amount in naira' inputMode='decimal' value={custom} onChange={setCustom} disabled={busy} style={{ maxWidth: 260, marginTop: 10 }} helperText={`From ${formatKobo(config.min_kobo)} to ${formatKobo(config.max_kobo)}.`} />}
      {wallet && paystack && (
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: '14px 0 0', display: 'grid', gap: 8 }}>
          <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>Pay with</legend>
          <label style={{ fontSize: 13.5 }}><input type='radio' name='sms-pay-with' checked={method === 'paystack'} onChange={() => { setMethod('paystack'); setError('') }} /> <strong>Paystack</strong>: card, transfer or USSD, plus a processing fee</label>
          <label style={{ fontSize: 13.5 }}><input type='radio' name='sms-pay-with' checked={method === 'wallet'} onChange={() => { setMethod('wallet'); setError('') }} /> <strong>Business wallet</strong>: {formatKobo(wallet.spendable_kobo)} can be used, no fee</label>
        </fieldset>
      )}
      {from === 'wallet' && (
        <div style={{ maxWidth: 360, marginTop: 12 }}>
          {!paystack && <p style={{ fontSize: 13, margin: '0 0 8px' }}>Paid from your business wallet. {formatKobo(wallet.spendable_kobo)} can be used.</p>}
          {wallet.spendable_kobo < wallet.balance_kobo && <Notice tone='warning'>{formatKobo(wallet.balance_kobo - wallet.spendable_kobo)} of your wallet balance cannot be used here until CareHub has checked its record.</Notice>}
          <WithdrawalPinField pin={pin} onPinChange={setPin} needsPin={needsPin} disabled={busy} />
        </div>
      )}
      {valid && from === 'paystack' && <p role='status' style={{ fontSize: 13 }}>{fee == null ? 'A processing fee is added at payment.' : `Processing fee ${formatKobo(fee)}. You pay ${formatKobo(amount + fee)}.`}</p>}
      <FormError message={error} />
      <Row style={{ marginTop: 12 }}><TealBtn onClick={pay} disabled={busy || !choice || !from}>{from === 'wallet' ? (busy ? 'Paying…' : valid ? `Pay ${formatKobo(amount)} from business wallet` : 'Pay from business wallet') : busy ? 'Opening Paystack…' : from ? 'Pay with Paystack' : 'Pay'}</TealBtn></Row>
    </Section>
  )
}
