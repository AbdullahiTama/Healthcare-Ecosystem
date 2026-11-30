import { useState } from 'react'
import { ArrowLeft, Microscope, RefreshCw } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Inp, Sel, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState, useToast, Toast } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { hospitalErrorMessage } from '../services'
import { labWorklist, labLine, flagPreview, resultValues, rangeLabel, pickRange, FLAG_LABEL, FLAG_TONE, LINE_STATUS_LABEL } from '../services/results'
import { useLoad, Tabs, sectionTitle, muted, grid } from '../nursing/shared'
import PatientThread from './PatientThread'

// The hospital laboratory (carehub_20270216): the worklist; per test, enter a value for each component of the
// hospital's catalogue (the database works out the flag; it is shown before saving), change before release or amend
// after it with a reason, release (a second person if the hospital requires it), or record that a test cannot be done.
// docs/architecture/Hospital-Orders-and-Results.md

const { navy, border, gray500 } = theme
const VIEWS = [{ key: 'enter', label: 'Enter results' }, { key: 'release', label: 'To release' }, { key: 'done', label: 'Recently done' }]
const STATUS_TONE = { ordered: 'amber', resulted: 'blue', released: 'green', cancelled: 'gray' }

export function FlagPill({ flag }) {
  if (!flag) return null
  return <Pill label={FLAG_LABEL[flag] || flag} type={FLAG_TONE[flag] || 'gray'} />
}

export default function LabWorkspace({ businessId, staffName, repository = hospitalRepository }) {
  const toast = useToast()
  const show = (m, o) => toast.show(m, o)
  const [view, setView] = useState('enter')
  const [openId, setOpenId] = useState(null)
  const list = useLoad(() => repository.labWorklist(businessId), businessId, { label: 'Lab', enabled: !!businessId })
  const rows = labWorklist(list.data, view)
  const counts = Object.fromEntries(VIEWS.map((v) => [v.key, labWorklist(list.data, v.key).length]))

  if (openId) {
    return (
      <>
        <RequestView requestId={openId} repository={repository} businessId={businessId} staffName={staffName} toast={show}
          onBack={() => { setOpenId(null); list.reload() }} />
        <Toast msg={toast.msg} type={toast.type} />
      </>
    )
  }
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 900, color: navy, margin: 0 }}>Laboratory</h1>
          <div style={muted}>Tests ordered by doctors · signed in as <strong>{staffName}</strong></div>
        </div>
        <GhostBtn onClick={list.reload}><RefreshCw size={13} aria-hidden='true' /> Refresh</GhostBtn>
      </div>
      <Tabs tabs={VIEWS.map((v) => ({ ...v, count: counts[v.key] }))} value={view} onChange={setView} label='Laboratory worklist' idPrefix='lab' />
      <div role='tabpanel' id='lab-panel' aria-labelledby={`lab-tab-${view}`}>
        {list.status === 'loading' && <Loading />}
        {list.status === 'error' && <ErrorState message={list.error} onRetry={list.reload} />}
        {list.status === 'ready' && rows.length === 0 && <Empty icon={<Microscope size={40} />} message={view === 'enter' ? 'No tests waiting for results' : view === 'release' ? 'No results waiting for release' : 'Nothing finished recently'} />}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
          {rows.map((r) => (
            <li key={r.id}>
              <Card style={{ padding: '14px 16px', border: `1px solid ${r.priority === 'urgent' ? theme.danger : border}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 800, color: navy }}>{r.patientName} <span style={muted}>{r.regNo}</span></div>
                    <div style={muted}>Requested by {r.requestedBy || 'a doctor'} · {r.createdAt.replace('T', ' ').slice(0, 16)}</div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      {r.items.map((i) => <Pill key={i.id} label={`${i.name}: ${LINE_STATUS_LABEL[i.status] || i.status}${i.critical ? ' (critical)' : ''}`} type={i.critical ? 'red' : STATUS_TONE[i.status] || 'gray'} />)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {r.priority === 'urgent' && <Pill label='Urgent' type='red' />}
                    <TealBtn onClick={() => setOpenId(r.id)} aria-label={`Open the tests for ${r.patientName}`}>Open</TealBtn>
                  </div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      </div>
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}

function RequestView({ requestId, repository, businessId, staffName, toast, onBack }) {
  const load = useLoad(() => repository.labRequestDetail(requestId), requestId, { label: 'Lab' })
  const [selected, setSelected] = useState([])
  const [busy, setBusy] = useState(false)
  if (load.status === 'loading') return <Loading />
  if (load.status === 'error') return <ErrorState message={load.error} onRetry={load.reload} />
  const d = load.data || {}
  const patient = { sex: d.patient?.sex || null, ageYears: d.patient?.age_years != null ? Number(d.patient.age_years) : null }
  const lines = (d.items || []).map(labLine)
  const releasable = lines.filter((l) => l.status === 'resulted')
  const blockedByMe = (l) => d.two_person_release && l.resultedById && l.resultedById === d.me

  async function release(ids) {
    setBusy(true)
    try {
      const r = await repository.releaseLabResults(ids)
      toast(r?.critical ? 'Released. A critical result: the doctor has been told to review it now.' : 'Released to the doctor.')
      setSelected([])
      await load.reload()
    } catch (e) {
      console.error('[Lab] release failed', e)
      toast(hospitalErrorMessage(e, 'Could not release. Nothing was released; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
        <GhostBtn onClick={onBack} aria-label='Back to the worklist'><ArrowLeft size={16} aria-hidden='true' /></GhostBtn>
        <div>
          <h1 style={{ fontSize: 18, fontWeight: 900, color: navy, margin: 0 }}>{d.patient?.full_name || 'Patient'} <span style={muted}>{d.patient?.reg_no}</span></h1>
          <div style={muted}>
            {[patient.sex ? `Sex: ${patient.sex}` : 'Sex not recorded', patient.ageYears != null ? `Age: ${Math.floor(patient.ageYears)}` : 'Age not recorded',
              `Requested by ${d.request?.requested_by || 'a doctor'}`].join(' · ')}
          </div>
        </div>
        {d.request?.priority === 'urgent' && <Pill label='Urgent' type='red' />}
      </div>
      {d.request?.notes && <Card style={{ padding: '10px 14px', marginBottom: 12, background: theme.warningBg }}><strong>Doctor's notes:</strong> {d.request.notes}</Card>}
      {(!patient.sex || patient.ageYears == null) && (
        <div style={{ ...muted, marginBottom: 10 }}>Ranges for a particular sex or age are not applied while the patient's {!patient.sex ? 'sex' : 'date of birth'} is not recorded.</div>
      )}
      {d.two_person_release && <div style={{ ...muted, marginBottom: 10 }}>This hospital requires a second person to release results: you cannot release results you entered.</div>}
      <div style={{ display: 'grid', gap: 12 }}>
        {lines.map((l) => (
          <LineCard key={l.id} line={l} patient={patient} repository={repository} toast={toast} onChanged={load.reload}
            selected={selected.includes(l.id)} canSelect={l.status === 'resulted' && !blockedByMe(l)} blocked={blockedByMe(l)}
            onSelect={(on) => setSelected((s) => (on ? [...s, l.id] : s.filter((x) => x !== l.id)))} />
        ))}
      </div>
      {releasable.length > 0 && (
        <Card style={{ padding: '12px 16px', margin: '12px 0', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ ...muted, flex: 1 }}>Check each result, then release it to the doctor.</div>
          <TealBtn onClick={() => release(selected)} disabled={busy || selected.length === 0}>{busy ? 'Releasing…' : `Release selected (${selected.length})`}</TealBtn>
        </Card>
      )}
      <div style={{ marginTop: 12 }}>
        <PatientThread patientId={d.patient?.encounter_id} businessId={businessId} senderName={staffName} senderRole='Lab Technician' department='Laboratory' toast={toast} />
      </div>
    </div>
  )
}

function LineCard({ line, patient, repository, toast, onChanged, selected, canSelect, blocked, onSelect }) {
  const [mode, setMode] = useState(line.status === 'ordered' ? 'enter' : null) // 'enter' | 'cancel' | null
  const [form, setForm] = useState({})
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const def = line.definition
  const needsReason = line.status === 'resulted' || line.status === 'released'

  function startEdit() {
    const f = {}
    for (const v of line.latest?.values || []) f[line.catalogued ? v.code : 'result'] = v.value
    if (!line.catalogued && line.latest?.values?.[0]?.unit) f.unit = line.latest.values[0].unit
    setForm(f); setReason(''); setMode('enter')
  }
  async function save() {
    const { values, problem } = resultValues(line.catalogued ? def : null, form)
    if (problem) { toast(problem, { type: 'warning' }); return }
    if (needsReason && !reason.trim()) { toast(line.status === 'released' ? 'Enter the reason for amending a released result.' : 'Enter the reason for changing the results entered.', { type: 'warning' }); return }
    setBusy(true)
    try {
      await repository.recordLabResults({ itemId: line.id, values, reason: needsReason ? reason.trim() : null })
      toast(line.status === 'released' ? 'Amended. Release it again for the doctor.' : 'Saved. Release it when checked.')
      setMode(null); setForm({})
      await onChanged()
    } catch (e) {
      console.error('[Lab] results not saved', e)
      toast(hospitalErrorMessage(e, 'Could not save the results. Nothing was saved; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }
  async function cancel() {
    if (!reason.trim()) { toast('Enter why this test cannot be done.', { type: 'warning' }); return }
    setBusy(true)
    try {
      await repository.cancelLabItem({ itemId: line.id, reason: reason.trim() })
      toast('Recorded as not done; the doctor can see why.')
      setMode(null)
      await onChanged()
    } catch (e) {
      console.error('[Lab] cancel failed', e)
      toast(hospitalErrorMessage(e, 'Could not record it. Nothing was changed; please try again.'), { type: 'error' })
    }
    setBusy(false)
  }

  return (
    <Card style={{ padding: '14px 16px', border: `1px solid ${line.critical ? theme.danger : border}` }} aria-busy={busy} aria-label={line.name}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={sectionTitle}>{line.name}</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {!line.catalogued && <Pill label='Not in the catalogue' type='gray' />}
          {line.amended && <Pill label='Amended' type='purple' />}
          {line.critical && <Pill label='Critical' type='red' />}
          <Pill label={LINE_STATUS_LABEL[line.status] || line.status} type={STATUS_TONE[line.status] || 'gray'} />
        </div>
      </div>
      {line.status === 'cancelled' && <div style={muted}>Not done: {line.cancelReason} ({line.cancelledBy})</div>}

      {line.latest && mode !== 'enter' && <ValuesTable entry={line.latest} />}
      {line.latest && mode !== 'enter' && (
        <div style={muted}>Entered by {line.latest.by}{line.latest.reason ? ` · ${line.latest.reason}` : ''}{line.releasedBy && line.status === 'released' ? ` · released by ${line.releasedBy}` : ''}</div>
      )}
      {line.earlier.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary style={{ fontSize: 12, color: gray500, cursor: 'pointer' }}>Earlier entries ({line.earlier.length})</summary>
          {line.earlier.map((e) => <div key={e.entryNo} style={{ marginTop: 6 }}><ValuesTable entry={e} /><div style={muted}>Entry {e.entryNo} by {e.by}{e.reason ? ` · ${e.reason}` : ''}</div></div>)}
        </details>
      )}

      {mode === 'enter' && (
        <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          {line.catalogued ? (
            <div style={grid(180)}>
              {(def?.components || []).map((c) => {
                const flag = flagPreview(c, form[c.code], patient)
                const range = c.kind === 'numeric' ? pickRange(c.ranges, patient.sex, patient.ageYears) : null
                const id = `res-${line.id}-${c.code}`
                return (
                  <div key={c.code}>
                    {c.kind === 'choice'
                      ? <Sel id={id} label={c.label} value={form[c.code] || ''} onChange={(v) => setForm((f) => ({ ...f, [c.code]: v }))} options={(c.choices || []).map((x) => x.value)} placeholder='Choose…' />
                      : c.kind === 'text'
                        ? <Textarea id={id} label={c.label} value={form[c.code] || ''} onChange={(v) => setForm((f) => ({ ...f, [c.code]: v }))} rows={2} />
                        : <Inp id={id} label={`${c.label}${c.unit ? ` (${c.unit})` : ''}`} value={form[c.code] || ''} onChange={(v) => setForm((f) => ({ ...f, [c.code]: v }))} inputMode='decimal'
                            helperText={range ? `Range: ${rangeLabel(range, c.unit)}` : 'No reference range applies: not flagged.'} />}
                    <div aria-live='polite' style={{ minHeight: 22, marginTop: 2 }}><FlagPill flag={flag} /></div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div style={grid(180)}>
              <Textarea id={`res-${line.id}-result`} label='Result *' value={form.result || ''} onChange={(v) => setForm((f) => ({ ...f, result: v }))} rows={2} />
              <Inp id={`res-${line.id}-unit`} label='Unit' value={form.unit || ''} onChange={(v) => setForm((f) => ({ ...f, unit: v }))} />
            </div>
          )}
          {needsReason && <Inp id={`res-${line.id}-reason`} label={line.status === 'released' ? 'Reason for the amendment *' : 'Reason for the change *'} value={reason} onChange={setReason} />}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <TealBtn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save results'}</TealBtn>
            {line.status !== 'ordered' && <GhostBtn onClick={() => setMode(null)} disabled={busy}>Back</GhostBtn>}
          </div>
        </div>
      )}

      {mode === 'cancel' && (
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          <Inp id={`cancel-${line.id}`} label='Why this test cannot be done *' value={reason} onChange={setReason} placeholder='e.g. Sample haemolysed; recollect' />
          <div style={{ display: 'flex', gap: 8 }}>
            <TealBtn onClick={cancel} disabled={busy}>Record as not done</TealBtn>
            <GhostBtn onClick={() => setMode(line.status === 'ordered' ? 'enter' : null)} disabled={busy}>Back</GhostBtn>
          </div>
        </div>
      )}

      {mode === null && line.status !== 'cancelled' && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}>
          {line.status === 'resulted' && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minHeight: 44, fontSize: 13, color: navy }}>
              <input type='checkbox' checked={selected} disabled={!canSelect} onChange={(e) => onSelect(e.target.checked)} style={{ width: 18, height: 18, accentColor: theme.tealDeep }} />
              Select to release
            </label>
          )}
          {blocked && <span style={muted}>Another member must release this.</span>}
          {line.status === 'resulted' && <GhostBtn onClick={startEdit}>Change results</GhostBtn>}
          {line.status === 'released' && <GhostBtn onClick={startEdit}>Amend</GhostBtn>}
          {(line.status === 'resulted') && <GhostBtn onClick={() => { setReason(''); setMode('cancel') }}>Cannot be done</GhostBtn>}
        </div>
      )}
      {mode === 'enter' && line.status === 'ordered' && (
        <div style={{ marginTop: 6 }}><GhostBtn onClick={() => { setReason(''); setMode('cancel') }}>Cannot be done</GhostBtn></div>
      )}
    </Card>
  )
}

export function ValuesTable({ entry }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 8 }}>
      <thead><tr style={{ textAlign: 'left', color: gray500, fontSize: 11 }}><th scope='col'>Component</th><th scope='col'>Result</th><th scope='col'>Range applied</th><th scope='col'>Flag</th></tr></thead>
      <tbody>
        {entry.values.map((v) => (
          <tr key={v.code} style={{ borderTop: `1px solid ${border}` }}>
            <td style={{ padding: '4px 6px 4px 0' }}>{v.label}</td>
            <td style={{ padding: '4px 6px 4px 0', fontWeight: 700, color: navy }}>{v.value}{v.unit ? ` ${v.unit}` : ''}</td>
            <td style={{ padding: '4px 6px 4px 0', color: gray500 }}>{v.kind === 'numeric' ? (rangeLabel(v.range, v.unit) || 'None') : '—'}</td>
            <td style={{ padding: '4px 0' }}><FlagPill flag={v.flag} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
