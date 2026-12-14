import { useState } from 'react'
import { FileText, Printer } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Card, Input, Select, Textarea, TealBtn, GhostBtn, Pill, Loading, Empty, ErrorState } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import { ITEM_KINDS, MED_SOURCES, MED_DECISIONS, label, summaryProblems, summaryPayload, dischargeSummaryDocument } from '../services/extended'
import DocumentPreview from '../../../components/documents/DocumentPreview'
import { useLoad, sectionTitle, muted, grid } from '../nursing/shared'

// The discharge summary of a stay (carehub_20270220): diagnoses, procedures, referrals, follow-up, the course in
// hospital, instructions and the medication reconciliation (every medicine prescribed during the stay is decided).
// A doctor drafts and signs it; once signed it never changes and corrections are addenda. Nursing reads it.
// A signed summary is shown as a document first, then printed, saved as a PDF or shared (Part D): admission names the
// patient, visit and stay on it, brand the facility; documentActions are the preview's actions (tests replace them).

export default function DischargeSummary({ admissionId, admission, brand, modules = [], repository, notify, onChange, documentActions }) {
  const doc = useLoad(() => repository.dischargeSummary(admissionId), admissionId, { label: 'Discharge summary' })
  const [busy, setBusy] = useState(false)
  const doctor = modules.includes('doctor')
  async function start() {
    setBusy(true)
    try { await repository.startDischargeSummary(admissionId); await doc.reload() } catch (e) {
      console.error('[Discharge] start failed', e)
      notify(hospitalErrorMessage(e, 'Could not start the summary. Try again.'), { type: 'error' })
    } finally { setBusy(false) }
  }
  if (doc.status === 'loading') return <Loading />
  if (doc.status === 'error') return <ErrorState message={doc.error} onRetry={doc.reload} />
  const s = doc.data?.summary
  if (!s) {
    return (
      <Card style={{ padding: 16 }}>
        <h2 style={{ ...sectionTitle, margin: 0 }}>Discharge summary</h2>
        <Empty icon={<FileText size={36} />} message='Not started yet.' />
        {doctor && <TealBtn onClick={start} disabled={busy}>Start the discharge summary</TealBtn>}
      </Card>
    )
  }
  if (s.status === 'draft' && doctor) return <Editor summary={s} repository={repository} notify={notify} onSaved={() => { doc.reload(); onChange?.() }} />
  return <SignedView summary={s} doctor={doctor} repository={repository} notify={notify} onChange={doc.reload} admission={admission} brand={brand} documentActions={documentActions} />
}

function Editor({ summary, repository, notify, onSaved }) {
  const [d, setD] = useState(() => structuredClone({ hospital_course: summary.hospital_course || '', instructions: summary.instructions || '',
    follow_up_plan: summary.follow_up_plan || '', items: summary.items, medications: summary.medications }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problems = summaryProblems(d)
  const setItem = (i, k, v) => setD({ ...d, items: d.items.map((x, n) => (n === i ? { ...x, [k]: v } : x)) })
  const setMed = (i, k, v) => setD({ ...d, medications: d.medications.map((x, n) => (n === i ? { ...x, [k]: v } : x)) })

  async function save(sign) {
    setBusy(true)
    setError('')
    try {
      await repository.saveDischargeSummary({ summaryId: summary.id, payload: summaryPayload(d) })
      if (sign) {
        if (problems.length) { setError(problems.join(' ')); return }
        await repository.signDischargeSummary(summary.id)
        notify('Discharge summary signed. It can no longer be changed.')
      } else {
        notify('Draft saved.')
      }
      onSaved()
    } catch (err) {
      console.error('[Discharge] save failed', err)
      setError(hospitalErrorMessage(err, 'Could not save the summary. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={(e) => { e.preventDefault(); save(false) }} aria-label='Discharge summary draft' style={{ display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ ...sectionTitle, margin: 0 }}>Discharge summary (draft)</h2>
          <span style={muted}>Started by {summary.author_name} · last saved {shortTime(summary.updated_at)}</span>
        </div>
        <fieldset style={{ border: `1px solid ${theme.border}`, borderRadius: 8, padding: 10 }}>
          <legend style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>Diagnoses, procedures, referrals and follow-up</legend>
          {d.items.map((it, i) => (
            <div key={i} style={grid(150)}>
              <Select id={`dsi-kind-${i}`} label='Kind' value={it.kind} onChange={(v) => setItem(i, 'kind', v)} options={ITEM_KINDS} />
              {it.kind === 'diagnosis' && <Select id={`dsi-role-${i}`} label='Diagnosis' value={it.role || 'secondary'} onChange={(v) => setItem(i, 'role', v)}
                options={[{ value: 'principal', label: 'Principal' }, { value: 'secondary', label: 'Secondary' }]} />}
              <Input id={`dsi-desc-${i}`} label='Description' value={it.description || ''} onChange={(v) => setItem(i, 'description', v)} />
              <Input id={`dsi-detail-${i}`} label='Detail (optional)' value={it.detail || ''} onChange={(v) => setItem(i, 'detail', v)} />
              <GhostBtn onClick={() => setD({ ...d, items: d.items.filter((_, n) => n !== i) })}>Remove</GhostBtn>
            </div>
          ))}
          <GhostBtn onClick={() => setD({ ...d, items: [...d.items, { kind: 'diagnosis', role: 'secondary', description: '' }] })}>Add a line</GhostBtn>
        </fieldset>
        <Textarea id='ds-course' label='Course in hospital' value={d.hospital_course} onChange={(v) => setD({ ...d, hospital_course: v })} rows={4} />
        <Textarea id='ds-instructions' label='Discharge instructions' value={d.instructions} onChange={(v) => setD({ ...d, instructions: v })} rows={3} />
        <Textarea id='ds-followup' label='Follow-up plan (or say none is needed)' value={d.follow_up_plan} onChange={(v) => setD({ ...d, follow_up_plan: v })} rows={2} />
        <fieldset style={{ border: `1px solid ${theme.border}`, borderRadius: 8, padding: 10 }}>
          <legend style={{ fontSize: 13, fontWeight: 700, color: theme.navy }}>Medication reconciliation</legend>
          <div style={muted}>Every medicine prescribed during the stay is listed; decide each. Add medicines taken before admission.</div>
          {d.medications.map((m, i) => (
            <div key={i} style={{ borderTop: `1px solid ${theme.border}`, paddingTop: 8, marginTop: 8 }}>
              <div style={{ fontSize: 13, color: theme.navy }}><strong>{m.medicine_name || 'New medicine'}</strong> <span style={muted}>· {label(MED_SOURCES, m.source)}</span></div>
              <div style={grid(140)}>
                {!m.prescription_item_id && <Input id={`dsm-name-${i}`} label='Medicine' value={m.medicine_name || ''} onChange={(v) => setMed(i, 'medicine_name', v)} />}
                <Input id={`dsm-dose-${i}`} label='Dose' value={m.dose || ''} onChange={(v) => setMed(i, 'dose', v)} />
                <Input id={`dsm-freq-${i}`} label='Frequency' value={m.frequency || ''} onChange={(v) => setMed(i, 'frequency', v)} />
                <Select id={`dsm-dec-${i}`} label='Decision' value={m.decision || ''} onChange={(v) => setMed(i, 'decision', v)} options={MED_DECISIONS} placeholder='Decide' />
                {['change', 'stop'].includes(m.decision) && <Input id={`dsm-reason-${i}`} label='Reason' value={m.reason || ''} onChange={(v) => setMed(i, 'reason', v)} />}
                <Input id={`dsm-instr-${i}`} label='Instructions (optional)' value={m.instructions || ''} onChange={(v) => setMed(i, 'instructions', v)} />
                {!m.prescription_item_id && <GhostBtn onClick={() => setD({ ...d, medications: d.medications.filter((_, n) => n !== i) })}>Remove</GhostBtn>}
              </div>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <GhostBtn onClick={() => setD({ ...d, medications: [...d.medications, { source: 'pre_admission', medicine_name: '', decision: '' }] })}>Add a medicine taken before admission</GhostBtn>
            <GhostBtn onClick={() => setD({ ...d, medications: [...d.medications, { source: 'new', medicine_name: '', decision: 'new' }] })}>Add a new medicine</GhostBtn>
          </div>
        </fieldset>
        {problems.length > 0 && (
          <div role='status' style={{ fontSize: 13, color: theme.warning }}>
            Before signing: <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        )}
        {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <GhostBtn type='submit' disabled={busy}>Save draft</GhostBtn>
          <TealBtn onClick={() => save(true)} disabled={busy || problems.length > 0}>Sign</TealBtn>
        </div>
      </form>
    </Card>
  )
}

function SignedView({ summary: s, doctor, repository, notify, onChange, admission, brand, documentActions }) {
  const [add, setAdd] = useState(null)
  const [preview, setPreview] = useState(null)
  function showDocument() {
    try { setPreview(dischargeSummaryDocument(s, { admission, brand })) } catch (e) {
      console.error('[Discharge] document failed', e)
      notify('The summary could not be prepared. Try again.', { type: 'error' })
    }
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const by = (k) => s.items.filter((i) => i.kind === k)
  async function submit(e) {
    e.preventDefault()
    if (!add.body.trim() || (add.kind === 'correction' && !add.reason.trim())) { setError(add.kind === 'correction' ? 'Write the correction and its reason.' : 'Write the addendum.'); return }
    setBusy(true)
    setError('')
    try {
      await repository.addDischargeAddendum({ summaryId: s.id, kind: add.kind, body: add.body, reason: add.reason || null })
      setAdd(null)
      notify('Added to the summary.')
      onChange()
    } catch (err) {
      console.error('[Discharge] addendum failed', err)
      setError(hospitalErrorMessage(err, 'Could not add it. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card style={{ padding: 16 }}>
      {preview && <DocumentPreview show document={preview} actions={documentActions} onClose={() => setPreview(null)} />}
      <article aria-label='Discharge summary'>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <h2 style={{ ...sectionTitle, margin: 0 }}>Discharge summary</h2>
          <span style={{ display: 'flex', gap: 6 }}>
            <Pill label={s.status === 'signed' ? `Signed ${shortTime(s.signed_at)} by ${s.signed_by_name}` : 'Draft (a doctor signs it)'} type={s.status === 'signed' ? 'green' : 'amber'} />
            {s.status === 'signed' && <GhostBtn onClick={showDocument}><Printer size={13} aria-hidden='true' /> Print, save or share</GhostBtn>}
          </span>
        </div>
        {[['diagnosis', 'Diagnoses'], ['procedure', 'Procedures'], ['referral', 'Referrals'], ['follow_up', 'Follow-up']].map(([k, t]) => by(k).length > 0 && (
          <section key={k} style={{ marginTop: 8 }}>
            <h3 style={{ fontSize: 13, color: theme.navy, margin: 0 }}>{t}</h3>
            <ul style={{ margin: '2px 0 0', paddingLeft: 18, fontSize: 13 }}>{by(k).map((i) => <li key={i.id}>{i.description}{i.role === 'principal' ? ' (principal)' : ''}{i.detail ? ` · ${i.detail}` : ''}</li>)}</ul>
          </section>
        ))}
        {[['hospital_course', 'Course in hospital'], ['instructions', 'Instructions'], ['follow_up_plan', 'Follow-up plan']].map(([k, t]) => s[k] && (
          <section key={k} style={{ marginTop: 8 }}><h3 style={{ fontSize: 13, color: theme.navy, margin: 0 }}>{t}</h3><p style={{ fontSize: 13, margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>{s[k]}</p></section>
        ))}
        <section style={{ marginTop: 8 }}>
          <h3 style={{ fontSize: 13, color: theme.navy, margin: 0 }}>Medicines</h3>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr style={{ textAlign: 'left', color: theme.gray500 }}><th scope='col'>Medicine</th><th scope='col'>Decision</th><th scope='col'>Detail</th></tr></thead>
            <tbody>
              {s.medications.map((m) => (
                <tr key={m.id} style={{ borderTop: `1px solid ${theme.border}` }}>
                  <td>{m.medicine_name}<div style={muted}>{label(MED_SOURCES, m.source)}</div></td>
                  <td>{m.decision ? label(MED_DECISIONS, m.decision) : 'Not decided'}</td>
                  <td>{[m.dose, m.route, m.frequency, m.duration, m.reason && `Reason: ${m.reason}`, m.instructions].filter(Boolean).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        {s.addenda.length > 0 && (
          <section style={{ marginTop: 8 }}>
            <h3 style={{ fontSize: 13, color: theme.navy, margin: 0 }}>Addenda and corrections</h3>
            <ul style={{ margin: '2px 0 0', paddingLeft: 18, fontSize: 13 }}>
              {s.addenda.map((x) => <li key={x.id}><strong>{x.kind === 'correction' ? 'Correction' : 'Addendum'}</strong> {shortTime(x.created_at)} · {x.author_name}: {x.body}{x.reason ? ` (reason: ${x.reason})` : ''}</li>)}
            </ul>
          </section>
        )}
      </article>
      {doctor && s.status === 'signed' && (add ? (
        <form onSubmit={submit} aria-label='Add to the signed summary' style={{ display: 'grid', gap: 8, marginTop: 12 }}>
          <Select id='dsa-kind' label='Kind' value={add.kind} onChange={(v) => setAdd({ ...add, kind: v })} options={[{ value: 'addendum', label: 'Addendum' }, { value: 'correction', label: 'Correction' }]} />
          <Textarea id='dsa-body' label='Text' value={add.body} onChange={(v) => setAdd({ ...add, body: v })} rows={3} />
          {add.kind === 'correction' && <Input id='dsa-reason' label='Reason for the correction' value={add.reason} onChange={(v) => setAdd({ ...add, reason: v })} />}
          {error && <div role='alert' style={{ color: theme.danger, fontSize: 13 }}>{error}</div>}
          <div style={{ display: 'flex', gap: 8 }}>
            <TealBtn type='submit' disabled={busy}>Add</TealBtn>
            <GhostBtn onClick={() => setAdd(null)}>Cancel</GhostBtn>
          </div>
        </form>
      ) : <div style={{ marginTop: 12 }}><GhostBtn onClick={() => setAdd({ kind: 'addendum', body: '', reason: '' })}>Add an addendum or correction</GhostBtn></div>)}
    </Card>
  )
}
