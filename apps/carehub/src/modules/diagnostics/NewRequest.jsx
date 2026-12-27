import { useState } from 'react'
import { theme } from '../../styles/theme'
import { Card, Inp, Sel, Textarea, TealBtn, GhostBtn, Empty } from '../../components/ui'
import { refusalMessage } from '../../lib/dbErrors'
import { fmt, todayDate } from '../../lib/utils'
import { Check, sectionTitle, muted, grid } from '../hospital/nursing/shared'
import { KINDS } from './service'
import { useAction, Note } from './shared'

// A client asks for tests or brings a referral: find or add the client, choose, send. The database opens the visit (or
// uses the open one), orders through the same path as a doctor and makes the charges.

const BLANK = { priority: 'routine', notes: '', clinical_info: '', referred_by: '', referring_facility: '', referred_on: '', referral_note: '' }
const NEW_CLIENT = { full_name: '', phone: '', date_of_birth: '', gender: '' }

export default function NewRequest({ kind, businessId, services, details = false, repository, hospitalRepository, toast, onDone, onBill }) {
  const K = KINDS[kind]
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  const [searching, setSearching] = useState(false)
  const [client, setClient] = useState(null) // { id, full_name, phone }
  const [fresh, setFresh] = useState(null)
  const [picked, setPicked] = useState([])
  const [find, setFind] = useState('')
  const [form, setForm] = useState(BLANK)
  const [made, setMade] = useState(null)
  const { busy, run } = useAction(toast)
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }))
  const setNew = (k) => (v) => setFresh((f) => ({ ...f, [k]: v }))
  const offered = services.filter((s) => s.active)
  const shown = offered.filter((s) => picked.includes(s.id) || s.name.toLowerCase().includes(find.trim().toLowerCase()))
  const chosen = offered.filter((s) => picked.includes(s.id))
  const total = chosen.reduce((n, s) => n + (Number(s.price) || 0), 0)

  async function search(e) {
    e.preventDefault()
    if (q.trim().length < 2) { toast('Type at least two letters or digits.', { type: 'warning' }); return }
    setSearching(true)
    try { setFound(await hospitalRepository.searchClients(businessId, q)) } catch (err) {
      console.error('[Diagnostics] client search failed', err)
      toast(refusalMessage(err, 'Could not search. Check your connection and try again.'), { type: 'error' })
    }
    setSearching(false)
  }
  async function send() {
    if (!client && !fresh) { toast('Choose the client first.', { type: 'warning' }); return }
    if (fresh && (!fresh.full_name.trim() || !fresh.phone.trim())) { toast('Enter the client\'s full name and phone number.', { type: 'warning' }); return }
    if (!picked.length) { toast(`Choose at least one ${K.one}.`, { type: 'warning' }); return }
    const r = await run(() => repository.createRequest({ businessId, clientId: client?.id || null, client: fresh, services: picked, details: form }))
    if (r) { setMade({ ...r, name: client?.full_name || fresh.full_name, total, preparation: chosen.filter((s) => s.preparation) }); onDone?.() }
  }
  function again() { setMade(null); setClient(null); setFresh(null); setFound(null); setQ(''); setPicked([]); setForm(BLANK); setFind('') }

  if (made) {
    return (
      <Card style={{ padding: '18px 20px', display: 'grid', gap: 8 }} role='status'>
        <div style={sectionTitle}>Request {made.reference} sent</div>
        <div style={{ fontSize: 14, color: theme.navy }}>{made.name} · {chosen.map((s) => s.name).join(', ')}</div>
        {made.total > 0 && <div style={{ fontSize: 14, color: theme.navy }}>To pay: <strong>{fmt(made.total)}</strong></div>}
        {made.preparation.map((s) => <div key={s.id} style={muted}><strong>{s.name}:</strong> {s.preparation}</div>)}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
          {made.total > 0 && onBill && <TealBtn onClick={() => onBill({ id: made.client_id, full_name: made.name })}>Take payment</TealBtn>}
          <GhostBtn onClick={again}>New request</GhostBtn>
        </div>
      </Card>
    )
  }
  if (!offered.length) return <Empty message={`Add ${K.many} to the price list first.`} />

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card style={{ padding: '16px 18px' }}>
        <div style={sectionTitle}>Client</div>
        {client && <div style={{ marginTop: 8, fontSize: 14, color: theme.navy }}><strong>{client.full_name}</strong> <span style={muted}>{client.phone}</span> <GhostBtn onClick={() => setClient(null)}>Change</GhostBtn></div>}
        {fresh && (
          <div style={{ marginTop: 8, display: 'grid', gap: 10 }}>
            <div style={grid(180)}>
              <Inp id='nr-name' label='Full name *' value={fresh.full_name} onChange={setNew('full_name')} />
              <Inp id='nr-phone' label='Phone *' type='tel' value={fresh.phone} onChange={setNew('phone')} />
              <Inp id='nr-dob' label='Date of birth' type='date' value={fresh.date_of_birth} onChange={setNew('date_of_birth')} />
              <Sel id='nr-sex' label='Sex' value={fresh.gender} onChange={setNew('gender')} options={['Female', 'Male']} />
            </div>
            <div style={muted}>Sex and date of birth decide which reference range applies.</div>
            <div><GhostBtn onClick={() => setFresh(null)}>Search instead</GhostBtn></div>
          </div>
        )}
        {!client && !fresh && (
          <>
            <form onSubmit={search} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
              <Inp id='nr-q' label='Find a client' value={q} onChange={setQ} placeholder='Name or phone' style={{ flex: '1 1 220px' }} />
              <GhostBtn type='submit' disabled={searching}>{searching ? 'Searching…' : 'Search'}</GhostBtn>
              <GhostBtn onClick={() => setFresh({ ...NEW_CLIENT, ...(/^[\d +]+$/.test(q.trim()) ? { phone: q.trim() } : { full_name: q.trim() }) })}>New client</GhostBtn>
            </form>
            {found && found.length === 0 && <div style={{ ...muted, marginTop: 8 }} role='status'>No client found. Add them as a new client.</div>}
            {found?.length > 0 && (
              <ul aria-label='Matching clients' style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 6 }}>
                {found.map((c) => (
                  <li key={c.id}>
                    <button type='button' onClick={() => setClient(c)} style={{ width: '100%', textAlign: 'left', minHeight: 44, padding: '8px 12px', borderRadius: theme.radius.md, border: `1px solid ${theme.border}`,
                      background: 'white', cursor: 'pointer', color: theme.navy, fontFamily: theme.fontFamily }}><strong>{c.full_name}</strong> <span style={muted}>{c.phone}</span></button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
      <Card style={{ padding: '16px 18px' }}>
        <div style={sectionTitle}>{kind === 'lab' ? 'Tests' : 'Scans'}</div>
        <Inp id='nr-find' label={`Find a ${K.one}`} value={find} onChange={setFind} style={{ margin: '8px 0' }} />
        <div role='group' aria-label={kind === 'lab' ? 'Tests' : 'Scans'} style={{ ...grid(240), gap: 4, maxHeight: 320, overflowY: 'auto' }}>
          {shown.map((s) => <Check key={s.id} id={`nr-s-${s.id}`} label={`${s.name}${s.price != null ? ` · ${fmt(s.price)}` : ''}`} checked={picked.includes(s.id)}
            onChange={(on) => setPicked((p) => (on ? [...p, s.id] : p.filter((x) => x !== s.id)))} />)}
          {!shown.length && <div style={muted}>Nothing matches.</div>}
        </div>
      </Card>
      <Card style={{ padding: '16px 18px', display: 'grid', gap: 10 }}>
        <div style={sectionTitle}>Details</div>
        <div style={grid(180)}>
          <Sel id='nr-priority' label='Priority' value={form.priority} onChange={set('priority')} options={[{ value: 'routine', label: 'Routine' }, { value: 'urgent', label: 'Urgent' }]} />
          <Inp id='nr-ref' label='Referred by' value={form.referred_by} onChange={set('referred_by')} placeholder='Doctor or clinician' />
          <Inp id='nr-fac' label='Referring facility' value={form.referring_facility} onChange={set('referring_facility')} />
          {details && <Inp id='nr-refon' label='Referral date' type='date' max={todayDate()} value={form.referred_on} onChange={set('referred_on')} />}
        </div>
        <Textarea id='nr-notes' label={kind === 'lab' ? 'Notes for the laboratory' : 'Clinical indication'} rows={2} value={kind === 'lab' ? form.notes : form.clinical_info} onChange={set(kind === 'lab' ? 'notes' : 'clinical_info')} />
      </Card>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <TealBtn onClick={send} disabled={busy}>{busy ? 'Sending…' : 'Send request'}</TealBtn>
        <span style={{ fontSize: 14, color: theme.navy }} aria-live='polite'>{picked.length} chosen{total ? ` · ${fmt(total)}` : ''}</span>
      </div>
      <Note>A client with an open visit keeps that visit. Results are never held back for payment.</Note>
    </div>
  )
}
