import { useCallback, useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { ErrorState, Loading } from '../../../components/ui'
import { VIGIACCESS_PUBLIC_URL } from '@care-ecosystem/shared-pharmacovigilance'
import { getVigiAccessStatus } from '../vigiAccess'
import { Panel, muted, strong } from './ui'

const STATES = {
  disabled: 'Not connected. CareFindHub shows no figures from VigiAccess, and has asked for none.',
  not_configured: 'Switched on, but not set up: the credentials from the Uppsala Monitoring Centre are missing.',
  contract_unavailable: 'Credentials are present, but the connection is not built: it waits for the Uppsala Monitoring Centre’s documentation and our agreement with them.',
}

// Global statistics on a medicine: a link to the public website while no agreement with the UMC exists. It shows no
// number of its own, and no example of one.
export default function MedicineSafety({ getStatus = getVigiAccessStatus }) {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(false)
  const load = useCallback(async () => {
    setError(false); setStatus(null)
    try { setStatus(await getStatus()) } catch (e) { console.warn('[pv] VigiAccess status', e?.message || e); setError(true) }
  }, [getStatus])
  useEffect(() => { load() }, [load])
  return (
    <Panel title="Medicine safety intelligence" sub="Worldwide statistics on suspected side effects, from VigiAccess, the public site of the WHO’s global database.">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error ? <ErrorState message="We could not check the connection." onRetry={load} /> : !status ? <Loading text="Checking the connection…" /> : <p role="status" style={{ ...muted, color: 'var(--fg)' }}>{STATES[status.state] || STATES.disabled}</p>}
        <p style={{ margin: 0 }}><a href={VIGIACCESS_PUBLIC_URL} target="_blank" rel="noopener noreferrer" style={{ ...strong, color: 'var(--teal)', display: 'inline-flex', gap: 6, alignItems: 'center' }}><ExternalLink size={14} aria-hidden="true" /> Search a medicine on VigiAccess</a></p>
        <div>
          <p style={strong}>Before you use its figures</p>
          <ul style={{ ...muted, paddingLeft: 18, marginTop: 4 }}>
            <li>They count reports of suspected reactions. A report does not prove that the medicine caused the reaction.</li>
            <li>They do not show how often a reaction happens, and cannot be used to compare how safe two medicines are.</li>
            <li>Do not use them to diagnose a patient, choose a treatment or declare a product unsafe.</li>
            <li>They are not CareFindHub’s own cases, which are counted separately.</li>
          </ul>
        </div>
      </div>
    </Panel>
  )
}
