// Choose a language. Every supported language is offered (so the choice holds once reviewed translations arrive),
// but a language without them is marked "not translated yet", and choosing it says plainly that the page stays in
// English. No text is machine-translated.
import { useId } from 'react'
import { LOCALES, coverage } from './index.js'
import { isComplete, useLanguage } from './LanguageContext.jsx'

export function localeStatus(code) {
  if (code === 'en') return 'complete'
  const c = coverage(code)
  if (c.translated === 0) return 'none'
  return c.translated === c.total ? 'complete' : 'partial'
}

const SUFFIX = { none: ' (not translated yet)', partial: ' (partly translated)', complete: '' }

// `compact`: for narrow places such as the sidebar: the label sits above a full-width menu and the note is shorter.
export default function LanguagePicker({ style, compact = false }) {
  const id = useId()
  const { locale, setLocale } = useLanguage()
  const status = localeStatus(locale)
  const current = LOCALES.find((l) => l.code === locale)
  return (
    <div style={{ fontSize: 13, ...style }}>
      <label htmlFor={id} style={compact ? { display: 'block', fontWeight: 700, marginBottom: 4 } : { fontWeight: 700, marginRight: 8 }}>Language</label>
      <select id={id} value={locale} onChange={(e) => setLocale(e.target.value)} aria-describedby={status === 'complete' ? undefined : `${id}-note`}
        style={{ ...(compact ? { width: '100%' } : null), minHeight: 44, padding: '6px 10px', borderRadius: 8, border: '1px solid #CBD5D1', fontSize: 13, fontFamily: 'inherit', background: '#fff' }}>
        {LOCALES.map((l) => (
          <option key={l.code} value={l.code} lang={l.code}>{l.nativeName}{SUFFIX[localeStatus(l.code)]}</option>
        ))}
      </select>
      {!isComplete(locale) && (
        <p id={`${id}-note`} role="status" style={{ margin: '6px 0 0', color: '#4B5B55', lineHeight: 1.45 }}>
          {compact
            ? (status === 'none' ? `${current.name} is not translated yet, so CareFind is in English.` : `CareFind is only partly in ${current.name} so far.`)
            : status === 'none'
            ? `${current.name} translations are not ready yet, so this page is in English. Health and emergency text is translated only by people and checked by a named reviewer before it appears.`
            : `Only part of this page is in ${current.name} so far. The rest is in English until a reviewed translation is ready.`}
        </p>
      )}
    </div>
  )
}
