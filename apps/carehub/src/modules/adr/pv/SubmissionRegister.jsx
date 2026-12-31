import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Download, FileText, RefreshCw } from 'lucide-react'
import { Card, Empty, ErrorState, GhostBtn, Input, Loading, Pill, Sel } from '../../../components/ui'
import { Pager } from '@care-ecosystem/design-system/components/ui'
import { PROFESSIONS } from '@care-ecosystem/shared-pharmacovigilance'
import { useBreakpoint } from '../../../hooks/useBreakpoint'
import { exportStamp, toCsv } from '../../../lib/carefindhubExports'
import { pvRepository } from '../repositories/pharmacovigilance'
import { downloadTextFile } from '../exports'
import { QUALIFICATION_LABELS } from '../types'
import NafdacChecklist from './NafdacChecklist'
import { CARDS, REGISTER_COLUMNS, SERIOUSNESS, STATUS_OPTIONS, problemText, statusOf } from './nafdacSubmissions'
import { failure, fmtDay, fmtTime, linkButton, muted } from './ui'

const NO_FILTERS = { status: '', search: '', qualification: '', seriousness: '', medicine: '', from: '', to: '' }
const MOST = 500 // the most the database gives at once
const SORTS = [
  { value: 'received-desc', label: 'Newest first' }, { value: 'received-asc', label: 'Oldest first' }, { value: 'number-asc', label: 'Number' },
  { value: 'status-asc', label: 'Status' }, { value: 'last_attempt-desc', label: 'Last attempt' },
]
const cell = { padding: '10px 12px', verticalAlign: 'top' }
const clamp = { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }

// `count` rows from `offset`, in as many reads as that takes.
async function readRows(repository, query, offset, count) {
  const out = await repository.listSubmissions({ ...query, offset, limit: Math.min(count, MOST) })
  if (!out) return out
  const rows = [...out.rows]
  while (rows.length < Math.min(count, out.total - offset)) {
    const more = await repository.listSubmissions({ ...query, offset: offset + rows.length, limit: Math.min(count - rows.length, MOST) })
    if (!more?.rows.length) break
    rows.push(...more.rows)
  }
  return { ...out, rows }
}

// Every submitted report and what is known about it reaching NAFDAC. The database filters, sorts and counts, so the
// cards, the pages and the file always agree. requestExport: the console's recorded export (a reason comes first).
export default function SubmissionRegister({ repository = pvRepository, onOpen, version = 0, requestExport }) {
  const [filters, setFilters] = useState(NO_FILTERS)
  const [sort, setSort] = useState({ by: 'received', desc: true })
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(25)
  const [data, setData] = useState(undefined) // null: the database update is not applied
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const { isMobile } = useBreakpoint()

  const load = useCallback(async () => {
    const mine = ++latest.current
    setBusy(true); setError('')
    try {
      const out = await readRows(repository, { ...filters, sort: sort.by, desc: sort.desc }, size === 'all' ? 0 : page * size, size === 'all' ? Infinity : size)
      if (mine === latest.current) setData(out)
    } catch (e) {
      console.error('[pv] submission register failed', e?.message || e)
      if (mine === latest.current) setError(failure(e, 'The register could not be loaded. Try again.'))
    }
    if (mine === latest.current) setBusy(false)
  }, [repository, filters, sort, page, size])
  const typed = filters.search + filters.medicine
  useEffect(() => { const t = setTimeout(load, typed ? 300 : 0); return () => clearTimeout(t) }, [load, typed, version])

  const setFilter = (patch) => { setFilters((f) => ({ ...f, ...patch })); setPage(0) }
  const sortBy = (by) => { setSort((s) => ({ by, desc: s.by === by ? !s.desc : by === 'received' || by === 'last_attempt' })); setPage(0) }
  const filtered = Object.values(filters).some(Boolean)

  const exportCsv = () => requestExport({
    exportType: 'admin.adr_nafdac_submissions.csv', label: 'NAFDAC submissions', rowCount: data.total, format: 'CSV (opens in Excel)',
    note: 'Medicines, reactions and submission states. Patient and reporter details are left out.',
    run: async () => {
      const { rows } = await readRows(repository, { ...filters, sort: sort.by, desc: sort.desc }, 0, Infinity)
      downloadTextFile(`nafdac-submissions_${exportStamp()}.csv`, toCsv(REGISTER_COLUMNS, rows), 'text/csv')
    },
  })

  if (data === undefined) return error ? <ErrorState message={error} onRetry={load} /> : <Loading text="Loading the submissions…" />
  if (data === null) return <><NafdacChecklist /><Card style={{ padding: 28, marginTop: 12 }}><Empty message="This view opens once its database update is applied." /></Card></>

  const head = (label, by) => {
    const on = sort.by === by
    return (
      <th key={label} scope="col" aria-sort={by ? (on ? (sort.desc ? 'descending' : 'ascending') : 'none') : undefined} style={{ padding: '10px 12px', textAlign: 'left', fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
        {by ? <button type="button" onClick={() => sortBy(by)} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: 'inherit', textTransform: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {label}{on ? (sort.desc ? <ArrowDown size={11} aria-hidden="true" /> : <ArrowUp size={11} aria-hidden="true" />) : <ArrowUpDown size={11} aria-hidden="true" style={{ opacity: 0.45 }} />}
        </button> : label}
      </th>
    )
  }
  const reference = (r) => r.external_reference || (r.reporter_reference ? `${r.reporter_reference} (typed by the reporter)` : 'None')
  const status = (r) => { const s = statusOf(r.status); return <><Pill label={s.label} type={s.tone} />{r.last_error && <p style={{ ...muted, fontSize: 12, marginTop: 4 }}>{problemText(r.last_error)}</p>}</> }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <NafdacChecklist />
      <div role="group" aria-label="Submissions by state" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 8 }}>
        {CARDS.map((c) => {
          const on = filters.status === c.status
          return (
            <button key={c.label} type="button" aria-pressed={on} onClick={() => setFilter({ status: c.status })}
              style={{ textAlign: 'left', padding: '10px 12px', borderRadius: 12, border: `1px solid ${on ? 'var(--teal)' : 'var(--border)'}`, background: on ? 'var(--teal-mist)' : 'var(--panel)', color: 'var(--fg)', fontFamily: 'inherit', cursor: 'pointer' }}>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--muted)' }}>{c.label}</span>
              <span style={{ display: 'block', fontSize: 22, fontWeight: 800 }}>{c.status ? data.counts[c.status] || 0 : data.received}</span>
            </button>
          )
        })}
      </div>

      <Card style={{ padding: 12, background: 'var(--panel)', border: '1px solid var(--border)' }}>
        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', alignItems: 'end' }}>
          <Input label="Search" value={filters.search} onChange={(v) => setFilter({ search: v })} placeholder="Number, medicine or reference" />
          <Sel label="Status" value={filters.status} onChange={(v) => setFilter({ status: v })} placeholder="Any status" options={STATUS_OPTIONS} />
          <Input label="Received from" type="date" value={filters.from} onChange={(v) => setFilter({ from: v })} />
          <Input label="Received to" type="date" value={filters.to} onChange={(v) => setFilter({ to: v })} />
          <Sel label="Reporter’s profession" value={filters.qualification} onChange={(v) => setFilter({ qualification: v })} placeholder="Any profession" options={PROFESSIONS} />
          <Sel label="Seriousness" value={filters.seriousness} onChange={(v) => setFilter({ seriousness: v })} placeholder="Any" options={Object.entries(SERIOUSNESS).map(([value, label]) => ({ value, label }))} />
          <Input label="Medicine" value={filters.medicine} onChange={(v) => setFilter({ medicine: v })} />
          {isMobile && <Sel label="Sort by" value={`${sort.by}-${sort.desc ? 'desc' : 'asc'}`} placeholder="Choose" options={SORTS} onChange={(v) => { if (!v) return; const [by, dir] = v.split('-'); setSort({ by, desc: dir === 'desc' }); setPage(0) }} />}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}>
          <p style={{ ...muted, flex: '1 1 120px' }} aria-live="polite">{data.total} report{data.total === 1 ? '' : 's'}</p>
          {filtered && <GhostBtn onClick={() => { setFilters(NO_FILTERS); setPage(0) }}>Clear filters</GhostBtn>}
          <GhostBtn onClick={load} disabled={busy}><RefreshCw size={12} style={{ marginRight: 6 }} aria-hidden="true" />Refresh</GhostBtn>
          {requestExport && <GhostBtn onClick={exportCsv} disabled={!data.total}><Download size={12} style={{ marginRight: 6 }} aria-hidden="true" />CSV</GhostBtn>}
        </div>
      </Card>
      {error && <p role="alert" style={{ ...muted, color: 'var(--red)' }}>{error}</p>}

      {data.rows.length === 0 ? (
        <Card style={{ padding: 32, background: 'var(--panel)', border: '1px solid var(--border)' }}><Empty icon={<FileText size={24} />} message={filtered ? 'No reports match these filters.' : 'No reports have been submitted yet.'} /></Card>
      ) : isMobile ? (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {data.rows.map((r) => (
            <li key={r.report_id}>
              <Card style={{ padding: 14 }}>
                <button type="button" onClick={() => onOpen(r.report_id)} style={{ ...linkButton, fontSize: 14, minHeight: 32 }}>{r.report_number || 'Unnumbered report'}</button>
                <div>{status(r)}</div>
                <p style={{ ...muted, color: 'var(--fg)', marginTop: 6 }}>{r.medicines || 'No medicine recorded'}</p>
                <p style={muted}>{r.reactions || 'No reaction recorded'}</p>
                <p style={muted}>Received {fmtDay(r.received_at)} · {QUALIFICATION_LABELS[r.reporter_qualification] || 'Profession not recorded'}</p>
                <p style={muted}>NAFDAC reference: {reference(r)}</p>
                {r.last_attempt_at && <p style={muted}>Last attempt {fmtTime(r.last_attempt_at)}</p>}
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        <Card style={{ padding: 0, overflow: 'hidden', background: 'var(--panel)', border: '1px solid var(--border)' }}>
          <div style={{ overflowX: 'auto' }} aria-busy={busy}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <caption className="sr-only">Submitted reports and their NAFDAC status</caption>
              <thead style={{ borderBottom: '1px solid var(--border)' }}>
                <tr>{head('Number', 'number')}{head('Received', 'received')}{head('Reporter')}{head('Suspected medicine')}{head('Reaction')}{head('Status', 'status')}{head('NAFDAC reference')}{head('Last attempt', 'last_attempt')}{head('Actions')}</tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.report_id} style={{ borderBottom: '1px solid var(--hairline)' }}>
                    <td style={{ ...cell, fontWeight: 700, fontFamily: 'var(--font-mono)', fontSize: 12, whiteSpace: 'nowrap' }}>{r.report_number || 'Unnumbered'}</td>
                    <td style={{ ...cell, whiteSpace: 'nowrap', color: 'var(--muted)' }}>{fmtDay(r.received_at)}</td>
                    <td style={{ ...cell, color: 'var(--muted)' }}>{QUALIFICATION_LABELS[r.reporter_qualification] || 'Not recorded'}</td>
                    <td style={{ ...cell, minWidth: 130 }}><span style={clamp}>{r.medicines || 'Not recorded'}</span></td>
                    <td style={{ ...cell, minWidth: 150 }}><span style={clamp}>{r.reactions || 'Not recorded'}</span></td>
                    <td style={cell}>{status(r)}</td>
                    <td style={{ ...cell, overflowWrap: 'anywhere' }}>{reference(r)}</td>
                    <td style={{ ...cell, whiteSpace: 'nowrap', color: 'var(--muted)' }}>{r.last_attempt_at ? fmtTime(r.last_attempt_at) : 'None'}</td>
                    <td style={cell}><GhostBtn onClick={() => onOpen(r.report_id)} aria-label={`Open ${r.report_number || 'this report'}`}>Open</GhostBtn></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <Pager total={data.total} page={page} size={size} busy={busy} onPageChange={setPage} onSizeChange={(next, nextPage) => { setSize(next); setPage(nextPage) }} />
    </div>
  )
}
