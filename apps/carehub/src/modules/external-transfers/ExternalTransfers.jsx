import { useCallback, useEffect, useState } from 'react'
import { Handshake, SlidersHorizontal } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { Pager } from '@care-ecosystem/design-system/components/ui'
import { theme } from '../../styles/theme'
import { SectionHead, Card, Pill, Loading, Empty, ErrorState, StatCard, Inp, Sel, GhostBtn, useToast, Toast } from '../../components/ui'
import { fmtDate } from '../../lib/utils'
import { externalTransferRepository as repo } from './repository'
import { PAYMENT, STATUS, naira, outstanding } from './rules'
import TransferForm from './TransferForm'
import TransferDetail from './TransferDetail'
import IncomingTransfers from './IncomingTransfers'

const { navy, gray500, gray600, border, tealDeep, tealMist } = theme
const NONE = { search: '', product: '', status: '', payment: '', from: '', to: '' }
const options = (map) => Object.entries(map).map(([value, x]) => ({ value, label: x.label }))
const units = (n) => `${Number(n).toLocaleString()} unit${Number(n) === 1 ? '' : 's'}`

// Goods given to independent businesses on consignment (docs/architecture/External-Stock-Transfers.md). Not the transfers between
// this business's own branches, which stay in Stock Transfers.
export default function ExternalTransfers({ brand, products, perms, role, loadProducts }) {
  const { msg, type, show: showToast } = useToast()
  const [params, setParams] = useSearchParams()
  const canManage = role === 'Owner' || !!perms?.canManageExternalTransfers
  const canSeeCost = role === 'Owner' || !!perms?.canViewCostPrice
  const [view, setView] = useState('sent')
  const [filters, setFilters] = useState(NONE)
  const [applied, setApplied] = useState(NONE)
  const [showFilters, setShowFilters] = useState(false)
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(50)
  const [state, setState] = useState({ status: 'loading' })
  const [form, setForm] = useState(null)
  const openId = params.get('transfer')
  const setOpen = (id) => setParams(id ? { tab: 'external', transfer: id } : { tab: 'external' })

  const load = useCallback(async () => {
    setState((s) => ({ ...s, status: 'loading' }))
    try {
      const { available, summary } = await repo.overview(brand.id)
      if (!available) { setState({ status: 'missing' }); return }
      const r = await repo.list(brand.id, applied, size === 'all' ? { limit: 10000 } : { limit: size, offset: page * size })
      setState({ status: 'ready', summary, rows: r.rows, total: r.total })
    } catch (e) {
      console.error('[external transfers] load:', e?.message)
      setState((s) => ({ ...s, status: 'error' }))
    }
  }, [brand.id, applied, page, size])
  useEffect(() => { load() }, [load])

  const active = Object.values(applied).filter(Boolean).length
  const use = (f) => { setFilters(f); setApplied(f); setPage(0) }
  const changed = (message, { stock } = {}) => { if (message) showToast(message, { type: 'success' }); load(); if (stock) loadProducts?.() }
  const s = state.summary
  if (state.status === 'missing') return <Empty icon={<Handshake size={40} aria-hidden='true' />} message='External transfers are available once the latest database update is installed.' />

  return (
    <div>
      <SectionHead title='External transfers' sub='Goods given to other businesses on consignment: where they are, what was sold and what you are owed.'
        btn={canManage && view === 'sent' ? '+ New transfer' : undefined} onBtn={() => setForm({})} />
      <div role='group' aria-label='Direction' style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        {[['sent', 'Sent by us'], ['received', 'Received from others']].map(([k, label]) => (
          <button key={k} type='button' aria-pressed={view === k} onClick={() => setView(k)} style={{ minHeight: 40, padding: '8px 14px', borderRadius: 999, border: `1px solid ${view === k ? tealDeep : border}`, background: view === k ? tealDeep : 'white', color: view === k ? 'white' : gray600, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>{label}</button>
        ))}
      </div>

      {view === 'received' ? <IncomingTransfers brand={brand} canManage={canManage} showToast={showToast} /> : <>
        {s && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 14 }}>
          <StatCard compact label='Transfers' value={s.transfers} sub={`${s.pending} not sent yet`} />
          <StatCard compact label='In transit' value={units(s.in_transit_units)} sub={`${s.in_transit} transfer${s.in_transit === 1 ? '' : 's'}`} />
          <StatCard compact label='Held by others' value={units(s.held_units)} />
          <StatCard compact label='Sold' value={units(s.sold_units)} />
          <StatCard compact label='Returned' value={units(s.returned_units)} />
          <StatCard compact label='Not reconciled' value={units(s.outstanding_units)} sub='Held, coming back or disputed' />
          <StatCard compact label='Owed to you' value={naira(s.receivable)} />
          <StatCard compact label='Fully reconciled' value={s.completed} />
        </div>}
        <button type='button' aria-expanded={showFilters} onClick={() => setShowFilters((o) => !o)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 40, padding: '8px 14px', marginBottom: 12, borderRadius: theme.radius.md, border: `1px solid ${active ? tealDeep : border}`, background: active ? tealMist : 'white', color: active ? tealDeep : gray600, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
          <SlidersHorizontal size={15} aria-hidden='true' /> Filters{active ? ` (${active})` : ''}</button>
        {showFilters && (
          <form aria-label='Transfer filters' onSubmit={(e) => { e.preventDefault(); use(filters) }} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: 10, padding: 12, marginBottom: 12, border: `1px solid ${border}`, borderRadius: theme.radius.md, background: theme.gray50 }}>
            <Inp label='Business or reference' value={filters.search} onChange={(v) => setFilters((f) => ({ ...f, search: v }))} />
            <Inp label='Product' value={filters.product} onChange={(v) => setFilters((f) => ({ ...f, product: v }))} />
            <Sel label='Status' placeholder='Any status' value={filters.status} onChange={(v) => setFilters((f) => ({ ...f, status: v }))} options={options(STATUS)} />
            <Sel label='Payment' placeholder='Any payment status' value={filters.payment} onChange={(v) => setFilters((f) => ({ ...f, payment: v }))} options={options(PAYMENT)} />
            <Inp label='From' type='date' value={filters.from} onChange={(v) => setFilters((f) => ({ ...f, from: v }))} />
            <Inp label='To' type='date' value={filters.to} onChange={(v) => setFilters((f) => ({ ...f, to: v }))} />
            <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, justifyContent: 'flex-end' }}><GhostBtn type='button' onClick={() => use(NONE)} style={{ minHeight: 40 }}>Reset</GhostBtn><GhostBtn type='submit' style={{ minHeight: 40, borderColor: tealDeep, color: tealDeep }}>Apply filters</GhostBtn></div>
          </form>
        )}
        {state.status === 'error' ? <ErrorState message="We couldn't load the transfers. Check your connection and try again." onRetry={load} />
          : !state.rows ? <Loading text='Loading transfers…' />
          : !state.rows.length ? (active
            ? <Empty icon={<Handshake size={40} aria-hidden='true' />} cause='filtered' message='No transfer matches these filters' action='Show all' onAction={() => use(NONE)} />
            : <Empty icon={<Handshake size={40} aria-hidden='true' />} title='No external transfers yet' description='Record goods you give to another business to sell. They leave your stock without counting as a sale.' action={canManage ? '+ New transfer' : undefined} onAction={() => setForm({})} />)
          : <>
            <ul aria-busy={state.status === 'loading'} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>{state.rows.map((t) => (
              <li key={t.id}><Card style={{ padding: 0 }}>
                <button type='button' onClick={() => setOpen(t.id)} aria-label={`Open ${t.reference}, ${t.party_name}`} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '14px 16px', border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left' }}>
                  <span style={{ flex: '1 1 220px', minWidth: 0 }}><span style={{ display: 'block', fontWeight: 800, fontSize: 14, color: navy }}>{t.party_name}</span>
                    <span style={{ display: 'block', fontSize: 12.5, color: gray500, marginTop: 2 }}>{t.reference} · {fmtDate(t.transfer_date)} · {t.products} product{t.products === 1 ? '' : 's'}, {units(t.units)}{t.remaining > 0 ? ` · ${t.remaining} not reconciled` : ''}</span></span>
                  {outstanding(t) > 0 && <span style={{ fontSize: 13, color: gray600 }}>Owes <strong style={{ color: navy }}>{naira(outstanding(t))}</strong></span>}
                  <Pill label={STATUS[t.status]?.label || t.status} type={STATUS[t.status]?.pill} />
                </button></Card></li>))}</ul>
            <Pager total={state.total} page={page} size={size} onPageChange={setPage} onSizeChange={(n, p) => { setSize(n); setPage(p) }} busy={state.status === 'loading'} />
          </>}
      </>}
      {form && <TransferForm brand={brand} products={products || []} canSeeCost={canSeeCost} transfer={form.transfer} onClose={() => setForm(null)}
        onSaved={(r) => { setForm(null); changed(`${r.reference} saved as a draft.`); setOpen(r.id) }} />}
      {openId && !form && <TransferDetail key={openId} brand={brand} id={openId} onClose={() => setOpen(null)} onChanged={changed} onEdit={(transfer) => setForm({ transfer })} />}
      <Toast msg={msg} type={type} />
    </div>
  )
}
