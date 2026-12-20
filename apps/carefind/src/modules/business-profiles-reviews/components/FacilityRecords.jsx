// What has been checked about a facility, its insurance listings and its accessibility, each from its own record and in
// its own words (lib/careLabels.js). Nothing here says "verified" on its own: every line names what was checked,
// against what, and when. A part whose data is not available yet is left out; an empty part says so plainly.
import { useCallback, useEffect, useState } from 'react'
import { theme } from '../../../styles/theme'
import { ACCESS_TEXT, insuranceLabel, verificationLabel } from '../../../lib/careLabels.js'
import { businessProfileRepository } from '../repositories/businessProfileRepository.js'

const heading = { fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 8px 0' }
const line = { margin: '0 0 6px', fontSize: 13, color: theme.navy, lineHeight: 1.45 }
const muted = { margin: '0 0 6px', fontSize: 12.5, color: '#4B5B55', lineHeight: 1.45 }

export default function FacilityRecords({ businessId, repository = businessProfileRepository }) {
  // Same loading pattern as the rest of BusinessProfile (effects, not react-query). A stale response for a previous
  // business is dropped when the id changes.
  const [state, setState] = useState({ status: 'loading', data: null })
  const [attempt, setAttempt] = useState(0)
  const refetch = useCallback(() => setAttempt((n) => n + 1), [])
  useEffect(() => {
    if (!businessId) return undefined
    let live = true
    setState({ status: 'loading', data: null })
    repository.getFacilityRecords(businessId)
      .then((data) => { if (live) setState({ status: 'ready', data }) })
      .catch((err) => {
        console.error('[FacilityRecords] load failed', err?.message || err)
        if (live) setState({ status: 'error', data: null })
      })
    return () => { live = false }
  }, [businessId, repository, attempt])
  const isLoading = state.status === 'loading'
  const isError = state.status === 'error'
  const data = state.data
  if (isLoading) return null
  if (isError) {
    return (
      <p role="alert" style={{ ...muted, marginBottom: 18 }}>
        Checks, insurance and accessibility could not be loaded.{' '}
        <button type="button" onClick={() => refetch()} style={{ background: 'none', border: 'none', padding: 0, minHeight: 24, color: theme.tealDeep, fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}>Load them again</button>
      </p>
    )
  }
  if (!data) return null
  const { verifications, insurance, accessibility } = data
  const checks = (verifications || []).map((v) => verificationLabel(v)).filter(Boolean)
  const plans = (insurance || []).map((l) => ({ id: l.id, text: insuranceLabel({ ...l, scheme_name: l.insurance_schemes?.name }), plan: l.plan_name })).filter((p) => p.text)
  const features = (accessibility || []).filter((a) => a.status === 'available').map((a) => ACCESS_TEXT[a.feature] || a.feature)
  if (!verifications && !plans.length && !features.length) return null

  return (
    <section aria-label="Checks, insurance and accessibility" style={{ marginBottom: 22 }}>
      {verifications && (
        <>
          <h2 style={heading}>What has been checked</h2>
          {checks.length
            ? <ul style={{ margin: '0 0 12px', paddingLeft: 18 }}>{checks.map((c) => <li key={c} style={line}>{c}</li>)}</ul>
            : <p style={muted}>CareFind has not recorded any checks for this listing yet. The details here come from the provider.</p>}
        </>
      )}
      {plans.length > 0 && (
        <>
          <h2 style={heading}>Insurance</h2>
          {plans.map((p) => <p key={p.id} style={line}>{p.text}{p.plan ? ` Plan: ${p.plan}.` : ''}</p>)}
        </>
      )}
      {features.length > 0 && (
        <>
          <h2 style={heading}>Accessibility</h2>
          <p style={line}>The provider says: {features.join(', ')}.</p>
        </>
      )}
    </section>
  )
}
