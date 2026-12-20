// CareFind's language structure (Phase 10). No library: a message catalogue per language and a lookup that falls back
// to English.
//
// Rules (docs/carefind/HEALTHCARE_ACCESS_IMPLEMENTATION_PROGRESS.md, Phase 10):
//   * English is complete. Hausa, Yoruba, Igbo and Nigerian Pidgin start empty and show English until a translation
//     exists.
//   * A translation is added only with the name of the person who reviewed it (`reviewedBy`). Clinical and
//     emergency text is never machine-translated. The i18n test refuses a catalogue entry without a reviewer.
//   * Provider-written content (names, service descriptions) is shown as written and never translated here.
import en from './messages/en.js'
import ha from './messages/ha.js'
import yo from './messages/yo.js'
import ig from './messages/ig.js'
import pcm from './messages/pcm.js'

export const LOCALES = [
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'ha', name: 'Hausa', nativeName: 'Hausa' },
  { code: 'yo', name: 'Yoruba', nativeName: 'Yorùbá' },
  { code: 'ig', name: 'Igbo', nativeName: 'Igbo' },
  { code: 'pcm', name: 'Nigerian Pidgin', nativeName: 'Naijá' },
]

export const CATALOGUES = { en, ha, yo, ig, pcm }

const fill = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : text)

/**
 * The message for `key` in `locale`, or English when that language has no reviewed translation.
 * -> { text, lang } so the caller can set `lang` on the element when it falls back (WCAG 3.1.2).
 */
export function message(key, locale = 'en', vars) {
  const entry = CATALOGUES[locale]?.[key]
  if (entry?.text && entry.reviewedBy) return { text: fill(entry.text, vars), lang: locale }
  const fallback = en[key]
  if (fallback == null) throw new Error(`Unknown message: ${key}`)
  return { text: fill(fallback, vars), lang: 'en' }
}

/** The text only. */
export const t = (key, locale, vars) => message(key, locale, vars).text

/** How much of a language is translated and reviewed, for a language picker or a status page. */
export function coverage(locale) {
  const keys = Object.keys(en)
  const done = keys.filter((k) => CATALOGUES[locale]?.[k]?.reviewedBy).length
  return { translated: done, total: keys.length }
}
