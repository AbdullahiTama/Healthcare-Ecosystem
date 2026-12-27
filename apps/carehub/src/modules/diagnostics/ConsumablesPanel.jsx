import { useState } from 'react'
import { Boxes, X } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Inp, Sel, TealBtn, GhostBtn, Loading, Empty, ErrorState } from '../../components/ui'
import { blankEntry, entryBase, entryPayload, enteredText } from '../../lib/productUnits'
import { useProductUnits } from '../inventory/useProductUnits'
import UnitQuantity from '../inventory/components/UnitQuantity'
import { useLoad, sectionTitle, muted } from '../hospital/nursing/shared'
import { KINDS, shortageText } from './service'
import { useAction, listStyle, rowStyle, when, Note } from './shared'

// What one test or scan uses, from the products in Inventory; the database takes it from stock once per test.
export default function ConsumablesPanel({ kind, businessId, services, products, canConfigure, repository, toast }) {
  const K = KINDS[kind]
  const { unitsOf } = useProductUnits(businessId)
  const load = useLoad(async () => {
    const [items, short] = await Promise.all([repository.consumables(businessId), repository.shortages(businessId, kind)])
    return { items: items || [], short: short || [] }
  }, `${businessId}/${kind}`, { label: 'Consumables' })
  const [edit, setEdit] = useState(null) // { service, rows: [{ product_id, name, entry | saved }] }
  const [find, setFind] = useState('')
  const { busy, run } = useAction(toast)
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const { items, short } = load.data
  const of = (id) => items.filter((i) => i.service_id === id)
  const text = (i) => `${i.product?.name || 'Product'}: ${enteredText(i.entered) || i.qty}`
  const matches = find.trim().length < 2 ? [] : (products || []).filter((p) => (p.cat || p.category) !== 'Services' && p.name.toLowerCase().includes(find.trim().toLowerCase())
    && !edit?.rows.some((r) => r.product_id === p.id)).slice(0, 8)

  function open(id) {
    const service = services.find((s) => s.id === id)
    setFind('')
    setEdit(service ? { service, rows: of(id).map((i) => ({ product_id: i.product_id, name: i.product?.name || 'Product',
      entry: i.entered?.unit_id && unitsOf(i.product_id).some((u) => u.id === i.entered.unit_id) ? { qty: String(i.entered.qty), unitId: i.entered.unit_id, loose: i.entered.loose ? String(i.entered.loose) : '' } : blankEntry(i.qty) })) } : null)
  }
  async function save() {
    const list = []
    for (const r of edit.rows) {
      const base = entryBase(unitsOf(r.product_id), r.entry)
      if (!base) { toast(`Enter how many of ${r.name} each ${K.one} uses, as a whole number.`, { type: 'warning' }); return }
      const entered = entryPayload(unitsOf(r.product_id), r.entry)
      list.push(entered ? { product_id: r.product_id, entered } : { product_id: r.product_id, qty: base })
    }
    if (await run(() => repository.saveConsumables(edit.service.id, list), 'Saved.') !== undefined) { setEdit(null); load.reload() }
  }
  async function retry(u) {
    if (await run(() => repository.retryConsumable(u.id), (ok) => (ok ? 'Taken from stock.' : 'Still not enough in stock.')) !== undefined) load.reload()
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {short.length > 0 && (
        <Card style={{ padding: '14px 16px', border: `1px solid ${theme.warning}` }}>
          <div style={sectionTitle}>Not taken from stock ({short.length})</div>
          <Note>The {K.one} went ahead; these items are still to be taken off. Receive or correct the stock, then try again.</Note>
          <ul style={{ ...listStyle, gap: 0 }}>
            {short.map((u) => (
              <li key={u.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center', borderTop: `1px solid ${theme.border}`, padding: '8px 0', fontSize: 13, color: theme.navy }}>
                <span>{u.qty} × {u.product?.name || 'removed product'} for {u.description} · {when(u.created_at)} · {shortageText(u.problem)}{u.product ? ` In stock: ${u.product.stock}.` : ''}</span>
                {u.product && <GhostBtn onClick={() => retry(u)} disabled={busy} aria-label={`Take ${u.product.name} from stock`}>Try again</GhostBtn>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {canConfigure && !edit && services.length > 0 && <Sel id='cons-service' label={`Set what a ${K.one} uses`} value='' onChange={open} options={services.map((s) => ({ value: s.id, label: s.name }))} placeholder={`Choose a ${K.one}`} />}
      {edit && (
        <Card style={{ padding: '16px 18px', display: 'grid', gap: 12 }} aria-label={`Consumables of ${edit.service.name}`}>
          <div style={sectionTitle}>One {edit.service.name} uses</div>
          {edit.rows.map((r, i) => (
            <div key={r.product_id} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 260px' }}><UnitQuantity id={`cons-${r.product_id}`} label={r.name} units={unitsOf(r.product_id)} entry={r.entry} onChange={(entry) => setEdit((e) => ({ ...e, rows: e.rows.map((x, j) => (j === i ? { ...x, entry } : x)) }))} /></div>
              <GhostBtn onClick={() => setEdit((e) => ({ ...e, rows: e.rows.filter((_, j) => j !== i) }))} aria-label={`Remove ${r.name}`}><X size={14} aria-hidden='true' /></GhostBtn>
            </div>
          ))}
          {!edit.rows.length && <div style={muted}>Nothing yet.</div>}
          <Inp id='cons-find' label='Add a product' value={find} onChange={setFind} placeholder='Type part of the name' />
          {matches.length > 0 && <div role='group' aria-label='Matching products' style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {matches.map((p) => <GhostBtn key={p.id} onClick={() => { setEdit((e) => ({ ...e, rows: [...e.rows, { product_id: p.id, name: p.name, entry: blankEntry(1) }] })); setFind('') }}>{p.name}</GhostBtn>)}
          </div>}
          <div style={{ display: 'flex', gap: 8 }}><TealBtn onClick={save} disabled={busy}>Save</TealBtn><GhostBtn onClick={() => setEdit(null)} disabled={busy}>Cancel</GhostBtn></div>
        </Card>
      )}
      {!items.some((i) => services.some((s) => s.id === i.service_id)) && !edit && <Empty icon={<Boxes size={40} />} message='No consumables are set. Nothing is taken from stock.' />}
      <ul style={listStyle} aria-label='Consumables'>
        {services.filter((s) => of(s.id).length).map((s) => (
          <li key={s.id}><Card style={rowStyle}><div><strong style={{ color: theme.navy }}>{s.name}</strong><div style={muted}>{of(s.id).map(text).join(' · ')}</div></div>
            {canConfigure && <GhostBtn onClick={() => open(s.id)} aria-label={`Edit the consumables of ${s.name}`}>Edit</GhostBtn>}</Card></li>
        ))}
      </ul>
      <Note>Taken once per {K.one}, when {kind === 'lab' ? 'its results are entered' : 'it is performed'}. A repeat run is recorded as an ordinary stock adjustment.</Note>
    </div>
  )
}
