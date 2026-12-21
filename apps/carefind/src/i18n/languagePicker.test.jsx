// The language picker (Phase 10): every language is offered, untranslated ones say so, the choice is remembered in
// this browser, and text keeps the lang it is actually in.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { LanguageProvider, useT, isComplete } from './LanguageContext.jsx'
import LanguagePicker, { localeStatus } from './LanguagePicker.jsx'
import { CATALOGUES } from './index.js'
import en from './messages/en.js'

function Sample() {
  const t = useT()
  return <p data-testid="sample">{t('emergency.call')}</p>
}
const show = (initial) => render(<LanguageProvider initial={initial}><LanguagePicker /><Sample /></LanguageProvider>)

beforeEach(() => { localStorage.clear(); document.documentElement.lang = 'en' })
afterEach(cleanup)

describe('LanguagePicker', () => {
  it('offers all five languages and marks those only partly translated', () => {
    show()
    const names = screen.getAllByRole('option').map((o) => o.textContent)
    expect(names).toEqual(['English', 'Hausa (partly translated)', 'Yorùbá (partly translated)', 'Igbo (partly translated)', 'Naijá (partly translated)'])
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('lang'))).toEqual(['en', 'ha', 'yo', 'ig', 'pcm'])
  })

  it('remembers the choice, switches its own words, keeps emergency text in English with lang="en"', () => {
    show()
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'ha' } })
    expect(localStorage.getItem('carefind_language')).toBe('ha')
    expect(screen.getByLabelText('Harshe')).toHaveValue('ha')
    expect(screen.getByRole('status')).toHaveTextContent('Wani sashi ne kawai na CareFind ke cikin Hausa a yanzu.')
    expect(screen.getByRole('status').firstChild).toHaveAttribute('lang', 'ha')
    expect(screen.getByTestId('sample').firstChild).toHaveAttribute('lang', 'en')
    expect(screen.getByTestId('sample')).toHaveTextContent('Call 112')
    expect(document.documentElement.lang).toBe('en')
  })

  it('says a language has nothing translated, in English, when it has no translations at all', () => {
    const saved = { ...CATALOGUES.yo }
    for (const k of Object.keys(saved)) delete CATALOGUES.yo[k]
    try {
      show('yo')
      expect(localeStatus('yo')).toBe('none')
      expect(screen.getByRole('status')).toHaveTextContent('Yoruba translations are not ready yet, so this page is in English.')
    } finally { Object.assign(CATALOGUES.yo, saved) }
  })

  it('starts from the remembered choice and ignores an unknown one', () => {
    localStorage.setItem('carefind_language', 'yo')
    show()
    expect(screen.getByLabelText('Èdè')).toHaveValue('yo') // the label itself is in Yoruba
    cleanup()
    localStorage.setItem('carefind_language', 'fr')
    show()
    expect(screen.getByLabelText('Language')).toHaveValue('en')
  })

  it('uses a reviewed translation with its own lang, and marks a language partly translated', () => {
    CATALOGUES.pcm['emergency.call'] = { text: 'Call 112 now-now', reviewedBy: 'Test Reviewer' }
    try {
      show('pcm')
      expect(screen.getByTestId('sample').firstChild).toHaveAttribute('lang', 'pcm')
      expect(screen.getByTestId('sample')).toHaveTextContent('Call 112 now-now')
      expect(localeStatus('pcm')).toBe('partly')
      expect(screen.getByRole('status')).toHaveTextContent('Na only small part of CareFind dey for Naijá now.')
      expect(document.documentElement.lang).toBe('en')
    } finally { delete CATALOGUES.pcm['emergency.call'] }
  })

  it('sets <html lang> only for a complete language', () => {
    expect(isComplete('en')).toBe(true)
    expect(isComplete('ig')).toBe(false)
    const saved = { ...CATALOGUES.ig }
    for (const k of Object.keys(en)) CATALOGUES.ig[k] = { text: `ig ${k}`, reviewedBy: 'Test Reviewer' }
    try {
      show('ig')
      expect(document.documentElement.lang).toBe('ig')
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      for (const k of Object.keys(en)) delete CATALOGUES.ig[k]
      Object.assign(CATALOGUES.ig, saved)
    }
  })
})
