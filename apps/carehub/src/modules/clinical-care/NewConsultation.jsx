import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useNavigationType, useSearchParams } from 'react-router-dom'
import { FileText, Smartphone } from 'lucide-react'
import { theme } from '../../styles/theme'
import { Card, Pill, Loading, Empty, ErrorState, GhostBtn, RedBtn, TealBtn, ConfirmDialog } from '../../components/ui'
import { newUuid } from '../../lib/uuid'
import { consultationRepository as defaultRepository } from '../consultation/repositories'
import { patientRepository as defaultPatients } from './repositories'
import { deviceBackup as defaultBackup, backupScope } from './services/deviceBackup'
import { reconcileDraft, contentKey } from './services/autosave'
import { emptyConsultation, prefillFromPatient, fromRow, toDraftPayload, CONSULTATION_TYPE_LABEL, consultationErrorMessage } from './services/consultationForm'
import ConsultationEditor from './components/ConsultationEditor'
import PatientSearch from './components/PatientSearch'
import RouteNotice from './components/RouteNotice'

const { navy, gray500 } = theme
const sectionTitle = { fontSize: 15, fontWeight: 800, color: navy, margin: '0 0 4px' }
const sectionHint = { fontSize: 12.5, color: gray500, margin: '0 0 12px' }
const when = (v) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')

// New Consultation: start one for a patient, or carry on with a draft.
//
// URL: ?draft=<id> opens that draft; ?draft=<id>&client=<id> starts a new one for the patient (the id is chosen here,
// so the draft keeps it from its first save, and a reload reopens the same draft). ?client=<id> alone (from a
// patient's record or Clients) starts a new draft for them. With neither, the draft left open last time is reopened,
// so navigating away and back, a reload or a closed tab all return the pharmacist to where they were.
export default function NewConsultation({ brand, products, staffName, staffId, showToast = () => {}, repository = defaultRepository, patients = defaultPatients, backup = defaultBackup }) {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const scope = backupScope(brand?.id, staffId)
  const draftId = params.get('draft')
  const clientParam = params.get('client')
  const autoOpened = useRef(false)
  // Browser Back (and the first load) is a POP: reopening the draft then would send the pharmacist straight back to
  // the screen they just left. A forward navigation to New Consultation (the tab, the menu) reopens it.
  const navigationType = useNavigationType()

  useEffect(() => {
    if (draftId) return
    if (clientParam) {
      setParams({ draft: newUuid(), client: clientParam }, { replace: true })
      return
    }
    if (autoOpened.current || navigationType === 'POP') return
    autoOpened.current = true
    const open = backup.getOpen(scope)
    if (open) setParams({ draft: open }, { replace: true, state: { notice: 'Picked up where you left off.' } })
  }, [draftId, clientParam, scope, backup, setParams, navigationType])

  if (draftId) {
    return (
      <DraftLoader key={draftId} brand={brand} products={products} staffName={staffName} scope={scope} draftId={draftId} clientId={clientParam}
        repository={repository} patients={patients} backup={backup} showToast={showToast}
        onDone={(notice) => setParams({}, { state: notice ? { notice } : undefined })}
        onCompleted={(clientId, consultationId, notice) => navigate(`/dashboard/consultation/patients?patient=${clientId}&consultation=${consultationId}`, { state: notice ? { notice } : undefined })} />
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <RouteNotice />
      <Card style={{ padding: 18 }}>
        <h2 style={sectionTitle}>Start a consultation</h2>
        <p style={sectionHint}>Choose the patient first. The consultation saves itself as you type, so it can be finished later, on this device or another.</p>
        <PatientSearch businessId={brand?.id} actionLabel='Start consultation for' patients={patients}
          onSelect={(p) => setParams({ draft: newUuid(), client: p.id })} />
      </Card>
      <DraftList brand={brand} scope={scope} repository={repository} backup={backup} showToast={showToast} onResume={(id) => setParams({ draft: id })} />
    </div>
  )
}

// Loads what to open for a draft: the database draft, the copy kept on this device, or (a new draft) an empty form
// filled from the patient's record. reconcileDraft decides between the two copies.
function DraftLoader({ brand, products, staffName, scope, draftId, clientId, repository, patients, backup, showToast, onDone, onCompleted }) {
  const [state, setState] = useState({ phase: 'loading' })
  const [reload, setReload] = useState(0)

  const load = useCallback(async () => {
    setState({ phase: 'loading' })
    const local = backup.load(scope, draftId)
    let server = null
    let unreachable = false
    try {
      server = await repository.getById(draftId)
    } catch (e) {
      console.warn('Clinical Care: draft could not be read from the database:', e?.message)
      unreachable = true
    }
    if (server && server.status === 'signed') {
      backup.remove(scope, draftId)
      backup.setOpen(scope, null)
      setState({ phase: 'signed', clientId: server.client_id })
      return
    }
    if (unreachable && !local) { setState({ phase: 'error' }); return }

    const patientId = server?.client_id || local?.clientId || clientId
    if (!patientId) {
      backup.setOpen(scope, null)
      setState({ phase: 'missing' })
      return
    }
    let client = null
    let profile = null
    try {
      const found = await Promise.all([patients.getPatient(patientId, brand.id), patients.getProfile(patientId)])
      client = found[0]
      profile = found[1]
    } catch (e) {
      console.warn('Clinical Care: patient could not be read:', e?.message)
      if (!local) { setState({ phase: 'error' }); return }
    }
    if (!client) client = local ? { id: patientId, full_name: local.clientName || server?.client_name || 'Patient' } : null
    if (!client) { backup.setOpen(scope, null); setState({ phase: 'missing' }); return }

    const serverDraft = server ? { content: fromRow(server, { staffName }), revision: Number(server.revision) || 1 } : null
    const same = (l, s) => contentKey(l.clientId, toDraftPayload(l.content)) === contentKey(server.client_id, toDraftPayload(s.content))
    let opened
    if (unreachable) {
      // The database could not be asked: open the device copy on top of the revision it was made from.
      opened = { content: local.content, revision: local.baseRevision || 0, pending: true, conflict: false, source: 'device' }
    } else {
      opened = reconcileDraft(serverDraft, local, same)
    }
    if (!opened) {
      // A new draft: nothing saved anywhere yet. Pending, so the first save creates it straight away.
      opened = { content: prefillFromPatient(emptyConsultation({ staffName }), client, profile), revision: 0, pending: true, conflict: false, source: 'new' }
    }
    setState({ phase: 'ready', client, profile, opened })
  }, [backup, scope, draftId, repository, patients, brand?.id, clientId, staffName])

  useEffect(() => { load() }, [load, reload])

  if (state.phase === 'loading') return <Loading text='Opening the consultation...' />
  if (state.phase === 'error') {
    return <ErrorState variant='network' message='This consultation could not be opened. Check your connection and try again.' onRetry={load} />
  }
  if (state.phase === 'missing') {
    return (
      <Empty icon={<FileText size={40} color={theme.gray300} strokeWidth={1.5} />} title='Draft not found'
        description='It may have been completed or discarded on another device.' action='Back to New Consultation' onAction={() => onDone()} />
    )
  }
  if (state.phase === 'signed') {
    return (
      <Empty icon={<FileText size={40} color={theme.gray300} strokeWidth={1.5} />} title='Already completed'
        description='This consultation has been completed and signed. It is in the patient record.' action="Open the patient's record"
        onAction={() => onCompleted(state.clientId, draftId)} />
    )
  }
  const { client, profile, opened } = state
  return (
    <>
    <RouteNotice />
    <ConsultationEditor brand={brand} products={products} scope={scope} draftId={draftId} client={client} profile={profile}
      initialContent={opened.content} initialRevision={opened.revision} initialPending={opened.pending} initialConflict={opened.conflict}
      restoredFromDevice={opened.source === 'device'} repository={repository} backup={backup} showToast={showToast}
      // Loading first, in the same update: the editor must not be shown again with the version being given up (its
      // device copy would be written back before the reload reads it).
      onReloadSaved={() => { setState({ phase: 'loading' }); setReload((n) => n + 1) }} onLeave={onDone} onDiscarded={onDone}
      onCompleted={(signed, notice) => onCompleted(client.id, draftId, notice)} />
    </>
  )
}

// The pharmacist's own drafts: those saved to their account (any device) and those only on this device (created or
// changed while offline). Drafts are private to their author; nobody else sees them here.
function DraftList({ brand, scope, repository, backup, showToast, onResume }) {
  const [drafts, setDrafts] = useState([])
  const [state, setState] = useState('loading')
  const [discarding, setDiscarding] = useState(null)

  const load = useCallback(async () => {
    if (!brand?.id) return
    setState('loading')
    const local = backup.list(scope)
    let server = []
    let failed = false
    try {
      server = (await repository.listMyDrafts(brand.id)) || []
    } catch (e) {
      console.warn('Clinical Care: drafts could not be listed:', e?.message)
      failed = true
    }
    const byId = new Map()
    server.forEach((r) => byId.set(r.id, {
      id: r.id, clientName: r.client_name, date: r.consultation_date, types: r.types?.selected || [], updatedAt: r.updated_at, saved: true, onDevice: false,
    }))
    local.forEach((l) => {
      const known = byId.get(l.draftId)
      if (known) { known.onDevice = l.synced === false; return }
      byId.set(l.draftId, {
        id: l.draftId, clientName: l.clientName, date: l.content?.consultation_date, types: l.content?.data?.type_of_consultation?.selected || [],
        updatedAt: new Date(l.savedAt).toISOString(), saved: false, onDevice: true,
      })
    })
    setDrafts([...byId.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))))
    setState(failed && local.length === 0 ? 'error' : failed ? 'partial' : 'ready')
  }, [brand?.id, backup, scope, repository])

  useEffect(() => { load() }, [load])

  async function discard(d) {
    setDiscarding(null)
    try {
      // Already gone (discarded on another device) is what was asked for.
      if (d.saved) await repository.discardDraft(d.id).catch((e) => { if (!/CONSULT_NOT_FOUND/.test(String(e?.message))) throw e })
      backup.remove(scope, d.id)
      if (backup.getOpen(scope) === d.id) backup.setOpen(scope, null)
      setDrafts((list) => list.filter((x) => x.id !== d.id))
      showToast('Draft discarded.', { type: 'success' })
    } catch (e) {
      console.error('Clinical Care: discarding a draft failed:', e?.message)
      showToast(consultationErrorMessage(e, 'The draft could not be discarded. Check your connection and try again.'), { type: 'error' })
    }
  }

  return (
    <Card style={{ padding: 18 }}>
      <h2 style={sectionTitle}>Your drafts</h2>
      <p style={sectionHint}>Consultations you started and have not completed. Only you can see your drafts.</p>
      {state === 'loading' && <Loading text='Loading your drafts...' />}
      {state === 'error' && <ErrorState variant='network' message='Your drafts could not be loaded. Check your connection and try again.' onRetry={load} />}
      {state === 'partial' && <div role='status' style={{ fontSize: 12.5, color: theme.warning, marginBottom: 10 }}>Offline: showing the drafts kept on this device only.</div>}
      {(state === 'ready' || state === 'partial') && drafts.length === 0 && (
        <div style={{ fontSize: 13, color: gray500 }}>No drafts. Every consultation you started has been completed or discarded.</div>
      )}
      {(state === 'ready' || state === 'partial') && drafts.length > 0 && (
        <ul aria-label='Your drafts' style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {drafts.map((d) => (
            <li key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: navy }}>{d.clientName || 'Patient'}</div>
                <div style={{ fontSize: 12, color: gray500 }}>
                  {[d.types.map((k) => CONSULTATION_TYPE_LABEL[k]).filter(Boolean).join(', ') || 'Type not chosen yet', d.updatedAt && 'last changed ' + when(d.updatedAt)].filter(Boolean).join(' · ')}
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <Pill label='Draft' type='gray' />
                  {d.onDevice && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Smartphone size={12} color={theme.warning} aria-hidden='true' />
                      <Pill label={d.saved ? 'Newer changes on this device' : 'Only on this device'} type='amber' />
                    </span>
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <RedBtn onClick={() => setDiscarding(d)} aria-label={'Discard the draft for ' + (d.clientName || 'this patient')}>Discard</RedBtn>
                <TealBtn onClick={() => onResume(d.id)} aria-label={'Resume the draft for ' + (d.clientName || 'this patient')}>Resume</TealBtn>
              </div>
            </li>
          ))}
        </ul>
      )}
      {state === 'partial' && <GhostBtn onClick={load} style={{ marginTop: 10 }}>Try again</GhostBtn>}
      <ConfirmDialog show={!!discarding} onClose={() => setDiscarding(null)} onConfirm={() => discard(discarding)}
        title='Discard this draft?' confirmLabel='Discard draft'
        consequence={`The consultation draft for ${discarding?.clientName || 'this patient'} is deleted and cannot be recovered.`} />
    </Card>
  )
}
