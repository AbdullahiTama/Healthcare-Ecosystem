import { useState } from 'react'
import { theme } from '../../../styles/theme'
import { Input, GhostBtn, Loading } from '../../../components/ui'
import { hospitalErrorMessage } from '../services'
import { shortTime } from '../services/radiology'
import { muted } from '../nursing/shared'

// Choose a patient (by name, phone or registration number) and, where a visit is needed, one of their visits (the
// open one first). onPick({ clientId, name, patientId, regNo }).

export default function PatientPicker({ businessId, repository, needVisit = false, onPick, idPrefix = 'pp', label = 'Patient' }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState(null)
  const [visits, setVisits] = useState(null)
  const [chosen, setChosen] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function search(e) {
    e?.preventDefault()
    if (q.trim().length < 2) { setError('Type at least two letters or digits.'); return }
    setBusy(true)
    setError('')
    try {
      setRows(await repository.searchPatients(businessId, q))
    } catch (err) {
      console.error('[Care] patient search failed', err)
      setError(hospitalErrorMessage(err, 'Could not search. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  async function choose(p) {
    setChosen(p)
    if (!needVisit) { onPick({ clientId: p.client_id, name: p.full_name, patientId: null, regNo: p.last_reg_no }); return }
    setBusy(true)
    try {
      const v = (await repository.patientEncounters(p.client_id)) || []
      setVisits(v)
      const best = v.find((x) => !x.closed_at) || v[0]
      if (best) onPick({ clientId: p.client_id, name: p.full_name, patientId: best.id, regNo: best.reg_no })
    } catch (err) {
      console.error('[Care] visits failed', err)
      setError(hospitalErrorMessage(err, 'Could not load the visits. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <form onSubmit={search} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Input id={`${idPrefix}-q`} label={label} value={q} onChange={setQ} placeholder='Name, phone or registration number' style={{ flex: '1 1 220px' }} />
        <GhostBtn type='submit' disabled={busy}>Search</GhostBtn>
      </form>
      {busy && <Loading />}
      {error && <div role='alert' style={{ color: theme.danger, fontSize: 13, marginTop: 6 }}>{error}</div>}
      {rows && !chosen && (
        rows.length === 0 ? <div style={{ ...muted, marginTop: 6 }}>No patient found.</div> : (
          <ul aria-label='Matching patients' style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 6 }}>
            {rows.map((p) => (
              <li key={p.client_id}>
                <button type='button' onClick={() => choose(p)} style={{ width: '100%', textAlign: 'left', minHeight: 44, padding: '8px 12px', borderRadius: 8,
                  border: `1px solid ${theme.border}`, background: 'white', cursor: 'pointer', color: theme.navy, fontFamily: theme.fontFamily }}>
                  <strong>{p.full_name}</strong> <span style={muted}>{p.phone || ''}{p.last_reg_no ? ` · ${p.last_reg_no}` : ''}{p.open_status ? ` · open visit` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )
      )}
      {chosen && (
        <div style={{ marginTop: 8, fontSize: 13, color: theme.navy }}>
          <strong>{chosen.full_name}</strong>
          {needVisit && visits && visits.length === 0 && <span style={{ color: theme.danger }}> has no visits yet.</span>}
          {needVisit && visits && visits.length > 1 && (
            <label style={{ display: 'block', marginTop: 6 }}>
              <span style={muted}>Visit </span>
              <select aria-label='Visit' onChange={(e) => { const v = visits.find((x) => x.id === e.target.value); onPick({ clientId: chosen.client_id, name: chosen.full_name, patientId: v.id, regNo: v.reg_no }) }}
                defaultValue={(visits.find((x) => !x.closed_at) || visits[0]).id} style={{ minHeight: 40, borderRadius: 8, border: `1px solid ${theme.border}`, padding: '0 8px' }}>
                {visits.map((v) => <option key={v.id} value={v.id}>{v.reg_no} · {shortTime(v.created_at)}{v.closed_at ? '' : ' (open)'}</option>)}
              </select>
            </label>
          )}
          <GhostBtn onClick={() => { setChosen(null); setVisits(null); onPick(null) }} style={{ marginLeft: 8 }}>Change</GhostBtn>
        </div>
      )}
    </div>
  )
}
