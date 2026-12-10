import { describe, it, expect } from 'vitest'
import {
  validateStory, validatePromotion, linkProblem, promotionStatus, storyStatus,
  mergeEdit, changedSince, diffRow, STORY_EDITABLE,
} from './contentRules.js'

const NOW = Date.parse('2026-12-08T12:00:00Z')
const at = (h) => new Date(NOW + h * 3600000).toISOString()

describe('validateStory', () => {
  it('needs a title, text or an image, and defaults to 24 hours', () => {
    expect(validateStory({}, { now: NOW }).ok).toBe(false)
    const r = validateStory({ title: '  Hello  ' }, { now: NOW })
    expect(r.row).toMatchObject({ title: 'Hello', body: null, image_url: null, bg_color: '#0f766e', expires_at: at(24) })
  })
  it('limits the end to now .. 7 days unless the dates are untouched', () => {
    expect(validateStory({ title: 'x', expiresAt: at(24 * 7) }, { now: NOW }).ok).toBe(true)
    expect(validateStory({ title: 'x', expiresAt: at(24 * 7 + 1) }, { now: NOW }).ok).toBe(false)
    expect(validateStory({ title: 'x', expiresAt: at(-1) }, { now: NOW }).ok).toBe(false)
    expect(validateStory({ title: 'x', expiresAt: at(-1) }, { now: NOW, checkDates: false }).row.expires_at).toBe(at(-1))
  })
  it('refuses foreign images, bad colours, non-text and long text', () => {
    expect(validateStory({ imageUrl: 'https://x/a.jpg' }, { isOwnImage: () => false }).field).toBe('imageUrl')
    expect(validateStory({ title: 'x', bgColor: 'red' }).field).toBe('bgColor')
    expect(validateStory({ title: 5 }).ok).toBe(false)
    expect(validateStory({ body: 'x'.repeat(601) }).field).toBe('body')
  })
  it('storyStatus', () => {
    expect(storyStatus({ expires_at: at(1) }, NOW).key).toBe('live')
    expect(storyStatus({ expires_at: at(-1) }, NOW).key).toBe('expired')
  })
})

describe('promotions', () => {
  it.each([
    ['', null], ['https://carefind.app/x', null], ['http://carefind.app', null],
    ['javascript:alert(1)', 'Enter a full web address starting with https://'], ['ftp://carefind.app', 'Enter a full web address starting with https://'],
    ['https://u:p@carefind.app', 'The link must not contain a user name or password.'], ['https://localhost', expect.stringMatching(/full web address/)],
    ['carefind.app', 'Enter a full web address starting with https://'],
  ])('linkProblem(%s)', (v, expected) => expect(linkProblem(v)).toEqual(expected))

  it('needs a title and an end, at most 90 days of running, end after start', () => {
    expect(validatePromotion({ expiresAt: at(24) }, { now: NOW }).field).toBe('title')
    expect(validatePromotion({ title: 'Sale' }, { now: NOW }).field).toBe('expiresAt')
    expect(validatePromotion({ title: 'Sale', expiresAt: at(24 * 90) }, { now: NOW }).ok).toBe(true)
    expect(validatePromotion({ title: 'Sale', expiresAt: at(24 * 91) }, { now: NOW }).ok).toBe(false)
    expect(validatePromotion({ title: 'Sale', startsAt: at(48), expiresAt: at(24) }, { now: NOW, scheduling: true }).ok).toBe(false)
    expect(validatePromotion({ title: 'Sale', startsAt: at(24 * 30), expiresAt: at(24 * 110) }, { now: NOW, scheduling: true }).ok).toBe(true)
  })
  it('refuses a start when scheduling does not exist, instead of dropping it', () => {
    const r = validatePromotion({ title: 'Sale', startsAt: at(24), expiresAt: at(48) }, { now: NOW, scheduling: false })
    expect(r).toMatchObject({ ok: false, field: 'startsAt' })
  })
  it('keeps stored dates (even past or missing) when an edit does not touch them', () => {
    expect(validatePromotion({ title: 'Sale', expiresAt: null }, { now: NOW, checkDates: false }).row.expires_at).toBeNull()
  })
  it('promotionStatus', () => {
    expect(promotionStatus({ starts_at: at(2), expires_at: at(20) }, NOW).key).toBe('scheduled')
    expect(promotionStatus({ expires_at: at(-2) }, NOW).key).toBe('expired')
    expect(promotionStatus({ expires_at: null }, NOW)).toEqual({ key: 'active', label: 'Running, no end date' })
  })
})

describe('edits', () => {
  const current = { title: 'A', body: null, image_url: null, bg_color: '#0f766e', expires_at: '2026-12-09T12:00:00+00:00' }
  it('mergeEdit applies only editable fields', () => {
    expect(mergeEdit(current, { title: 'B' }, STORY_EDITABLE).merged).toMatchObject({ title: 'B', bgColor: '#0f766e' })
    expect(mergeEdit(current, { is_platform: false }, STORY_EDITABLE)).toMatchObject({ ok: false, status: 400 })
    expect(mergeEdit(current, {}, STORY_EDITABLE).ok).toBe(false)
    expect(mergeEdit(current, null, STORY_EDITABLE).ok).toBe(false)
  })
  it('changedSince compares timestamps as instants and treats missing expected values as changed', () => {
    const cols = Object.values(STORY_EDITABLE)
    expect(changedSince(current, { ...current, expires_at: '2026-12-09T12:00:00.000Z', body: '' }, cols)).toEqual([])
    expect(changedSince(current, { ...current, title: 'Z' }, cols)).toEqual(['title'])
    expect(changedSince(current, { title: 'A' }, cols)).toEqual(['body', 'image_url', 'bg_color', 'expires_at'])
    expect(changedSince(current, undefined, cols)).toEqual(cols)
  })
  it('diffRow writes only what differs', () => {
    expect(diffRow(current, { title: 'A', body: 'x', expires_at: '2026-12-09T12:00:00.000Z' })).toEqual({ body: 'x' })
  })
})
