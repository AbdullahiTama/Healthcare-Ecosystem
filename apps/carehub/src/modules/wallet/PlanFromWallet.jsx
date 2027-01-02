// "Pay from Business Wallet" beside the Paystack buttons in Settings. Not shown until the one wallet is in use. The server decides the
// price and the balance; what is shown here is only for the owner to read before confirming.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { GhostBtn, Modal, TealBtn } from '../../components/ui'
import { Details, FormError } from '../hr/components/common'
import { formatKobo } from '../bulk-sms/services/money'
import { newUuid } from '../../lib/uuid'
import { walletRepository } from './repositories'
import { fetchWalletState, payPlanFromWallet } from './topupApi'
import { addMoneyUrl } from './walletView'

export default function PlanFromWallet({ brand, monthly, yearly, disabled, onPaid, repo = walletRepository }) {
  const [balance, setBalance] = useState(null)
  const [months, setMonths] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(null) // pressing again after a lost answer repeats the same payment, and never makes a second one
  const navigate = useNavigate()
  const payer = brand?.parent_business_id || brand?.id // the plan belongs to the main business, and so does the wallet that pays
  useEffect(() => {
    let gone = false
    fetchWalletState().then((s) => (s.unified && payer ? repo.overview(payer) : null)).then((w) => { if (!gone && w?.unified) setBalance(w.available_kobo) }, () => {}) // Paystack is still there
    return () => { gone = true }
  }, [payer, repo])
  if (balance === null) return null

  const cost = (months === 12 ? yearly : monthly) * 100, short = cost - balance
  async function pay() {
    if (busy) return
    setBusy(true); setError('')
    if (request.current?.months !== months) request.current = { months, id: newUuid() }
    const out = await payPlanFromWallet({ months, requestId: request.current.id })
    setBusy(false)
    if (!out.ok) { setError(out.data?.error || 'The payment could not be made.'); return }
    request.current = null; setBalance(out.data.available_kobo); setMonths(0); onPaid(out.data.newExpiry)
  }
  return (
    <>
      <GhostBtn onClick={() => { setMonths(1); setError('') }} disabled={disabled} style={{ padding: '12px 20px' }}>Pay from Business Wallet ({formatKobo(balance)})</GhostBtn>
      <Modal show={months > 0} title='Pay from your Business Wallet' onClose={busy ? () => {} : () => setMonths(0)} preventClose={busy}
        footer={<div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}><GhostBtn onClick={() => setMonths(0)} disabled={busy}>Cancel</GhostBtn>
          {short > 0 ? <TealBtn onClick={() => navigate(addMoneyUrl({ next: '/dashboard/settings', needKobo: short }))}>Add Money</TealBtn> : <TealBtn onClick={pay} disabled={busy}>{busy ? 'Paying…' : `Pay ${formatKobo(cost)}`}</TealBtn>}</div>}>
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: '0 0 14px', display: 'grid', gap: 10 }}>
          <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>How long?</legend>
          {[[1, '1 month', monthly], [12, '12 months', yearly]].map(([m, label, price]) => <label key={m} style={{ fontSize: 13.5 }}><input type='radio' name='plan-months' checked={months === m} onChange={() => { setMonths(m); setError('') }} /> {label}: {formatKobo(price * 100)}</label>)}
        </fieldset>
        <Details items={[['Available balance', formatKobo(balance)], ['Balance after', short > 0 ? `Short by ${formatKobo(short)}` : formatKobo(-short)]]} />
        <FormError message={error} />
      </Modal>
    </>
  )
}
