import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { Loading, ErrorState, GhostBtn } from '../../../components/ui'
import { orderFollowUps } from '../services/followUps'
import { FollowUpItem, FollowUpModals } from './FollowUpItem'

const { navy, gray600 } = theme

// The programme page's follow-ups: the patient's follow-ups that are part of this programme (programme_id), open ones
// first, each with its actions; and Schedule a follow-up, already part of the programme. Rendered inside ProgrammeView
// by the Treatments tab and the patient record. onChanged: after a save (the patient record refreshes its own card).
// Docs: Pharmacy-Clinical-Care.md §10.
export default function ProgrammeFollowUps({ brand, programme: p, today, followUps, patients, consultations, treatments, showToast = () => {}, onChanged = () => {} }) {
  const [state, setState] = useState('loading')
  const [list, setList] = useState([])
  const [modal, setModal] = useState(null)
  const toast = useRef(showToast)
  useEffect(() => { toast.current = showToast })

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setState('loading')
    try {
      const rows = (await followUps.listForPatient(p.client_id, brand.id)) || []
      setList(rows.filter((fu) => fu.programme_id === p.id))
      setState('ready')
    } catch (e) {
      console.error('Clinical Care: the programme\'s follow-ups failed to load:', e?.message)
      if (!quiet) setState('error')
      else toast.current('The follow-ups could not be refreshed. Check your connection.', { type: 'warning' })
    }
  }, [p.client_id, p.id, brand?.id, followUps])
  useEffect(() => { load() }, [load])

  const ordered = useMemo(() => orderFollowUps(list, today), [list, today])
  const patient = { id: p.client_id, full_name: p.client?.full_name || '', phone: p.client?.phone || '' }
  const headingId = 'tx-followups-' + p.id

  return (
    <section aria-labelledby={headingId}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '4px 0 6px' }}>
        <h3 id={headingId} style={{ fontSize: 14, fontWeight: 800, color: navy, margin: 0 }}>Follow-ups{state === 'ready' ? ` (${list.length})` : ''}</h3>
        {p.status === 'active' && (
          <GhostBtn style={{ marginLeft: 'auto' }} aria-label={`Schedule a follow-up as part of the programme ${p.title}`}
            onClick={() => setModal({ kind: 'schedule', followUp: null, preset: { programme_id: p.id, condition: p.condition || '', reason: p.title } })}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Plus size={13} aria-hidden='true' /> Schedule a follow-up</span>
          </GhostBtn>
        )}
      </div>
      {state === 'loading' && <Loading text='Loading follow-ups...' />}
      {state === 'error' && <ErrorState message='The follow-ups could not be loaded. Check your connection and try again.' onRetry={() => load()} />}
      {state === 'ready' && ordered.length === 0 && (
        <div style={{ fontSize: 12, color: gray600 }}>No follow-up is part of this programme. Follow-ups scheduled with it appear here with their outcomes.</div>
      )}
      {state === 'ready' && ordered.length > 0 && (
        <ul aria-label={`Follow-ups of the programme ${p.title}, open first`} style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {ordered.map((fu) => (
            <li key={fu.id}>
              <FollowUpItem followUp={{ ...fu, client: fu.client || patient, programme: fu.programme || { title: p.title } }} today={today} onAction={(kind, f) => setModal({ kind, followUp: f })} />
            </li>
          ))}
        </ul>
      )}
      <FollowUpModals modal={modal} brand={brand} today={today} followUps={followUps} patients={patients} consultations={consultations} treatments={treatments} patient={patient}
        onClose={() => setModal(null)}
        onDone={(message) => { setModal(null); toast.current(message, { type: 'success' }); load({ quiet: true }); onChanged() }} />
    </section>
  )
}
