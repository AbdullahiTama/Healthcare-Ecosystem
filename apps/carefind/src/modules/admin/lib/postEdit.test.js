import { describe, it, expect } from 'vitest'
import { currentImages, isOrderedSubset, sameVersion, validatePostEdit } from './postEdit.js'

const post = (over = {}) => ({ id: 'p', content: 'Hello', post_type: 'text', image_url: 'a', image_urls: ['a', 'b', 'c'], ...over })
const article = (text) => JSON.stringify([{ id: 'b1', type: 'text', content: text }])

describe('currentImages', () => {
  it('prefers image_urls and falls back to the legacy image_url', () => {
    expect(currentImages(post())).toEqual(['a', 'b', 'c'])
    expect(currentImages(post({ image_urls: [] }))).toEqual(['a'])
    expect(currentImages(post({ image_urls: null, image_url: null }))).toEqual([])
  })
})

describe('isOrderedSubset', () => {
  it.each([
    [['a', 'c'], true], [[], true], [['a', 'b', 'c'], true],
    [['c', 'a'], false], [['a', 'a'], false], [['d'], false],
  ])('%j of [a,b,c] -> %s', (next, ok) => expect(isOrderedSubset(next, ['a', 'b', 'c'])).toBe(ok))
})

describe('sameVersion', () => {
  it('compares instants, not strings, and treats two missing versions as equal', () => {
    expect(sameVersion('2026-12-01T10:00:00.123Z', '2026-12-01T10:00:00.123+00:00')).toBe(true)
    expect(sameVersion(null, undefined)).toBe(true)
    expect(sameVersion(null, '2026-12-01T10:00:00Z')).toBe(false)
    expect(sameVersion('garbage', 'garbage')).toBe(false)
  })
})

describe('validatePostEdit', () => {
  it('builds a patch and the before/after of what changed', () => {
    const r = validatePostEdit(post(), { content: ' New ', image_urls: ['b'] })
    expect(r).toEqual({
      ok: true,
      patch: { content: 'New', image_urls: ['b'], image_url: 'b' },
      before: { content: 'Hello', image_urls: ['a', 'b', 'c'] },
      after: { content: 'New', image_urls: ['b'] },
    })
  })

  it('refuses every field outside the whitelist', () => {
    for (const field of ['user_id', 'post_type', 'subscriber_only', 'is_premium', 'video_url', 'audio_url', 'theme', 'rating', 'is_quarantined', 'repost_of', 'posted_as_id', '__proto__']) {
      const changes = JSON.parse(`{"${field}": 1}`)
      const r = validatePostEdit(post(), changes)
      expect(r.ok, field).toBe(false)
      expect(r.status).toBe(400)
    }
  })

  it('refuses non-string text, empty text and oversized text', () => {
    expect(validatePostEdit(post(), { content: 42 }).ok).toBe(false)
    expect(validatePostEdit(post(), { content: '\n  ' }).ok).toBe(false)
    expect(validatePostEdit(post(), { content: 'x'.repeat(100_001) }).ok).toBe(false)
  })

  it('refuses a save that changes nothing', () => {
    expect(validatePostEdit(post(), { content: 'Hello' })).toMatchObject({ ok: false, status: 400 })
    expect(validatePostEdit(post(), { image_urls: ['a', 'b', 'c'] })).toMatchObject({ ok: false })
  })

  it('runs article and subscriber posts through the publish gate', () => {
    expect(validatePostEdit(post({ post_type: 'article', content: article('Old') }), { content: article('New text') }).ok).toBe(true)
    // An empty article body is refused with the same message members get.
    const empty = validatePostEdit(post({ post_type: 'premium', content: article('Old') }), { content: '[]' })
    expect(empty).toMatchObject({ ok: false, status: 400 })
    expect(empty.error).toMatch(/empty/i)
  })

  it('refuses images that are added, repeated, reordered or not text', () => {
    expect(validatePostEdit(post(), { image_urls: ['a', 'z'] }).ok).toBe(false)
    expect(validatePostEdit(post(), { image_urls: ['b', 'a'] }).ok).toBe(false)
    expect(validatePostEdit(post(), { image_urls: 'a' }).ok).toBe(false)
    expect(validatePostEdit(post(), { image_urls: [1] }).ok).toBe(false)
  })

  it('refuses a missing post or a non-object payload', () => {
    expect(validatePostEdit(null, { content: 'x' }).status).toBe(404)
    expect(validatePostEdit(post(), null).ok).toBe(false)
    expect(validatePostEdit(post(), ['content']).ok).toBe(false)
  })
})
