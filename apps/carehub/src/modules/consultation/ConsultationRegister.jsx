import { useCallback, useEffect, useMemo, useState } from 'react'
import { Clipboard, Search, UserPlus, Calendar, FileDown } from 'lucide-react'
import { theme } from '../../styles/theme'
import { StatCard, Pill, Avatar, Loading, Empty, ErrorState, Card } from '../../components/ui'
import { parseConsultationData } from './ConsultationDetailParts'
import { CONSULTATION_TYPES, CONSULTATION_TYPE_LABEL } from '../clinical-care/services/consultationForm'
import { consultationRepository as defaultRepository } from './repositories'

const { navy, gray500, gray400, border } = theme
const control = { padding: '10px', border: `1px solid ${border}`, borderRadius: theme.radius.md, fontSize: 12.5, color: navy, background: theme.cardBg, outline: 'none' }

// Completed consultations of the business: totals, search by patient name, filters and the list. Drafts never appear
// (the repository reads signed records only). Used by the Consultations page (skincare and other verticals) and by
// Clinical Care's Clinical Reports (pharmacy), which filters by pharmacy service instead of form type.
//
// `filter`: 'form' (Skincare / Pharmacy) or 'service' (the pharmacy consultation types). `reloadKey` re-reads the
// list when it changes (after a consultation is saved).
export default function ConsultationRegister({ brand, filter = 'form', onSelect, onNew, newLabel = '+ New Consultation', emptyText = 'No consultations yet.', reloadKey = 0, repository = defaultRepository }) {
  const [rows, setRows] = useState([])
  const [state, setState] = useState('loading') // loading | ready | error
  const [search, setSearch] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [kind, setKind] = useState('')

  const load = useCallback(async () => {
    if (!brand?.id) return
    setState('loading')
    try {
      const data = await repository.getAll(brand.id, {
        query: search.trim() || undefined,
        type: filter === 'form' ? kind || undefined : undefined,
        service: filter === 'service' ? kind || undefined : undefined,
        from: from || undefined,
        to: to || undefined,
      })
      setRows(data || [])
      setState('ready')
    } catch (e) {
      console.error('Consultation register load failed:', e?.message)
      setState('error')
    }
  }, [brand?.id, repository, search, filter, kind, from, to])

  useEffect(() => {
    const t = setTimeout(load, 300)
    return () => clearTimeout(t)
  }, [load, reloadKey])

  const stats = useMemo(() => {
    const thisMonth = new Date().toISOString().slice(0, 7)
    return {
      total: rows.length,
      month: rows.filter((r) => r.consultation_date?.startsWith(thisMonth)).length,
      unique: new Set(rows.map((r) => r.client_id)).size,
    }
  }, [rows])

  const filtered = !!(search || from || to || kind)

  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '12px', marginBottom: '20px' }}>
        <StatCard icon={<Clipboard />} label='Completed consultations' value={stats.total} />
        <StatCard icon={<Calendar />} label='This month' value={stats.month} />
        <StatCard icon={<UserPlus />} label={filter === 'service' ? 'Patients' : 'Unique clients'} value={stats.unique} />
      </div>

      <div style={{ display: 'flex', gap: '10px', marginBottom: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: 1, minWidth: 220, display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 14px' }}>
          <Search size={15} color={gray400} aria-hidden='true' style={{ flexShrink: 0 }} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={filter === 'service' ? 'Search by patient name...' : 'Search by client name...'}
            aria-label={filter === 'service' ? 'Search by patient name' : 'Search by client name'}
            style={{ flex: 1, padding: '12px 0', border: 'none', fontSize: '13px', outline: 'none', background: 'transparent', color: navy, minWidth: 0 }} />
        </div>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={filter === 'service' ? 'Filter by type of consultation' : 'Filter by consultation type'} style={control}>
          <option value=''>All types</option>
          {filter === 'service'
            ? CONSULTATION_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)
            : <><option value='skincare'>Skincare</option><option value='pharmacy'>Pharmacy</option></>}
        </select>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input type='date' value={from} onChange={(e) => setFrom(e.target.value)} aria-label='From date' style={{ ...control, padding: '9px 10px' }} />
          <input type='date' value={to} onChange={(e) => setTo(e.target.value)} aria-label='To date' style={{ ...control, padding: '9px 10px' }} />
        </div>
      </div>

      {state === 'loading' ? <Loading /> : state === 'error' ? (
        <ErrorState message='Consultations could not be loaded. Check your connection and try again.' onRetry={load} />
      ) : rows.length === 0 ? (
        <Empty icon={<Clipboard size={40} color={theme.gray300} strokeWidth={1.5} />}
          message={filtered ? 'No consultations match your filters' : emptyText}
          action={onNew ? newLabel : undefined} onAction={onNew} cause={filtered ? 'filtered' : 'none'} />
      ) : (
        <ul aria-label='Completed consultations' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {rows.map((r) => {
            const rd = parseConsultationData(r)
            const subTypes = (rd.type_of_consultation?.selected || []).map((k) => CONSULTATION_TYPE_LABEL[k]).filter(Boolean)
            const skinType = rd.assessment?.skin_type || ''
            const count = (r.recommended_products || []).length
            return (
              <li key={r.id}>
                <Card style={{ padding: '16px', cursor: 'pointer' }} onClick={() => onSelect?.(r)} role='button' tabIndex={0}
                  aria-label={`Open consultation for ${r.client_name}, ${r.consultation_date || 'date not set'}`}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect?.(r) } }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
                      <Avatar name={r.client_name} size={44} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: '800', fontSize: '15px', color: navy }}>{r.client_name}</div>
                        <div style={{ fontSize: '12px', color: gray500, marginTop: '2px' }}>
                          {r.consultation_date || 'Not set'}{r.provider_name ? ' · ' + r.provider_name : ''}
                        </div>
                        <div style={{ display: 'flex', gap: 6, marginTop: 5, flexWrap: 'wrap' }}>
                          <Pill label={r.consultation_type === 'pharmacy' ? 'Pharmacy' : 'Skincare'} type={r.consultation_type === 'pharmacy' ? 'blue' : 'green'} style={{ fontSize: 9.5, textTransform: 'uppercase' }} />
                          {r.consultation_type === 'pharmacy'
                            ? subTypes.map((s) => <Pill key={s} label={s} type='teal' style={{ fontSize: 9.5 }} />)
                            : skinType && <Pill label={skinType} type='teal' style={{ fontSize: 9.5, textTransform: 'uppercase' }} />}
                          {count > 0 && <Pill label={count + ' product' + (count > 1 ? 's' : '')} type='purple' style={{ fontSize: 9.5 }} />}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: gray400, fontWeight: 700, flexShrink: 0 }}>
                      <FileDown size={13} aria-hidden='true' /> Print
                    </div>
                  </div>
                </Card>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
