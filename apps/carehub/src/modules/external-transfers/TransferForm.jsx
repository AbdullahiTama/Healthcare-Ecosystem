import { useEffect, useId, useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Modal, Inp, Sel, Textarea, GhostBtn, TealBtn } from '../../components/ui'
import { todayDate } from '../../lib/utils'
import { filterBySearchAndCategory } from '../inventory/inventoryFilters'
import { externalTransferRepository as repo } from './repository'
import { formPayload, formProblem, lineProblem, naira } from './rules'
import { useAction } from './useAction'

const { navy, gray500, gray600, border, tealDeep, danger } = theme
const isTracked = (p) => (p?.tracking_mode || 'none') !== 'none'
const toLine = (p) => ({ product_id: p.id, name: p.name, available: Number(p.stock) || 0, cost: p.cost_price, price: p.price, qty: '', settlement_price: '', needsBatch: isTracked(p), batch_id: '' })

// Create or edit a transfer that has not left yet. Saving moves no stock.
export default function TransferForm({ brand, products, canSeeCost, transfer = null, onClose, onSaved }) {
  const uid = useId()
  const [form, setForm] = useState(() => (transfer ? {
    party: { name: transfer.party_name, address: transfer.party_address || '', contact_name: transfer.contact_name || '', phone: transfer.contact_phone || '', email: transfer.contact_email || '' },
    transfer_date: transfer.transfer_date, notes: transfer.notes || '',
    lines: transfer.lines.map((l) => {
      const p = products.find((x) => x.id === l.product_id)
      return { ...toLine(p || { id: l.product_id, name: l.product_name, stock: 0 }), qty: String(l.qty), settlement_price: String(l.settlement_price), batch_id: l.batch_id || '' }
    }),
  } : { party: { name: '', address: '', contact_name: '', phone: '', email: '' }, transfer_date: todayDate(), notes: '', lines: [] }))
  const [known, setKnown] = useState([])
  const [batches, setBatches] = useState({})
  const [search, setSearch] = useState('')
  const [checked, setChecked] = useState(false)
  const { busy, error, setError, run } = useAction()

  useEffect(() => { repo.businesses(brand.id).then((r) => setKnown(r || [])).catch((e) => console.error('[external transfers] businesses:', e?.message)) }, [brand.id])
  const tracked = form.lines.filter((l) => l.needsBatch).map((l) => l.product_id).join()
  useEffect(() => {
    for (const id of new Set(tracked.split(',').filter(Boolean))) {
      repo.batches(brand.id, id).then((r) => setBatches((b) => ({ ...b, [id]: r || [] }))).catch((e) => { console.error('[external transfers] batches:', e?.message); setError('The batches could not be loaded. Close this and try again.') })
    }
  }, [tracked, brand.id]) // eslint-disable-line react-hooks/exhaustive-deps -- setError only sets state

  const found = useMemo(() => (search.trim() ? filterBySearchAndCategory(products, { search }).filter((p) => (p.cat || p.category) !== 'Services' && Number(p.stock) > 0).slice(0, 8) : []), [products, search])
  const setParty = (k, v) => setForm((f) => {
    const match = k === 'name' && known.find((b) => b.name.trim().toLowerCase() === v.trim().toLowerCase())
    return { ...f, party: match ? { name: v, address: match.address || '', contact_name: match.contact_name || '', phone: match.phone || '', email: match.email || '' } : { ...f.party, [k]: v } }
  })
  const setLine = (i, patch) => setForm((f) => ({ ...f, lines: f.lines.map((l, x) => (x === i ? { ...l, ...patch } : l)) }))
  const add = (p) => { if (isTracked(p) || !form.lines.some((l) => l.product_id === p.id)) setForm((f) => ({ ...f, lines: [...f.lines, toLine(p)] })); setSearch('') }
  const total = form.lines.reduce((n, l) => n + (lineProblem(l) ? 0 : Number(l.qty) * Number(l.settlement_price)), 0)

  async function save() {
    setChecked(true)
    const problem = formProblem(form)
    if (problem) { setError(problem); return }
    const data = formPayload(form)
    const r = await run('save', { id: transfer?.id, data }, (key) => repo.save(brand.id, transfer?.id || null, data, key))
    if (r) onSaved(r)
  }

  return (
    <Modal show onClose={onClose} preventBackdropClose title={transfer ? `Edit ${transfer.reference}` : 'New external transfer'} size='xl'
      footer={<><GhostBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>Cancel</GhostBtn>
        <TealBtn onClick={save} disabled={busy} aria-busy={busy} style={{ flex: 1, padding: 12 }}>{busy ? 'Saving…' : 'Save draft'}</TealBtn></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <section aria-label='Receiving business'>
          <h3 style={{ margin: '0 0 10px', fontSize: 14, color: navy }}>Receiving business</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 12 }}>
            <Inp label='Business name' required value={form.party.name} onChange={(v) => setParty('name', v)} list={uid + 'known'} helperText='An independent business, not one of your branches.' />
            <Inp label='Address' value={form.party.address} onChange={(v) => setParty('address', v)} />
            <Inp label='Contact person' value={form.party.contact_name} onChange={(v) => setParty('contact_name', v)} />
            <Inp label='Phone' type='tel' value={form.party.phone} onChange={(v) => setParty('phone', v)} />
            <Inp label='Email' type='email' value={form.party.email} onChange={(v) => setParty('email', v)} />
            <Inp label='Transfer date' type='date' value={form.transfer_date} onChange={(v) => setForm((f) => ({ ...f, transfer_date: v }))} />
          </div>
          <datalist id={uid + 'known'}>{known.map((b) => <option key={b.id} value={b.name} />)}</datalist>
        </section>

        <section aria-label='Products'>
          <h3 style={{ margin: '0 0 10px', fontSize: 14, color: navy }}>Products</h3>
          <div style={{ position: 'relative' }}>
            <Search size={15} aria-hidden='true' style={{ position: 'absolute', left: 12, top: 15, color: gray500 }} />
            <input type='search' aria-label='Find a product to add' value={search} onChange={(e) => setSearch(e.target.value)} placeholder='Search name, generic name or barcode...'
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (found.length === 1) add(found[0]) } }}
              style={{ width: '100%', minHeight: 44, boxSizing: 'border-box', padding: '10px 12px 10px 34px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 14 }} />
          </div>
          {search.trim() && (
            <ul aria-label='Matching products' style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, border: `1px solid ${border}`, borderRadius: theme.radius.md, background: 'white', overflow: 'hidden' }}>
              {found.map((p) => (
                <li key={p.id}><button type='button' onClick={() => add(p)} style={{ width: '100%', minHeight: 44, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '8px 12px', border: 'none', borderBottom: `1px solid ${border}`, background: 'white', cursor: 'pointer', textAlign: 'left', fontSize: 13, color: navy }}>
                  <span>{p.name}</span><span style={{ color: gray500, whiteSpace: 'nowrap' }}>{p.stock} available</span></button></li>
              ))}
              {!found.length && <li style={{ padding: 12, fontSize: 13, color: gray500 }}>No product in stock matches.</li>}
            </ul>
          )}
          {form.lines.map((l, i) => {
            const problem = checked ? lineProblem(l) : ''
            const options = batches[l.product_id] || []
            return (
              <div key={l.product_id + '-' + i} role='group' aria-label={l.name} style={{ marginTop: 10, padding: 12, border: `1px solid ${problem ? danger : border}`, borderRadius: theme.radius.md, background: 'white' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, color: navy, overflowWrap: 'anywhere' }}>{l.name}</div>
                    <div style={{ fontSize: 12, color: gray600, marginTop: 2 }}>{l.available} available{canSeeCost && l.cost != null ? ` · Cost ${naira(l.cost)}` : ''} · Selling price {naira(l.price)}</div>
                  </div>
                  <button type='button' onClick={() => setForm((f) => ({ ...f, lines: f.lines.filter((_, x) => x !== i) }))} aria-label={`Remove ${l.name}`} style={{ width: 40, height: 40, flexShrink: 0, border: 'none', background: 'none', color: gray500, cursor: 'pointer' }}><X size={16} aria-hidden='true' /></button>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10, marginTop: 8, alignItems: 'end' }}>
                  {l.needsBatch && <Sel label='Batch' required value={l.batch_id} onChange={(v) => setLine(i, { batch_id: v, available: options.find((b) => b.id === v)?.quantity ?? l.available })}
                    options={options.map((b) => ({ value: b.id, label: `${b.batch_number || 'No number'} · ${b.quantity} left${b.expiry_date ? ' · exp ' + b.expiry_date : ''}` }))} />}
                  <Inp label='Quantity' required type='number' min='1' value={l.qty} onChange={(v) => setLine(i, { qty: v })} />
                  <Inp label='Settlement price each (₦)' required type='number' min='0' step='0.01' value={l.settlement_price} onChange={(v) => setLine(i, { settlement_price: v })} />
                  <div style={{ fontSize: 13, color: gray600, paddingBottom: 12 }}>{lineProblem(l) ? '' : <>If all sold: <strong style={{ color: tealDeep }}>{naira(l.qty * l.settlement_price)}</strong></>}</div>
                </div>
                {problem && <div role='alert' style={{ fontSize: 12, color: danger, marginTop: 6 }}>{problem}</div>}
              </div>
            )
          })}
          <p style={{ fontSize: 12.5, color: gray600, margin: '10px 0 0' }}>The settlement price is what they pay you for each unit they sell.{total > 0 ? ` All products: ${naira(total)} if everything sells.` : ''}</p>
        </section>
        <Textarea label='Notes (only your business sees these)' value={form.notes} onChange={(v) => setForm((f) => ({ ...f, notes: v }))} />
        {error && <div role='alert' style={{ fontSize: 13, color: danger }}>{error}</div>}
      </div>
    </Modal>
  )
}
