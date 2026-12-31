import { ageText, assessIcsrQuality, assessSeriousness, countryName, durationText, seriousnessLabel } from '@care-ecosystem/shared-pharmacovigilance'
import { draftAsRows, reporterName } from '../rows.js'
import { STEPS, STEP_LABELS } from '../constants.js'
import { s } from '../ui.jsx'

const COMPANY_SUMMARY = {
  verified: (c) => `Company: ${c.businessName || 'selected company'}`,
  unknown: () => 'Company: unknown',
  unverified_candidate: (c) => `Company (as printed): ${c.candidateName || 'Not recorded'}`,
}

const stepOf = (field) => (/^(product)/.test(field) ? STEPS.PRODUCTS : /^(reaction|outcome|seriousness)/.test(field) ? STEPS.REACTIONS : /^reporter/.test(field) ? STEPS.REPORTER : STEPS.PATIENT)

// What reviewers would still like to know. None of it blocks submission.
export function helpfulAdditions(draft) {
  const q = assessIcsrQuality(draftAsRows(draft))
  return [...q.missingClinical, ...q.missingRegulatory, ...q.warnings].map((x) => ({ text: x.message, step: stepOf(x.field) }))
}

export default function ReviewStep({ draft, missing, onEdit, onSubmit, submitting, submitError, extended = false }) {
  const { reporter, patient, products, reactions, meds } = draft

  const additions = missing.length === 0 ? helpfulAdditions(draft) : []
  const rows = draftAsRows(draft)

  const section = (step, title, children) => (
    <div style={s.card}>
      <div style={{ ...s.row, justifyContent: 'space-between', marginBottom: 6 }}>
        <strong style={{ fontSize: 14 }}>{title}</strong>
        <button type="button" onClick={() => onEdit(step)} style={s.btnGhost} aria-label={`Edit ${STEP_LABELS[step]}`}>Edit</button>
      </div>
      {children}
    </div>
  )

  const line = (label, value) => (
    <p key={label} style={{ ...s.muted, margin: '2px 0' }}><span style={{ fontWeight: 700, color: 'var(--fg)' }}>{label}:</span> {value || 'Not recorded'}</p>
  )

  return (
    <section aria-labelledby="sr-review-h">
      <h2 id="sr-review-h" style={s.h2}>Review and submit</h2>
      <p style={s.muted}>
        Check your answers. Fields marked <span style={s.req}>*</span> are required for a valid report;
        the rest are optional. Anything missing is listed below with a direct edit link.
      </p>

      {missing.length > 0 && (
        <div style={s.error} role="alert" aria-label="Missing information">
          <strong>Still needed ({missing.length}):</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {missing.map((m, i) => (
              <li key={`${m.step}-${m.label}-${i}`}>
                {m.label}. <button type="button" onClick={() => onEdit(m.step)} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--teal)', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>Edit {STEP_LABELS[m.step]}</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {additions.length > 0 && (
        <div style={s.banner} role="note" aria-label="Would help reviewers">
          <strong>You can submit now. If you know them, these would help reviewers:</strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {additions.map((a, i) => <li key={i}>{a.text} <button type="button" onClick={() => onEdit(a.step)} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: 'var(--teal)', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>Edit {STEP_LABELS[a.step]}</button></li>)}
          </ul>
        </div>
      )}

      {section(STEPS.REPORTER, 'About you', <>
        {line('Name', reporter.anonymousConfirmed ? `Withheld (via ${reporter.facilityName || 'facility'})` : reporterName(reporter))}
        {line('Contact', [reporter.phone, reporter.email].filter(Boolean).join(' · '))}
        {line('Follow-up contact', reporter.consentFollowup === true ? 'Yes' : reporter.consentFollowup === false ? 'No' : 'Not recorded')}
      </>)}

      {section(STEPS.PATIENT, 'Person affected', <>
        {line('Identifier', patient.identifier)}
        {line('Gender', patient.gender)}
        {line('Age', (extended ? ageText(rows.report) : patient.age) || patient.dob || patient.ageGroup)}
        {extended && line('Country where the reaction started', countryName(patient.country))}
      </>)}

      {section(STEPS.PRODUCTS, `Suspect products (${products.length})`, <>
        {products.map((p, i) => (
          <p key={p.product_id || i} style={{ ...s.muted, margin: '2px 0' }}>
            <span style={{ fontWeight: 700, color: 'var(--fg)' }}>{p.brandName || 'Unnamed product'}</span>
            {' · '}{(COMPANY_SUMMARY[p.company?.kind || 'unknown'] || COMPANY_SUMMARY.unknown)(p.company || {})}
          </p>
        ))}
      </>)}

      {section(STEPS.REACTIONS, `Reactions (${reactions.length})`, <>
        {extended && line('What happened', draft.extra?.narrative)}
        {reactions.map((r, i) => (
          <p key={r.reaction_id || i} style={{ ...s.muted, margin: '2px 0' }}>
            <span style={{ fontWeight: 700, color: 'var(--fg)' }}>{r.description || 'Undescribed reaction'}</span>
            {` · ${r.severity || 'Not recorded'} / ${r.outcome || 'Not recorded'}`}
            {` · ${seriousnessLabel(assessSeriousness([rows.reactions[i]]).serious)}`}
            {durationText(rows.reactions[i]) && ` · lasted ${durationText(rows.reactions[i])}`}
          </p>
        ))}
      </>)}

      {section(STEPS.ADDITIONAL, 'Additional information', <>
        {line('Other medicines', meds.length > 0 ? meds.map((m) => m.brandName).filter(Boolean).join(', ') : 'None added')}
        {line('Attachments', `${draft.attachments.length} photo(s)`, )}
      </>)}

      {submitError && <p style={s.error} role="alert">{submitError}</p>}

      <button
        type="button"
        onClick={onSubmit}
        disabled={submitting || missing.length > 0}
        style={{ ...s.btnPrimary, opacity: submitting || missing.length > 0 ? 0.55 : 1 }}
      >
        {submitting ? 'Submitting…' : 'Submit safety report'}
      </button>
      {missing.length > 0 && <p style={s.help}>Complete the missing items above to enable submission. Incomplete reports stay as drafts and are never treated as valid.</p>}
    </section>
  )
}

