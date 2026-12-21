// The reader's chosen language (Phase 10). The choice is kept in this browser (localStorage) and nowhere else.
//
// Honesty rules (see ./index.js):
//   * A language without a reviewed translation still shows English. The picker says which languages are not
//     translated yet, so nobody thinks they are reading a translation that does not exist.
//   * Text keeps the `lang` of the language it is actually in (WCAG 3.1.2): useT() wraps a fallback in lang="en".
//   * <html lang> changes only for a language whose catalogue is complete; otherwise the page is English with
//     translated parts marked.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { LOCALES, coverage, message } from './index.js'

const KEY = 'carefind_language'
const CODES = new Set(LOCALES.map((l) => l.code))

function stored() {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null
    return CODES.has(v) ? v : 'en'
  } catch { return 'en' }
}

/** A language is "ready" when every message has a reviewed translation. English always is. */
export function isComplete(code) {
  if (code === 'en') return true
  const c = coverage(code)
  return c.total > 0 && c.translated === c.total
}

const LanguageContext = createContext({ locale: 'en', setLocale: () => {} })

export function LanguageProvider({ children, initial }) {
  const [locale, setLocaleState] = useState(() => (CODES.has(initial) ? initial : stored()))
  const setLocale = useCallback((code) => {
    if (!CODES.has(code)) return
    setLocaleState(code)
    try { localStorage.setItem(KEY, code) } catch { /* private mode: this visit only */ }
  }, [])
  useEffect(() => {
    if (typeof document !== 'undefined') document.documentElement.lang = isComplete(locale) ? locale : 'en'
  }, [locale])
  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale])
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>
}

export const useLanguage = () => useContext(LanguageContext)

/**
 * t(key, vars) -> the message as a <span lang="…"> in the language it is actually in. Without a provider: English.
 */
/** text(key, vars) -> the message as a plain string, for attributes (placeholder, aria-label, title). */
export function useText() {
  const { locale } = useLanguage()
  return useCallback((key, vars) => message(key, locale, vars).text, [locale])
}

export function useT() {
  const { locale } = useLanguage()
  return useCallback((key, vars) => {
    const m = message(key, locale, vars)
    return <span lang={m.lang}>{m.text}</span>
  }, [locale])
}
