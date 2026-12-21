// CareFind's language structure (Phase 10). No library: a message catalogue per language and a lookup that falls back
// to English.
//
// Rules (docs/carefind/HEALTHCARE_ACCESS_IMPLEMENTATION_PROGRESS.md, Phase 10):
//   * English is complete. Hausa, Yoruba, Igbo and Nigerian Pidgin start empty and show English until a translation
//     exists.
//   * Two kinds of message (owner decision 2026-12-21):
//       - interface text, keys starting `ui.` (menus, buttons, labels, page titles that give no health advice): a
//         translation may be shown before review, written as a plain string. It is listed for later review in
//         docs/carefind/TRANSLATION_REVIEW.md.
//       - everything else (emergency, safety and clinical text): shown only with the name of the person who
//         reviewed it (`reviewedBy`). Never shown machine-translated; unreviewed drafts live in ./drafts, which the
//         app does not import. The i18n test refuses a non-interface entry without a reviewer.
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
export const isInterfaceKey = (key) => key.startsWith('ui.')

/** The translated text that may be shown for `key`, or null (see the two kinds of message above). */
function shownText(key, locale) {
  const entry = CATALOGUES[locale]?.[key]
  if (!entry || locale === 'en') return null
  if (typeof entry === 'string') return isInterfaceKey(key) && entry.trim() ? entry : null
  if (entry.text && entry.reviewedBy) return entry.text
  return null
}

export function message(key, locale = 'en', vars) {
  const shown = shownText(key, locale)
  if (shown) return { text: fill(shown, vars), lang: locale }
  const fallback = en[key]
  if (fallback == null) throw new Error(`Unknown message: ${key}`)
  return { text: fill(fallback, vars), lang: 'en' }
}

/** The text only. */
export const t = (key, locale, vars) => message(key, locale, vars).text

/**
 * How much of a language can be shown (translated: interface text plus reviewed text), and how much of that has a
 * named reviewer, for a language picker or a status page.
 */
export function coverage(locale) {
  const keys = Object.keys(en)
  if (locale === 'en') return { translated: keys.length, reviewed: keys.length, total: keys.length }
  const translated = keys.filter((k) => shownText(k, locale) != null).length
  const reviewed = keys.filter((k) => CATALOGUES[locale]?.[k]?.reviewedBy).length
  return { translated, reviewed, total: keys.length }
}
