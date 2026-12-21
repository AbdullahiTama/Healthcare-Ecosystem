// Choose a language. Every supported language is offered. Interface text (menus, buttons) may be translated before
// review; health and emergency text appears in a language only once a named person has reviewed it, so the picker
// says when a language is partly translated. Its own words are in the chosen language where a translation exists.
import { useId } from 'react'
import { LOCALES, coverage, message } from './index.js'
import { isComplete, useLanguage, useT } from './LanguageContext.jsx'

export function localeStatus(code) {
  if (code === 'en') return 'complete'
  const c = coverage(code)
  if (c.translated === 0) return 'none'
  return c.translated === c.total ? 'complete' : 'partly'
}

const SUFFIX_KEY = { none: 'ui.language.notTranslated', partly: 'ui.language.partly' }

// `compact`: for narrow places such as the sidebar: the label sits above a full-width menu and the note is shorter.
export default function LanguagePicker({ style, compact = false }) {
  const id = useId()
  const t = useT()
  const { locale, setLocale } = useLanguage()
  const status = localeStatus(locale)
  const current = LOCALES.find((l) => l.code === locale)
  const noteKey = `ui.language.${status === 'none' ? 'none' : 'part'}${compact ? 'Short' : 'Long'}`
  // Name the language in the words of the note: its own name in a translated note, the English name in English.
  const noteLang = message(noteKey, locale).lang
  const name = noteLang === 'en' ? current.name : current.nativeName
  const suffix = (code) => {
    const key = SUFFIX_KEY[localeStatus(code)]
    return key ? ` (${message(key, locale).text})` : ''
  }
  return (
    <div style={{ fontSize: 13, ...style }}>
      <label htmlFor={id} style={compact ? { display: 'block', fontWeight: 700, marginBottom: 4 } : { fontWeight: 700, marginRight: 8 }}>{t('ui.language.label')}</label>
      <select id={id} value={locale} onChange={(e) => setLocale(e.target.value)} aria-describedby={status === 'complete' ? undefined : `${id}-note`}
        style={{ ...(compact ? { width: '100%' } : null), minHeight: 44, padding: '6px 10px', borderRadius: 8, border: '1px solid #CBD5D1', fontSize: 13, fontFamily: 'inherit', background: '#fff' }}>
        {LOCALES.map((l) => (
          <option key={l.code} value={l.code} lang={l.code}>{l.nativeName}{suffix(l.code)}</option>
        ))}
      </select>
      {!isComplete(locale) && (
        <p id={`${id}-note`} role="status" style={{ margin: '6px 0 0', color: '#4B5B55', lineHeight: 1.45 }}>
          {t(noteKey, { name })}
        </p>
      )}
    </div>
  )
}
