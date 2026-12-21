// The language structure's rules: English is the fallback; no translation is used, or may be committed, without a
// named reviewer; every language has the same keys available.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CATALOGUES, LOCALES, coverage, message, t } from './index.js'
import en from './messages/en.js'
import { readdirSync } from 'node:fs'
import haDraft from './drafts/ha.js'
import yoDraft from './drafts/yo.js'
import igDraft from './drafts/ig.js'
import pcmDraft from './drafts/pcm.js'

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

  describe('unreviewed drafts (src/i18n/drafts)', () => {
    const DRAFTS = { ha: haDraft, yo: yoDraft, ig: igDraft, pcm: pcmDraft }
    it('cover every English message as plain text (a draft has no reviewer field), keeping 112', () => {
      for (const [code, draft] of Object.entries(DRAFTS)) {
        expect(Object.keys(draft).sort(), code).toEqual(Object.keys(en).sort())
        for (const [key, text] of Object.entries(draft)) {
          expect(typeof text, `${code}:${key}`).toBe('string')
          expect(text.trim(), `${code}:${key}`).not.toBe('')
          if (/112/.test(en[key])) expect(text, `${code}:${key} keeps 112`).toMatch(/112/)
        }
      }
    })
    it('are never shown: no app file imports the drafts folder', () => {
      const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        const p = resolve(dir, d.name)
        if (d.isDirectory()) return d.name === 'drafts' || d.name === 'test' ? [] : walk(p)
        return /\.(jsx?|mjs)$/.test(d.name) && !/\.test\./.test(d.name) ? [p] : []
      })
      for (const file of walk(resolve(process.cwd(), 'src'))) {
        expect(readFileSync(file, 'utf8'), file).not.toMatch(/i18n\/drafts|from '\.\/drafts|from '\.\.\/drafts/)
      }
    })
  })
})
