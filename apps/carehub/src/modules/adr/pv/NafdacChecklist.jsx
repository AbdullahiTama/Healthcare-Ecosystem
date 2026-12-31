import { CheckCircle, Circle } from 'lucide-react'
import { NAFDAC_CHECKLIST } from '@care-ecosystem/shared-pharmacovigilance'
import { checklistProgress } from './nafdacSubmissions'
import { muted, strong } from './ui'

// What has to be checked on NAFDAC's live form, or agreed with NAFDAC, before a program may submit a report.
export default function NafdacChecklist() {
  const { verified, total } = checklistProgress()
  return (
    <details style={{ border: '1px solid var(--border)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
      <summary style={{ ...strong, cursor: 'pointer' }}>To verify with NAFDAC: {verified} of {total} done</summary>
      <p style={{ ...muted, margin: '8px 0' }}>Reports are not submitted automatically until every item is verified and automated submission is switched on. Until then an authorised person enters them on NAFDAC’s form.</p>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        {NAFDAC_CHECKLIST.map((c) => (
          <li key={c.id} style={{ display: 'flex', gap: 8 }}>
            {c.status === 'verified' ? <CheckCircle size={15} color="var(--green)" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} /> : <Circle size={15} color="var(--muted)" aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />}
            <div>
              <p style={strong}>{c.label}</p>
              <p style={muted}>{c.status === 'verified' ? 'Verified.' : 'Not verified.'} {c.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </details>
  )
}
