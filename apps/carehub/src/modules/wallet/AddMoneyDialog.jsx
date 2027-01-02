// The one place money is added to a business wallet, whichever page sent the owner here. The server sets the limits and the fee, and
// the wallet is credited only after Paystack confirms the exact amount.
import { useEffect, useState } from 'react'
import { initiateWalletTopup, goToPaystack, fetchTopupFeeRate, MIN_TOPUP_KOBO, MAX_TOPUP_KOBO } from './topupApi'
import { suggestedAmounts } from './walletView'
import { formatKobo, parseNaira } from '../bulk-sms/services/money'
import { theme } from '../../styles/theme'
import { Card, Inp, GhostBtn, TealBtn } from '../../components/ui'

const { tealDeep, tealMist, navy, gray600, gray500, border } = theme

export default function AddMoneyDialog({ limits, branchId, next, suggestedKobo = 0, showToast, onClose }) {
  const min = limits?.min_kobo || MIN_TOPUP_KOBO, max = limits?.max_kobo || MAX_TOPUP_KOBO
  const choices = suggestedAmounts({ min, max, need: suggestedKobo })
  const [amount, setAmount] = useState(suggestedKobo > 0 && choices[0] ? String(choices[0] / 100) : '')
  const [starting, setStarting] = useState(false)
  // The processing fee rate as the server reports it (null until known; the server decides the charge).
  const [rate, setRate] = useState(null)
  useEffect(() => {
    let cancelled = false
    fetchTopupFeeRate().then((out) => {
      const r = out?.data?.fee_rate
      if (!cancelled && out?.ok && typeof r === 'number' && r >= 0 && r <= 1) setRate(r)
    })
    return () => { cancelled = true }
  }, [])

  const kobo = parseNaira(amount) ?? 0
  const valid = kobo >= min && kobo <= max
  const range = `Enter an amount between ${formatKobo(min)} and ${formatKobo(max)}.`
  const percent = rate === null ? 0 : Math.round(rate * 1000) / 10
  const fee = Math.round(kobo * (rate || 0))

  async function start() {
    if (starting) return
    if (!valid) { showToast(range, { type: 'warning' }); return }
    setStarting(true)
    const callbackUrl = `${window.location.origin}/dashboard/wallet${next ? `?next=${encodeURIComponent(next)}` : ''}`
    const out = await initiateWalletTopup({ amountKobo: kobo, callbackUrl, branchId })
    if (out.ok && out.data.authorization_url) { goToPaystack(out.data.authorization_url); return }
    showToast(out.sessionExpired ? 'Please log in again.' : out.networkError ? 'Network error. Please check your connection.' : out.data.error || 'Could not start payment.', { type: out.sessionExpired ? 'warning' : 'error' })
    setStarting(false)
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Top up wallet" onKeyDown={(e) => { if (e.key === 'Escape' && !starting) onClose() }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
      <Card style={{ maxWidth: '420px', width: '100%', padding: '24px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ fontSize: '16px', fontWeight: '800', color: navy, marginBottom: '12px' }}>Add money</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div role="group" aria-label="Suggested amounts" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {choices.map((c) => {
              const on = c === kobo
              return <button key={c} type="button" aria-pressed={on} disabled={starting} onClick={() => setAmount(String(c / 100))} style={{ padding: '9px 14px', minHeight: 40, borderRadius: theme.radius.full, border: `1px solid ${on ? tealDeep : border}`, background: on ? tealDeep : 'white', color: on ? 'white' : gray600, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>{formatKobo(c)}</button>
            })}
          </div>
          <Inp id="topup-amount" label="Amount (₦)" type="number" inputMode="decimal" value={amount} onChange={setAmount} placeholder="e.g. 5000" min={min / 100} max={max / 100} helperText={amount !== '' && !valid ? range : undefined} disabled={starting} autoFocus required />
          <div style={{ fontSize: '12.5px', color: gray600 }}><strong>Payment method:</strong> Paystack (card, bank transfer or USSD)</div>
          {valid && rate > 0 && (
            <div role="status" aria-live="polite" style={{ fontSize: '12.5px', color: gray600, background: tealMist, borderRadius: '10px', padding: '10px 12px', lineHeight: 1.7 }}>
              <div>Wallet receives: <strong>{formatKobo(kobo)}</strong></div>
              <div>Processing fee ({percent}%): <strong>{formatKobo(fee)}</strong></div>
              <div>You pay: <strong>{formatKobo(kobo + fee)}</strong></div>
            </div>
          )}
          {rate > 0 && !valid && <div style={{ fontSize: '12px', color: gray500 }}>A {percent}% processing fee is added to the amount at checkout.</div>}
          {limits?.unified && <div style={{ fontSize: '12px', color: gray500 }}>This money pays for CareHub services such as Bulk SMS and your plan. It cannot be withdrawn to a bank.</div>}
          <div style={{ display: 'flex', gap: '10px', marginTop: '8px' }}>
            <GhostBtn onClick={onClose} disabled={starting} style={{ flex: 1, padding: '12px' }}>Cancel</GhostBtn>
            <TealBtn onClick={start} disabled={!valid || starting} style={{ flex: 1, padding: '12px', opacity: (!valid || starting) ? 0.6 : 1 }}>{starting ? 'Opening Paystack...' : 'Continue'}</TealBtn>
          </div>
        </div>
      </Card>
    </div>
  )
}
