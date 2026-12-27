import { useState } from 'react'
import { Receipt } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Inp, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, Modal } from '../../components/ui'
import { fmt } from '../../lib/utils'
import { useLoad, Tabs, muted } from '../hospital/nursing/shared'
import { chargesByClient, chargeState } from './service'
import { useAction, listStyle, rowStyle, when, Note } from './shared'

// Charges of the laboratory or imaging. Money is taken at the POS, as an ordinary sale.
export default function BillingPanel({ kind, businessId, canConfigure, repository, toast, onBill }) {
  const [status, setStatus] = useState('unbilled')
  const [waive, setWaive] = useState(null) // { charge, reason }
  const { busy, run } = useAction(toast)
  const load = useLoad(() => repository.billing(businessId, status), `${businessId}/${status}`, { label: 'Billing' })
  const rows = (load.data || []).filter((c) => c.kind === kind && c.status === status)

  async function confirmWaive() {
    if (waive.reason.trim().length < 3) { toast('Enter the reason.', { type: 'warning' }); return }
    const ok = await run(() => repository.waive(waive.charge.id, waive.reason.trim()), 'Waived.')
    if (ok !== undefined) { setWaive(null); load.reload() }
  }
  async function addMissing() {
    const n = await run(() => repository.chargeUnpriced(businessId), (x) => (Number(x) ? `${x} charges added.` : 'Nothing to add: every test with a price has its charge.'))
    if (n !== undefined) load.reload()
  }

  return (
    <div>
      <Tabs tabs={[{ key: 'unbilled', label: 'To pay' }, { key: 'billed', label: 'Paid' }, { key: 'waived', label: 'Waived' }]} value={status} onChange={setStatus} label='Charges' idPrefix={`bill-${kind}`} />
      <div role='tabpanel' id={`bill-${kind}-panel`} aria-labelledby={`bill-${kind}-tab-${status}`}>
        {load.status === 'loading' && <Loading />}
        {load.status === 'error' && <ErrorState message={load.error} onRetry={load.reload} />}
        {load.status === 'ready' && !rows.length && <Empty icon={<Receipt size={40} />} message={status === 'unbilled' ? 'Nothing to pay.' : 'Nothing in the last 30 days.'} />}
        {load.status === 'ready' && status === 'unbilled' && (
          <ul style={listStyle} aria-label='Clients with tests to pay'>
            {chargesByClient(rows).map((g) => (
              <li key={g.clientId || g.regNo}>
                <Card style={{ padding: '14px 16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <div><strong style={{ color: theme.navy }}>{g.name}</strong> <span style={muted}>{g.regNo}</span></div>
                    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                      <strong style={{ color: theme.navy }}>{fmt(g.total)}</strong>
                      {onBill && g.clientId && <TealBtn onClick={() => onBill({ id: g.clientId, full_name: g.name })} aria-label={`Take payment from ${g.name}`}>Take payment</TealBtn>}
                    </div>
                  </div>
                  <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0 }}>
                    {g.charges.map((c) => (
                      <li key={c.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', borderTop: `1px solid ${theme.border}`, padding: '6px 0', flexWrap: 'wrap', fontSize: 13, color: theme.navy }}>
                        <span>{c.description} <span style={muted}>{when(c.created_at)}</span></span>
                        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{fmt(c.price)}
                          {canConfigure && <GhostBtn onClick={() => setWaive({ charge: c, reason: '' })} aria-label={`Waive ${c.description} for ${g.name}`}>Waive</GhostBtn>}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              </li>
            ))}
          </ul>
        )}
        {load.status === 'ready' && status !== 'unbilled' && (
          <ul style={listStyle}>
            {rows.map((c) => (
              <li key={c.id}>
                <Card style={rowStyle}>
                  <div>
                    <div style={{ fontWeight: 700, color: theme.navy }}>{c.description} · {c.client_name}</div>
                    <div style={muted}>{c.txn_no ? `Sale ${c.txn_no} · ${when(c.billed_at)}` : c.waived_reason}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Pill label={chargeState(c)} type={chargeState(c) === 'Paid' ? 'green' : 'amber'} /><strong style={{ color: theme.navy }}>{fmt(c.price)}</strong></div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!onBill && <Note>Payment is taken at the POS by someone whose role has it: choose the client there and their unpaid tests appear.</Note>}
      {canConfigure && status === 'unbilled' && (
        <div style={{ marginTop: 14 }}><GhostBtn onClick={addMissing} disabled={busy}>Charge earlier requests that had no price</GhostBtn><Note>Looks back 30 days, at today's prices.</Note></div>
      )}
      <Modal show={!!waive} onClose={() => { if (!busy) setWaive(null) }} title='Waive this charge?'
        footer={<><GhostBtn onClick={() => setWaive(null)} disabled={busy}>Cancel</GhostBtn><TealBtn onClick={confirmWaive} disabled={busy}>Waive charge</TealBtn></>}>
        {waive && <div style={{ display: 'grid', gap: 10 }}><div style={{ fontSize: 14 }}>{waive.charge.description}, {fmt(waive.charge.price)}. It cannot be charged again.</div>
          <Inp id='waive-reason' label='Reason *' value={waive.reason} onChange={(v) => setWaive((w) => ({ ...w, reason: v }))} /></div>}
      </Modal>
    </div>
  )
}
