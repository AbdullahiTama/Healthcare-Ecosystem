import { useCallback, useEffect, useRef, useState } from 'react'
import { FileSpreadsheet, Printer, Search, X } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Loading, Empty, ErrorState, Inp, Sel, GhostBtn, Pill } from '../../components/ui'
import { representativesRepository } from './repositories'
import { useProductSearch } from './useProductSearch'
import { defaultPeriod, validPeriod, money, registerRows, REGISTER_TYPES, repLedgerError } from './services/ledger'
import { exportRegisterXlsx, registerDocument } from './services/statementExport'
import DocumentPreview from '../../components/documents/DocumentPreview'
import { fetchServerPage, serverListTotal } from '../../lib/serverPaging'
import { Pager } from '@care-ecosystem/design-system/components/ui'

const { navy, gray500, gray600, border, danger } = theme
const log = (what, e) => console.error(`[representatives] register ${what}:`, e)
// Default rows per page; the Pager offers 25, 50, 100, 200, a custom number and All. The database answers at most 500
// entries per call (rep_ledger_register), so larger pages are read in chunks.
const PAGE = 200
const CHUNK = 500

// The company's transaction register (spec 7 and 8): every supply, payment, return, transfer, adjustment and reversal
// across its representatives, filtered by representative, type, product, territory and date, with who recorded,
// approved, rejected or reversed each one. Ledger viewers only; the database checks again. Figures come from
// rep_ledger_register unchanged, so the screen, the printout and the spreadsheet agree.
// documentActions: the register preview's PDF and device actions (tests replace them).
export default function TransactionRegister({ companyId, companyName, representatives = [], territories = [], documentActions }) {
  const [filters, setFilters] = useState(() => ({ ...defaultPeriod(), representativeId: '', entryType: '', territoryId: '', product: null }))
  const [state, setState] = useState({ status: 'loading', register: null, error: '' })
  // The page shown and its rows per page; a page being read keeps the current rows on screen. `exporting`: print or
  // spreadsheet reading every matching entry.
  const [listPage, setListPage] = useState(0)
  const [listSize, setListSize] = useState(PAGE)
  const [pageLoading, setPageLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [preview, setPreview] = useState(null)
  const [exportError, setExportError] = useState('')
  const loadSeq = useRef(0)
  const [productSearch, setProductSearch] = useState('')
  const [pickingProduct, setPickingProduct] = useState(false)
  const { results, searching } = useProductSearch(companyId, productSearch, pickingProduct)
  const set = (k, v) => setFilters((f) => ({ ...f, [k]: v }))

  const query = useCallback((offset, limit) => representativesRepository.register(companyId, {
    from: filters.from, to: filters.to, representativeId: filters.representativeId, entryType: filters.entryType,
    territoryId: filters.territoryId, productId: filters.product?.id, limit, offset,
  }), [companyId, filters])

  // The register for one page (or every entry, size 'all'): the totals and the rest of the answer from the first
  // call, the entries of every chunk joined.
  const readRegister = useCallback(async (page, size) => {
    let first = null
    const { rows, start } = await fetchServerPage(async ({ offset, limit }) => {
      const r = await query(offset, limit)
      if (!first) first = r
      return r?.entries || []
    }, { page, size, chunk: CHUNK })
    const register = { ...(first || {}), entries: rows, has_more: false }
    return { register, total: serverListTotal({ rows, start, size, counted: first?.totals?.count }) }
  }, [query])

  // A new filter goes back to the first page.
  useEffect(() => { setListPage(0) }, [filters])

  const load = useCallback(async () => {
    const problem = validPeriod(filters)
    if (problem) { setState({ status: 'invalid', register: null, error: problem }); return }
    const seq = ++loadSeq.current
    setState((s) => (s.status === 'ready' ? s : { ...s, status: 'loading' }))
    setPageLoading(true)
    try {
      const { register, total } = await readRegister(listPage, listSize)
      if (seq !== loadSeq.current) return
      // The page asked for no longer exists (fewer entries now): show the first.
      if (register.entries.length === 0 && listPage > 0) { setListPage(0); return }
      setState({ status: 'ready', register: { ...register, listTotal: total }, error: '' })
    } catch (e) {
      if (seq !== loadSeq.current) return
      log('load', e); setState({ status: 'error', register: null, error: repLedgerError(e, "We couldn't load the transactions.") })
    } finally {
      if (seq === loadSeq.current) setPageLoading(false)
    }
  }, [filters, readRegister, listPage, listSize])
  useEffect(() => { load() }, [load])

  // Print and the spreadsheet cover every entry that matches the filters, not just the page on screen.
  async function withEveryEntry(action) {
    if (exporting) return
    setExporting(true)
    setExportError('')
    try {
      const { register } = await readRegister(0, 'all')
      await action(register)
    } catch (e) {
      log('export', e)
      setExportError(repLedgerError(e, "We couldn't prepare every matching entry. Please try again."))
    } finally { setExporting(false) }
  }

  const reg = state.register
  const rows = reg ? registerRows(reg) : []
  const t = reg?.totals || {}

  return (
    <div>
      {preview && <DocumentPreview show document={preview} actions={documentActions} onClose={() => setPreview(null)} />}
      <Card style={{ padding: 16, marginBottom: 14 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, alignItems: 'end' }}>
          <Inp id='register-from' label='From' type='date' value={filters.from} onChange={(v) => set('from', v)} />
          <Inp id='register-to' label='To' type='date' value={filters.to} onChange={(v) => set('to', v)} />
          <Sel id='register-rep' label='Representative' value={filters.representativeId} onChange={(v) => set('representativeId', v)} placeholder='All representatives'
            options={representatives.map((r) => ({ value: r.id, label: `${r.full_name} (${r.rep_code})` }))} />
          <Sel id='register-type' label='Transaction type' value={filters.entryType} onChange={(v) => set('entryType', v)} placeholder='All types'
            options={REGISTER_TYPES.filter(([k]) => k).map(([value, label]) => ({ value, label }))} />
          {territories.length > 0 && (
            <Sel id='register-territory' label='Territory' value={filters.territoryId} onChange={(v) => set('territoryId', v)} placeholder='All territories'
              options={territories.map((x) => ({ value: x.id, label: x.name }))} />
          )}
          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, color: gray600, marginBottom: 6 }}>Product</div>
            {filters.product ? (
              <button type='button' onClick={() => set('product', null)} aria-label={`Clear product filter ${filters.product.name}`}
                style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 40, padding: '8px 12px', border: `1px solid ${border}`, borderRadius: theme.radius.md, background: 'white', color: navy, fontWeight: 600, cursor: 'pointer', maxWidth: '100%' }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{filters.product.name}</span> <X size={14} aria-hidden='true' />
              </button>
            ) : (
              <GhostBtn onClick={() => setPickingProduct((p) => !p)} aria-expanded={pickingProduct} style={{ minHeight: 40 }}>
                <Search size={14} aria-hidden='true' /> All products
              </GhostBtn>
            )}
          </div>
        </div>
        {pickingProduct && !filters.product && (
          <div style={{ marginTop: 12 }}>
            <Inp id='register-product-search' label='Find a product' value={productSearch} onChange={setProductSearch} placeholder='Type a product name' />
            {searching && <div style={{ fontSize: '12px', color: gray500, marginTop: 6 }}>Searching…</div>}
            {!searching && results.length === 0 && <div style={{ fontSize: '12px', color: gray500, marginTop: 6 }}>No matching products.</div>}
            <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {results.slice(0, 12).map((p) => (
                <li key={p.id}><GhostBtn onClick={() => { set('product', { id: p.id, name: p.name }); setPickingProduct(false); setProductSearch('') }}>{p.name}</GhostBtn></li>
              ))}
            </ul>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <GhostBtn onClick={() => withEveryEntry((r) => setPreview(registerDocument(r, companyName)))} disabled={!reg || exporting}><Printer size={14} aria-hidden='true' /> {exporting ? 'Preparing…' : 'Print, save or share'}</GhostBtn>
          <GhostBtn onClick={() => withEveryEntry((r) => exportRegisterXlsx(r, companyName))} disabled={!reg || exporting}><FileSpreadsheet size={14} aria-hidden='true' /> Spreadsheet</GhostBtn>
        </div>
        {exportError && <div role='alert' style={{ color: danger, fontSize: '13px', marginTop: 8 }}>{exportError}</div>}
      </Card>

      {state.status === 'loading' && <Loading text='Loading transactions…' />}
      {state.status === 'invalid' && <div role='alert' style={{ color: danger, fontSize: '13px' }}>{state.error}</div>}
      {state.status === 'error' && <ErrorState message={state.error} onRetry={load} />}
      {state.status === 'ready' && reg && (rows.length === 0
        ? <Empty title='No transactions match these filters' description='Change the dates or clear a filter to see more.' />
        : (
          <>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: '13px', color: gray600, marginBottom: 10 }} aria-live='polite'>
              <span><strong style={{ color: navy }}>{t.posted}</strong> posted</span>
              {t.pending > 0 && <span><strong style={{ color: navy }}>{t.pending}</strong> awaiting approval</span>}
              {t.rejected > 0 && <span><strong style={{ color: navy }}>{t.rejected}</strong> rejected</span>}
              <span>Debits <strong style={{ color: navy }}>{money(t.debits)}</strong></span>
              <span>Credits <strong style={{ color: navy }}>{money(t.credits)}</strong></span>
            </div>
            <Card style={{ padding: 0, overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', minWidth: 820 }}>
                <caption style={{ textAlign: 'left', padding: '12px 16px', fontWeight: 700, color: navy }}>Transactions, {reg.period.from} to {reg.period.to}</caption>
                <thead><tr style={{ background: theme.bg }}>
                  {['Date', 'Entry', 'Representative', 'Description and audit trail', 'Debit', 'Credit'].map((h, i) => (
                    <th key={h} scope='col' style={{ textAlign: i >= 4 ? 'right' : 'left', padding: '10px 12px', color: gray600, fontWeight: 700 }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} style={{ borderTop: `1px solid ${border}`, verticalAlign: 'top', opacity: r.posted ? 1 : 0.7 }}>
                      <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>{r.date}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <div style={{ fontWeight: 600, color: navy }}>{r.type}</div>
                        <div style={{ fontSize: '11px', color: gray500 }}>{r.entryNo}{r.reference ? ` · ${r.reference}` : ''}</div>
                        {!r.posted && <div style={{ marginTop: 4 }}><Pill label={r.status} type={r.status === 'Rejected' ? 'gray' : 'amber'} /></div>}
                      </td>
                      <td style={{ padding: '10px 12px' }}>{r.representative}{r.territory && <div style={{ fontSize: '11px', color: gray500 }}>{r.territory}</div>}</td>
                      <td style={{ padding: '10px 12px', color: gray600 }}>{r.description}<div style={{ fontSize: '11px', color: gray500, marginTop: 2 }}>{r.audit}</div></td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>{r.debit ? money(r.debit) : ''}</td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>{r.credit ? money(r.credit) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Pager total={reg.listTotal ?? rows.length} page={listPage} size={listSize} busy={pageLoading}
              onPageChange={setListPage} onSizeChange={(size, next) => { setListSize(size); setListPage(next) }} />
          </>
        ))}
    </div>
  )
}
