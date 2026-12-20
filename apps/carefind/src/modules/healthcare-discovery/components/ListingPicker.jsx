// Choose a CareFind listing by name, or keep the typed name when the provider is not on CareFind. Used for who referred
// the patient and where they are going. Choosing a listing is the patient's statement about where they went; it is
// not a claim that the listing offers the service.
import { useEffect, useId, useState } from 'react'
import { theme } from '../../../styles/theme'
import { Input } from '../../../components/ui'

export default function ListingPicker({ label, helperText, value, onChange, search }) {
  // value: { businessId, name }; onChange gets the same shape.
  const listId = useId()
  const [results, setResults] = useState([])
  const [state, setState] = useState('idle') // idle | loading | error
  const text = value?.name || ''

  useEffect(() => {
    if (value?.businessId || text.trim().length < 2) { setResults([]); setState('idle'); return undefined }
    let cancelled = false
    setState('loading')
    const t = setTimeout(() => {
      search(text)
        .then((rows) => { if (!cancelled) { setResults(rows); setState('idle') } })
        .catch(() => { if (!cancelled) { setResults([]); setState('error') } })
    }, 300)
    return () => { cancelled = true; clearTimeout(t) }
  }, [text, value?.businessId, search])

  return (
    <div>
      <Input label={label} helperText={helperText} value={text} maxLength={200}
        onChange={(name) => onChange({ businessId: null, name })} aria-controls={results.length ? listId : undefined} />
      {value?.businessId && (
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: theme.tealDeep }}>
          Linked to the CareFind listing.{' '}
          <button type="button" onClick={() => onChange({ businessId: null, name: text })} style={linkBtn}>Unlink</button>
        </p>
      )}
      {state === 'loading' && <p role="status" style={hint}>Looking for CareFind listings…</p>}
      {state === 'error' && <p role="status" style={hint}>Listings could not be searched. You can keep the name as typed.</p>}
      {results.length > 0 && (
        <ul id={listId} aria-label={`CareFind listings matching ${text}`} style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, border: `1px solid ${theme.border}`, borderRadius: 10 }}>
          {results.map((b) => (
            <li key={b.id}>
              <button type="button" onClick={() => { onChange({ businessId: b.id, name: b.name }); setResults([]) }}
                style={{ width: '100%', textAlign: 'left', minHeight: 44, padding: '8px 12px', background: 'none', border: 'none', borderBottom: `1px solid ${theme.border}`, cursor: 'pointer', fontFamily: 'inherit' }}>
                <span style={{ display: 'block', fontSize: 13.5, fontWeight: 700, color: theme.navy }}>{b.name}</span>
                <span style={{ display: 'block', fontSize: 12, color: theme.textMid }}>{[b.business_type, b.city, b.state].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const hint = { margin: '4px 0 0', fontSize: 12, color: '#4B5B55' }
const linkBtn = { background: 'none', border: 'none', padding: 0, color: theme.tealDeep, textDecoration: 'underline', cursor: 'pointer', fontSize: 12.5, fontFamily: 'inherit' }
