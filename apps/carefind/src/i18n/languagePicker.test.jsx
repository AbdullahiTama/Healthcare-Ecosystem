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
  it('offers all five languages and marks those without reviewed translations', () => {
    show()
    const names = screen.getAllByRole('option').map((o) => o.textContent)
    expect(names).toEqual(['English', 'Hausa (not translated yet)', 'Yorùbá (not translated yet)', 'Igbo (not translated yet)', 'Naijá (not translated yet)'])
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('lang'))).toEqual(['en', 'ha', 'yo', 'ig', 'pcm'])
  })

  it('remembers the choice, says the page stays in English, and keeps lang="en" on English text', () => {
    show()
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'ha' } })
    expect(localStorage.getItem('carefind_language')).toBe('ha')
    expect(screen.getByRole('status')).toHaveTextContent('Hausa translations are not ready yet, so this page is in English.')
    expect(screen.getByTestId('sample').firstChild).toHaveAttribute('lang', 'en')
    expect(document.documentElement.lang).toBe('en')
  })

  it('starts from the remembered choice and ignores an unknown one', () => {
    localStorage.setItem('carefind_language', 'yo')
    show()
    expect(screen.getByLabelText('Language')).toHaveValue('yo')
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
      expect(localeStatus('pcm')).toBe(Object.keys(en).length === 1 ? 'complete' : 'partial')
      expect(screen.getByRole('status')).toHaveTextContent('Only part of this page is in Nigerian Pidgin')
      expect(document.documentElement.lang).toBe('en')
    } finally { delete CATALOGUES.pcm['emergency.call'] }
  })

  it('sets <html lang> only for a complete language', () => {
    expect(isComplete('en')).toBe(true)
    expect(isComplete('ig')).toBe(false)
    for (const k of Object.keys(en)) CATALOGUES.ig[k] = { text: `ig ${k}`, reviewedBy: 'Test Reviewer' }
    try {
      show('ig')
      expect(document.documentElement.lang).toBe('ig')
      expect(screen.queryByRole('status')).toBeNull()
    } finally { for (const k of Object.keys(en)) delete CATALOGUES.ig[k] }
  })
})
