import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleDot, History, Pill, Plus } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Loading, Empty, ErrorState, TealBtn, GhostBtn, RedBtn } from '../../../components/ui'
import {
  ENTRY_KINDS, ENTRY_LABEL, SOURCE_LABEL, adverseReactions, changeText, consultationRowsToAdd, entryLine, formFromConsultationRow,
  medicationLine, outcomeLabel, splitMedications,
} from '../services/medications'
import { formatDay } from '../services/treatments'
import { ChangeMedicationModal, EntryModal, EntryNoteModal, OutcomeModal, StartMedicationModal } from './MedicationForms'

const { navy, gray500, gray600, border } = theme
const h3 = { fontSize: 14, fontWeight: 800, color: navy, margin: '0 0 8px' }
const small = { fontSize: 12, color: gray600 }
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')
const row = { border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '10px 14px' }
const list = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }
const tag = (Icon, text, bg, color) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: theme.radius.full, fontSize: 11, fontWeight: 700, background: bg, color, whiteSpace: 'nowrap' }}>
    <Icon size={12} aria-hidden='true' />{text}
  </span>
)

// A patient's medicines and clinical medication records (item 9), with every action. Used by the Medication
// Management tab and, in place, by the patient record. Docs: Pharmacy-Clinical-Care.md §11.
export default function PatientMedications({ brand, client, today, medications, consultations, treatments, showToast = () => {} }) {
  const [state, setState] = useState('loading')
  const [data, setData] = useState({ medications: [], entries: [] })
  const [links, setLinks] = useState({ consultations: [], programmes: [] })
  const [adrReports, setAdrReports] = useState([])
  const [modal, setModal] = useState(null)
  const [history, setHistory] = useState(null)
  const [filter, setFilter] = useState('all')
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState('loading')
    try {
      setData(await medications.listForPatient(client.id, brand.id))
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: medications failed to load:', e?.message)
      if (!quiet) setState('error')
      else toast.current('The medicines could not be refreshed. Check your connection.', { type: 'warning' })
    }
  }, [client.id, brand?.id, medications])
  useEffect(() => { load() }, [load])

  // What a record can link to: the patient's signed consultations and treatment programmes. Optional; failures only warn.
  useEffect(() => {
    let live = true
    Promise.all([
      consultations ? consultations.getPatientConsultations(client.id, brand.id).catch((e) => { console.warn('Clinical Care: consultations failed to load:', e?.message); return [] }) : [],
      treatments ? treatments.listForPatient(client.id, brand.id).catch((e) => { console.warn('Clinical Care: programmes failed to load:', e?.message); return [] }) : [],
    ]).then(([c, p]) => { if (live) setLinks({ consultations: (c || []).filter((r) => r.status === 'signed'), programmes: p || [] }) })
    return () => { live = false }
  }, [client.id, brand?.id, consultations, treatments])

  function openEntry(kind) {
    setModal({ kind: 'entry', entryKind: kind })
    if (kind === 'adr') {
      medications.listAdrReports(brand.id).then((r) => setAdrReports(r || []))
        .catch((e) => { console.warn('Clinical Care: Pharmacovigilance reports failed to load:', e?.message); setAdrReports([]) })
    }
  }

  function done(message) {
    setModal(null)
    toast.current(message, { type: 'success' })
    load({ quiet: true })
  }

  const { current, previous } = useMemo(() => splitMedications(data.medications), [data.medications])
  const byId = useMemo(() => Object.fromEntries(data.medications.map((m) => [m.id, m])), [data.medications])
  const reactions = useMemo(() => adverseReactions(data.entries), [data.entries])
  const toAdd = useMemo(() => consultationRowsToAdd(links.consultations, data.medications), [links.consultations, data.medications])
  const shown = filter === 'all' ? data.entries : data.entries.filter((e) => e.kind === filter)
  const patient = { id: client.id, full_name: client.full_name }

  if (state === 'loading') return <Loading text='Loading medicines...' />
  if (state === 'error') return <ErrorState message='The medicines could not be loaded. Check your connection and try again.' onRetry={() => load()} />

  const medItem = (m) => {
    const open = history === m.id
    return (
      <li key={m.id} style={row}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: navy }}>{medicationLine(m)}</div>
            <div style={small}>
              {m.status === 'active' ? 'Since ' + formatDay(m.start_date) : `${formatDay(m.start_date)} to ${formatDay(m.stop_date)}`}
              {m.indication ? ' · for ' + m.indication : ''}{m.prescriber ? ' · ' + m.prescriber : ''}{m.duration ? ' · ' + m.duration : ''}
            </div>
            <div style={{ fontSize: 11.5, color: gray500 }}>
              {SOURCE_LABEL[m.source]}{m.revision > 1 ? ` · changed ${m.revision - 1} time${m.revision === 2 ? '' : 's'}` : ''}
              {m.status !== 'active' && m.stop_reason ? ' · stopped: ' + m.stop_reason : ''}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <GhostBtn onClick={() => setHistory(open ? null : m.id)} aria-expanded={open} aria-label={`History of ${m.drug_name}`}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><History size={13} aria-hidden='true' /> History</span>
            </GhostBtn>
            {m.status === 'active' && <GhostBtn onClick={() => setModal({ kind: 'modify', medication: m })} aria-label={`Modify ${m.drug_name}`}>Modify</GhostBtn>}
            {m.status === 'active' && <RedBtn onClick={() => setModal({ kind: 'stop', medication: m })} aria-label={`Stop ${m.drug_name}`}>Stop</RedBtn>}
          </div>
        </div>
        {open && (
          <ol aria-label={`History of ${m.drug_name}`} style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 12.5, color: navy }}>
            {(m.changes || []).slice().sort((a, b) => a.revision - b.revision).map((c) => (
              <li key={c.id || c.revision} style={{ marginBottom: 4 }}>
                <strong>{formatDay(c.effective_date)}</strong>: {changeText(c)}{c.reason ? ` (${c.reason})` : ''}
                <span style={{ color: gray500 }}> · {c.author_name || 'Unknown'}, {when(c.created_at)}</span>
              </li>
            ))}
          </ol>
        )}
      </li>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <TealBtn onClick={() => setModal({ kind: 'start' })}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={14} aria-hidden='true' /> Add a medicine</span></TealBtn>
      </div>

      {reactions.length > 0 && (
        <section aria-label='Adverse drug reactions' style={{ ...row, background: theme.dangerBg, borderColor: theme.danger }}>
          <h3 style={{ ...h3, color: theme.danger, display: 'flex', alignItems: 'center', gap: 6 }}><AlertTriangle size={15} aria-hidden='true' /> Adverse drug reactions</h3>
          <ul style={{ ...list, gap: 4 }}>
            {reactions.map((e) => <li key={e.id} style={{ fontSize: 13, color: navy }}>{entryLine(e, byId)} · {formatDay(e.entry_date)}{e.adr_report_id ? ' · reported to Pharmacovigilance' : ''}</li>)}
          </ul>
        </section>
      )}

      {toAdd.length > 0 && (
        <section aria-label='Medicines in consultations, not on the list'>
          <h3 style={h3}>In consultations, not on the list</h3>
          <ul style={list}>
            {toAdd.map(({ consultation: c, row: r }) => (
              <li key={c.id + '/' + r.id} style={{ ...row, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 240px', fontSize: 13, color: navy }}>{[r.drug, r.dose, r.frequency].filter(Boolean).join(' · ')}<div style={small}>Consultation of {formatDay(c.consultation_date)}</div></div>
                <GhostBtn onClick={() => setModal({ kind: 'start', preset: formFromConsultationRow(c, r, today) })} aria-label={`Add ${r.drug} to the list`}>Add to the list</GhostBtn>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label='Current medicines'>
        <h3 style={h3}>Current medicines ({current.length})</h3>
        {current.length === 0
          ? <Empty icon={<Pill size={32} color={theme.gray300} strokeWidth={1.5} />} title='No current medicines' description='Add what the patient takes now, from any source.' />
          : <ul style={list}>{current.map(medItem)}</ul>}
      </section>

      {previous.length > 0 && (
        <section aria-label='Previous medicines'>
          <h3 style={h3}>Previous medicines ({previous.length})</h3>
          <ul style={list}>{previous.map(medItem)}</ul>
        </section>
      )}

      <section aria-label='Medication records'>
        <h3 style={h3}>Medication records</h3>
        <div role='group' aria-label='Record' style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
          {ENTRY_KINDS.map((k) => <GhostBtn key={k.key} onClick={() => openEntry(k.key)}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Plus size={12} aria-hidden='true' />{k.short}</span></GhostBtn>)}
        </div>
        {data.entries.length > 0 && (
          <div role='group' aria-label='Show' style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 10 }}>
            {[{ key: 'all', short: 'All' }, ...ENTRY_KINDS].map((k) => {
              const n = k.key === 'all' ? data.entries.length : data.entries.filter((e) => e.kind === k.key).length
              if (k.key !== 'all' && !n) return null
              const on = filter === k.key
              return (
                <button key={k.key} type='button' aria-pressed={on} onClick={() => setFilter(k.key)}
                  style={{ minHeight: 36, padding: '4px 10px', borderRadius: theme.radius.md, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: `1px solid ${on ? theme.tealDeep : border}`, background: on ? theme.tealMist : 'white', color: on ? theme.tealDeep : gray600 }}>
                  {k.short} ({n})
                </button>
              )
            })}
          </div>
        )}
        {shown.length === 0
          ? <Empty icon={<CircleDot size={32} color={theme.gray300} strokeWidth={1.5} />} title='No medication records' description='Reconciliations, adherence assessments, reactions, problems, interactions, interventions and reviews appear here.' />
          : (
            <ul style={list}>
              {shown.map((e) => (
                <li key={e.id} style={row}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13.5, color: navy }}>{ENTRY_LABEL[e.kind]}</strong>
                    <span style={small}>{formatDay(e.entry_date)}</span>
                    {e.status === 'open' && tag(CircleDot, 'Open', theme.warningBg, theme.warning)}
                    {e.status === 'closed' && tag(CheckCircle2, outcomeLabel(e), theme.successBg, theme.success)}
                  </div>
                  {entryLine(e, byId) && <div style={{ fontSize: 12.5, color: navy, marginTop: 2 }}>{entryLine(e, byId)}</div>}
                  <div style={{ fontSize: 13, color: navy, marginTop: 4, whiteSpace: 'pre-wrap' }}>{e.summary}</div>
                  {e.kind === 'reconciliation' && (e.details?.items || []).filter((i) => i.status === 'discrepancy').map((i) => (
                    <div key={i.medication_id} style={small}>Discrepancy, {byId[i.medication_id]?.drug_name || 'medicine'}: {i.note}</div>
                  ))}
                  {e.status === 'closed' && e.outcome_detail && <div style={small}>Outcome: {e.outcome_detail}</div>}
                  <div style={{ fontSize: 11.5, color: gray500, marginTop: 4 }}>
                    {e.author_name || 'Unknown'}, {when(e.created_at)}{e.status === 'closed' ? ` · outcome by ${e.outcome_by_name || 'Unknown'}, ${when(e.outcome_at)}` : ''}
                  </div>
                  {(e.notes || []).slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map((n) => (
                    <div key={n.id} style={{ marginTop: 6, paddingLeft: 10, borderLeft: `3px solid ${border}`, fontSize: 12.5, color: navy }}>
                      <strong>{n.kind === 'correction' ? 'Correction' : 'Addendum'}:</strong> {n.body}{n.reason ? ` (reason: ${n.reason})` : ''}
                      <div style={{ fontSize: 11.5, color: gray500 }}>{n.author_name || 'Unknown'}, {when(n.created_at)}</div>
                    </div>
                  ))}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                    {e.status === 'open' && <TealBtn onClick={() => setModal({ kind: 'outcome', entry: e })}>Record outcome</TealBtn>}
                    <GhostBtn onClick={() => setModal({ kind: 'note', entry: e })}>Add note</GhostBtn>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </section>

      <StartMedicationModal show={modal?.kind === 'start'} patient={patient} preset={modal?.preset || null} today={today} links={links} medications={medications}
        onClose={() => setModal(null)} onSaved={() => done('Medicine added.')} />
      <ChangeMedicationModal show={modal?.kind === 'modify' || modal?.kind === 'stop'} action={modal?.kind === 'stop' ? 'stop' : 'modify'} medication={modal?.medication}
        today={today} medications={medications} onClose={() => setModal(null)} onSaved={() => done(modal?.kind === 'stop' ? 'Medicine stopped.' : 'Change saved.')} />
      <EntryModal show={modal?.kind === 'entry'} kind={modal?.entryKind} patient={patient} current={current} all={[...current, ...previous]} today={today}
        links={links} adrReports={adrReports} medications={medications} onClose={() => setModal(null)} onSaved={() => done('Record saved.')} />
      <OutcomeModal show={modal?.kind === 'outcome'} entry={modal?.entry} medications={medications} onClose={() => setModal(null)} onSaved={() => done('Outcome recorded.')} />
      <EntryNoteModal show={modal?.kind === 'note'} entry={modal?.entry} medications={medications} onClose={() => setModal(null)} onSaved={() => done('Note added.')} />
    </div>
  )
}
