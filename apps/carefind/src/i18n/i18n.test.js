// The language structure's rules: English is the fallback; no translation is used, or may be committed, without a
// named reviewer; every language has the same keys available.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CATALOGUES, LOCALES, coverage, message, t } from './index.js'
import en from './messages/en.js'

describe('i18n', () => {
  it('offers English, Hausa, Yoruba, Igbo and Nigerian Pidgin', () => {
    expect(LOCALES.map((l) => l.code)).toEqual(['en', 'ha', 'yo', 'ig', 'pcm'])
    for (const l of LOCALES) expect(CATALOGUES[l.code]).toBeTypeOf('object')
  })
  it('falls back to English, and says so through lang', () => {
    expect(message('emergency.call', 'ha')).toEqual({ text: 'Call 112', lang: 'en' })
    expect(t('emergency.call', 'unknown')).toBe('Call 112')
  })
  it('ignores a translation without a reviewer', () => {
    CATALOGUES.yo['emergency.call'] = { text: 'unreviewed' }
    try { expect(message('emergency.call', 'yo').lang).toBe('en') } finally { delete CATALOGUES.yo['emergency.call'] }
  })
  it('uses a reviewed translation', () => {
    CATALOGUES.pcm['emergency.call'] = { text: 'Call 112 now-now', reviewedBy: 'Test Reviewer' }
    try { expect(message('emergency.call', 'pcm')).toEqual({ text: 'Call 112 now-now', lang: 'pcm' }) } finally { delete CATALOGUES.pcm['emergency.call'] }
  })
  it('every committed translation names its reviewer and translates a real key', () => {
    for (const code of ['ha', 'yo', 'ig', 'pcm']) {
      for (const [key, entry] of Object.entries(CATALOGUES[code])) {
        expect(en, `${code}:${key}`).toHaveProperty([key])
        expect(entry.reviewedBy, `${code}:${key} needs reviewedBy`).toMatch(/\S/)
      }
    }
  })
  it('throws on an unknown key, so a typo is caught in tests', () => {
    expect(() => t('emergency.nope')).toThrow(/Unknown message/)
  })
  it('reports coverage', () => {
    expect(coverage('ha')).toEqual({ translated: 0, total: Object.keys(en).length })
  })
  it('the emergency page reads all its text from the catalogue', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/modules/healthcare-discovery/EmergencyHelp.jsx'), 'utf8')
    for (const key of Object.keys(en).filter((k) => k.startsWith('emergency.'))) expect(src).toContain(`t('${key}')`)
  })
})
