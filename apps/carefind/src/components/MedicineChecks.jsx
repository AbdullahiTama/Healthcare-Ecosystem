// Before you buy a medicine: CareFind does not check NAFDAC registration, so this says so and points to NAFDAC's own
// public register of products (the Greenbook), and offers a medicine request when no seller has it.
// The register is linked, never queried: CareFind has no NAFDAC data, and no product here is marked "registered".
import { useState } from 'react'
import { ExternalLink, ShieldQuestion } from 'lucide-react'
import { theme } from '../styles/theme'
import ProductRequestForm from '../modules/product-requests/ProductRequestForm.jsx'

export const NAFDAC_GREENBOOK_URL = 'https://greenbook.nafdac.gov.ng/'

export default function MedicineChecks({ medicineName = '', user = null, noSellers = false }) {
  const [requestOpen, setRequestOpen] = useState(false)
  return (
    <section aria-label="Before you buy" style={{ border: `1px solid ${theme.border}`, borderRadius: 14, padding: 14, margin: '0 0 18px', background: '#fff' }}>
      <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14.5, margin: '0 0 6px', color: theme.navy }}>
        <ShieldQuestion size={18} color={theme.tealDeep} aria-hidden="true" /> Before you buy
      </h2>
      <p style={text}>
        Check the NAFDAC registration number printed on the pack. CareFind does not check registration: sellers list
        their own products. You can look a product up on NAFDAC&rsquo;s public register.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        <a href={NAFDAC_GREENBOOK_URL} target="_blank" rel="noopener noreferrer" style={action}>
          NAFDAC Greenbook <ExternalLink size={14} aria-hidden="true" /><span style={srOnly}> (opens in a new tab)</span>
        </a>
        <button type="button" onClick={() => setRequestOpen(true)} style={action}>
          {noSellers ? 'Ask CareFind to find it' : 'Can’t find it near you? Request it'}
        </button>
      </div>
      {requestOpen && <ProductRequestForm show onClose={() => setRequestOpen(false)} searchQuery={medicineName} user={user} />}
    </section>
  )
}

const text = { margin: 0, fontSize: 13, lineHeight: 1.5, color: '#334155' }
const action = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 14px', borderRadius: 10, border: `1px solid ${theme.border}`, background: '#fff', color: theme.navy, fontWeight: 700, fontSize: 13, textDecoration: 'none', cursor: 'pointer', fontFamily: 'inherit' }
const srOnly = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }
