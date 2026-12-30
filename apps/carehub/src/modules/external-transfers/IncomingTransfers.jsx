import { useCallback, useEffect, useState } from 'react'
import { PackageOpen } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Pill, Loading, Empty, ErrorState, Inp, TealBtn } from '../../components/ui'
import { fmtDate } from '../../lib/utils'
import { externalTransferRepository as repo } from './repository'
import { STATUS, isOpen, naira, outstanding } from './rules'
import { useAction } from './useAction'
import ReceiptForm from './ReceiptForm'

const { navy, gray500, gray600, danger, border } = theme

// Goods other CareHub businesses sent to this one on consignment, opened with a code from the sender. They stay the sender's
// goods, so they are not added to this business's inventory.
export default function IncomingTransfers({ brand, canManage, showToast }) {
  const [rows, setRows] = useState(null)
  const [failed, setFailed] = useState(false)
  const [code, setCode] = useState('')
  const [openId, setOpenId] = useState(null)
  const { busy, error, setError, run } = useAction()
  const load = useCallback(() => { setFailed(false); return repo.incoming(brand.id).then((r) => setRows(r || [])).catch((e) => { console.error('[external transfers] incoming:', e?.message); setFailed(true) }) }, [brand.id])
  useEffect(() => { load() }, [load])

  async function claim(e) {
    e.preventDefault()
    if (code.replace(/[^0-9a-z]/gi, '').length !== 16) { setError('Enter the 16 letters and numbers of the code.'); return }
    const r = await run('claim', code, () => repo.claim(brand.id, code))
    if (r) { setCode(''); showToast(`${r.reference} added.`, { type: 'success' }); load() }
  }
  async function confirm(t, d) {
    const r = await run('acknowledge', { id: t.id, d }, (key) => repo.acknowledge(brand.id, t.id, d, key))
    if (r) { setOpenId(null); showToast('Receipt confirmed. The sender can see it.', { type: 'success' }); load() }
  }
  return (
    <div>
      {canManage && (
        <form onSubmit={claim} aria-label='Enter a code' style={{ display: 'flex', gap: 10, alignItems: 'end', flexWrap: 'wrap', marginBottom: 14 }}>
          <div style={{ flex: '1 1 240px', maxWidth: 360 }}><Inp label='Enter a code from a business that sent you goods' value={code} onChange={setCode} placeholder='XXXX-XXXX-XXXX-XXXX' autoComplete='off' /></div>
          <TealBtn type='submit' disabled={busy || !code.trim()}>Open transfer</TealBtn>
        </form>
      )}
      {!openId && error && <div role='alert' style={{ fontSize: 13, color: danger, marginBottom: 12 }}>{error}</div>}
      {failed ? <ErrorState message="We couldn't load these transfers. Check your connection and try again." onRetry={load} /> : !rows ? <Loading text='Loading…' />
        : !rows.length ? <Empty icon={<PackageOpen size={40} aria-hidden='true' />} title='Nothing received yet' description='When another CareHub business sends you goods on consignment, it can give you a code to confirm them here.' />
        : <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>{rows.map((t) => (
          <li key={t.id}><Card style={{ padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
              <div><strong style={{ color: navy }}>From {t.sender}</strong><div style={{ fontSize: 12.5, color: gray500 }}>{t.reference} · {fmtDate(t.transfer_date)}</div></div>
              <Pill label={STATUS[t.status]?.label || t.status} type={STATUS[t.status]?.pill} />
            </div>
            {t.lines.map((l) => <div key={l.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', borderTop: `1px solid ${border}`, marginTop: 8, paddingTop: 8, fontSize: 13, color: gray600 }}>
              <span style={{ color: navy }}>{l.product_name}{l.batch_number ? ` · batch ${l.batch_number}` : ''}{l.expiry_date ? ` · exp ${fmtDate(l.expiry_date)}` : ''}</span>
              <span>{l.qty} sent at {naira(l.settlement_price)} each{isOpen(t) ? ` · ${l.held} left with you, ${l.sold} sold, ${l.returned + l.return_pending} returned` : ''}</span></div>)}
            {isOpen(t) && <div style={{ fontSize: 13, color: gray600, marginTop: 10 }}>To pay the sender: <strong style={{ color: navy }}>{naira(Math.max(0, outstanding(t)))}</strong> of {naira(t.amount_due)} for the units recorded as sold.</div>}
            {['dispatched', 'awaiting_receipt'].includes(t.status) && canManage && <div style={{ marginTop: 12 }}>{openId === t.id
              ? <ReceiptForm referenceLabel='Your reference' lines={t.lines} busy={busy} error={error} onCancel={() => { setOpenId(null); setError('') }} onSubmit={(d) => confirm(t, d)} />
              : <TealBtn onClick={() => { setError(''); setOpenId(t.id) }}>Confirm receipt</TealBtn>}</div>}
          </Card></li>))}</ul>}
    </div>
  )
}
