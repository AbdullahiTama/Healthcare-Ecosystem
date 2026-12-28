import { useState, useEffect, useRef } from 'react'
import { Button, Input } from '../../components/ui'
import { theme } from '../../styles/theme'
import { PUBLIC_COMPANY_LABEL, ROUTE_SELECTION_KINDS, companyTypeLabel, contactEmailProblem } from './routing'

// ── CompanySelector ─────────────────────────────────────────────────────────
// Optional per-product responsible-company picker for the CareHub ADR form.
// Three modes: a registered Manufacturer / Importer from the eligible-company
// search, explicit "I don't know", or manual candidate text. Manual text is
// stored as an unverified candidate only and can never verify an organisation
// (enforced again server-side). On a draft, a new choice replaces the
// product's earlier one (carehub_20270130_adr_facility_company_routing); at
// submission a registered company receives the case in its PV Tracker, and
// anything else goes to a platform reviewer.

// `submitted`: the report has left the draft state, so a pending route is
// waiting for a reviewer rather than for the submission.
// `delivery`: the route's delivery state read from the alert log
// (get_adr_route_delivery, carehub_20270422). "Delivered" is said only when an
// alert to the company was actually written; without the state (an older
// database) a routed case is described by what the route proves: it is in the
// company's tracker.
export function describeRoute(route, businessName, { submitted = false, delivery = null } = {}) {
  if (!route) return 'Not set'
  if (route.selection_kind === 'verified') {
    const name = businessName || 'Registered company'
    if (route.status === 'routed' || route.status === 'verified') {
      if (delivery?.delivery === 'delivered') return `${name} (delivered to the company)`
      if (delivery?.delivery === 'alert_failed') return `${name} (in its tracker, but the alert failed: not delivered yet)`
      if (delivery?.delivery === 'unconfirmed') return `${name} (in its tracker, delivery not confirmed)`
      return `${name} (in the company’s tracker)`
    }
    return `${name} (${submitted ? 'awaiting review' : 'will be sent when you submit'})`
  }
  if (route.selection_kind === 'unverified_candidate') {
    return `${route.candidate_name || 'Typed name'} (awaiting recipient verification, not sent to any company)`
  }
  return 'Unknown company'
}

// How a route's chip is coloured: a failed or unconfirmed delivery stands out.
export function routeTone(route, delivery) {
  if (route?.selection_kind === 'unverified_candidate') return 'amber'
  if (delivery?.delivery === 'alert_failed' || delivery?.delivery === 'unconfirmed') return 'amber'
  if (delivery?.delivery === 'delivered') return 'green'
  return 'gray'
}

export const MANUAL_COMPANY_LABEL = 'Company not listed? Enter company manually.'

const KIND_LABELS = {
  verified: 'Select the company',
  unknown: 'I don’t know',
  unverified_candidate: MANUAL_COMPANY_LABEL,
}

// How long typing pauses before the list is filtered.
export const SEARCH_DEBOUNCE_MS = 250
// The most companies listed at once; a full list says there may be more.
export const SEARCH_LIMIT = 20

// `suggestedQuery`: what the reporter typed as the manufacturer, used as the
// first search so the likely company is already on the list.
export default function CompanySelector({ value, onChange, searchCompanies, disabled, suggestedQuery = '' }) {
  const [query, setQuery] = useState(() => (value.kind === 'verified' && !value.businessId ? (suggestedQuery || '').trim() : ''))
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [searched, setSearched] = useState(false)
  const [searchError, setSearchError] = useState(null)
  // The contact's error shows once the field is left, not while an address is still being typed.
  const [contactLeft, setContactLeft] = useState(false)
  const latest = useRef(0)

  const setKind = (kind) => {
    if (kind === 'verified') onChange({ ...value, kind })
    else if (kind === 'unknown') onChange({ kind: 'unknown', businessId: '', businessName: '', candidateName: '', candidateEmail: '' })
    else onChange({ ...value, kind })
  }

  // Only the newest search may update the list (a slow earlier reply must not
  // replace a later one).
  async function runSearch(text = query) {
    const ticket = ++latest.current
    setSearching(true)
    setSearchError(null)
    try {
      const rows = await searchCompanies(text.trim(), SEARCH_LIMIT)
      if (ticket !== latest.current) return
      setResults(rows || [])
    } catch (e) {
      if (ticket !== latest.current) return
      console.warn('[adr] company search failed', e?.message || e)
      setSearchError('Company search is unavailable right now. You can enter the company manually instead.')
      setResults([])
    } finally {
      if (ticket === latest.current) { setSearching(false); setSearched(true) }
    }
  }

  // The registered companies are listed as soon as "Select the company" is
  // chosen, and the list follows what is typed. Before, nothing appeared until
  // a name was typed and Search pressed, so it looked as if there was nothing
  // to choose from.
  const kindIsVerified = value.kind === 'verified'
  useEffect(() => {
    if (!kindIsVerified || disabled) return
    const t = setTimeout(() => { runSearch(query) }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
    // runSearch reads only its argument and stable setters, so it is not a dependency.
  }, [kindIsVerified, query, disabled])

  return (
    <div style={{ marginTop: 10 }}>
      <span id="adr-company-label" style={{ display: 'block', fontSize: 13, fontWeight: 700, color: theme.textDark, marginBottom: 4 }}>
        {PUBLIC_COMPANY_LABEL}
      </span>
      <p id="adr-company-help" style={{ fontSize: 12, color: theme.textLight, margin: '0 0 4px' }}>
        When you submit, the report is sent to the registered manufacturer or importer you select here, in its
        pharmacovigilance tracker. Your name and contact details are not shown to the company. This notifies the
        company; it is not a submission to NAFDAC or any regulator.
      </p>
      <div role="group" aria-labelledby="adr-company-label" aria-describedby="adr-company-help">
        {ROUTE_SELECTION_KINDS.map((kind) => (
          <label key={kind} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13.5, marginTop: 6, cursor: disabled ? 'default' : 'pointer' }}>
            <input
              type="radio"
              name="adr-company-kind"
              checked={value.kind === kind}
              onChange={() => setKind(kind)}
              disabled={disabled}
              style={{ marginTop: 3 }}
            />
            <span>
              {KIND_LABELS[kind]}
              {kind === 'verified' && value.businessName ? `: ${value.businessName}` : ''}
            </span>
          </label>
        ))}

        {value.kind === 'verified' && (
          <div style={{ marginTop: 6 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <Input
                aria-label="Search registered companies"
                value={query}
                onChange={setQuery}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(query) } }}
                placeholder="Type the company name…"
                disabled={disabled}
              />
              <Button variant="secondary" size="sm" onClick={() => runSearch(query)} disabled={disabled || searching}>
                {searching ? 'Searching…' : 'Search'}
              </Button>
            </div>
            {searchError && <p role="alert" style={{ fontSize: 12.5, color: theme.danger || '#b91c1c', marginTop: 4 }}>{searchError}</p>}
            {searching && results.length === 0 && (
              <p role="status" style={{ fontSize: 12.5, color: theme.textLight, marginTop: 4 }}>Loading registered companies…</p>
            )}
            {!searching && searched && results.length === 0 && !searchError && (
              <p role="status" style={{ fontSize: 12.5, color: theme.textLight, marginTop: 4 }}>
                {query.trim() ? 'No registered company matches. Try another spelling, or enter the company manually.' : 'No manufacturer or importer is registered yet. Enter the company manually.'}
              </p>
            )}
            {results.length > 0 && (
              <ul aria-label="Matching companies" style={{ listStyle: 'none', padding: 0, margin: '6px 0 0', border: `1px solid ${theme.gray100}`, borderRadius: 8, overflow: 'hidden' }}>
                {results.map((c) => (
                  <li key={c.business_id}>
                    <button
                      type="button"
                      onClick={() => onChange({ kind: 'verified', businessId: c.business_id, businessName: c.business_name, candidateName: '', candidateEmail: '' })}
                      disabled={disabled}
                      aria-pressed={value.businessId === c.business_id}
                      style={{ display: 'block', width: '100%', textAlign: 'left', fontSize: 13.5, padding: '8px 10px', cursor: 'pointer', background: value.businessId === c.business_id ? theme.tealMist || '#e6f4ef' : '#fff', border: 'none', borderBottom: `1px solid ${theme.gray100}` }}
                    >
                      {c.business_name}
                      {c.matched_alias && <span style={{ fontSize: 12, color: theme.textLight }}> also known as “{c.matched_alias}”</span>}
                      {(c.business_type || c.city || c.state) && <span style={{ display: 'block', fontSize: 12, color: theme.textLight }}>{[companyTypeLabel(c.business_type), [c.city, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {results.length >= SEARCH_LIMIT && (
              <p role="status" style={{ fontSize: 12.5, color: theme.textLight, marginTop: 4 }}>Showing the first {results.length}. Type more of the name to narrow the list.</p>
            )}
          </div>
        )}

        {value.kind === 'unverified_candidate' && (
          <div style={{ marginTop: 6 }}>
            <Input
              label="Company name as printed on the pack"
              value={value.candidateName}
              onChange={(v) => onChange({ ...value, candidateName: v })}
              placeholder="Type the name exactly as printed"
              disabled={disabled}
            />
            <Input
              label="Company’s safety or contact e-mail (optional)"
              type="email"
              value={value.candidateEmail || ''}
              onChange={(v) => onChange({ ...value, candidateEmail: v })}
              onBlur={() => setContactLeft(true)}
              placeholder="e.g. safety@company.com"
              error={(contactLeft && contactEmailProblem(value.candidateEmail)) || undefined}
              helperText="Only CareHub reviewers see it, to confirm the company. Your report is not sent to this address."
              disabled={disabled}
            />
            <p role="note" style={{ fontSize: 12, color: theme.textLight, marginTop: 4 }}>
              Awaiting recipient verification: the name is kept exactly as you typed it, and no company receives this
              report or gets access to it until a CareHub reviewer confirms the registered company.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
