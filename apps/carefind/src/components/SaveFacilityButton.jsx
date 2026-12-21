// Save a facility to "Saved facilities" (/care/saved). Private to the patient. Signed-out visitors are sent to sign in
// and back. Hidden entirely before saved_facilities exists, so it never offers something that cannot work.
import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Bookmark, BookmarkCheck } from 'lucide-react'
import { theme } from '../styles/theme'
import { useT, useText } from '../i18n/LanguageContext.jsx'
import { savedFacilitiesRepository } from '../modules/healthcare-discovery/repositories/savedFacilitiesRepository.js'

export default function SaveFacilityButton({ user, businessId, repository = savedFacilitiesRepository }) {
  const t = useT()
  const text = useText()
  const location = useLocation()
  const [state, setState] = useState({ saved: false, busy: false, error: '', unavailable: false })

  useEffect(() => {
    if (!user?.id || !businessId) return undefined
    let live = true
    repository.isSaved(user.id, businessId)
      .then((saved) => { if (live) setState((s) => ({ ...s, saved })) })
      .catch(() => {}) // showing "Save" is the safe default; a failed save says why
    return () => { live = false }
  }, [user?.id, businessId, repository])

  if (state.unavailable || !businessId) return null
  if (!user) {
    return <Link to="/login" state={{ from: location.pathname + location.search }} style={btn}><Bookmark size={16} aria-hidden="true" /> {t('ui.save.signIn')}</Link>
  }

  const toggle = async () => {
    setState((s) => ({ ...s, busy: true, error: '' }))
    try {
      const r = state.saved ? await repository.unsave(user.id, businessId) : await repository.save(user.id, businessId)
      setState((s) => (r.unavailable ? { ...s, unavailable: true } : { ...s, saved: !s.saved, busy: false }))
    } catch (e) {
      console.error('[SaveFacilityButton]', e?.message || e)
      setState((s) => ({ ...s, busy: false, error: text('ui.save.error') }))
    }
  }

  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 4 }}>
      <button type="button" onClick={toggle} disabled={state.busy} aria-pressed={state.saved} style={btn}>
        {state.saved ? <BookmarkCheck size={16} aria-hidden="true" /> : <Bookmark size={16} aria-hidden="true" />}
        {state.saved ? t('ui.save.saved') : t('ui.save.save')}
      </button>
      {state.saved && <Link to="/care/saved" style={{ fontSize: 12, color: theme.tealDeep }}>{t('ui.save.yourSaved')}</Link>}
      {state.error && <span role="alert" style={{ fontSize: 12, color: '#B91C1C' }}>{state.error}</span>}
    </span>
  )
}

const btn = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 14px', borderRadius: 10, border: `1px solid ${theme.border}`, background: '#fff', color: theme.navy, fontWeight: 700, fontSize: 13, textDecoration: 'none', cursor: 'pointer', fontFamily: 'inherit' }
