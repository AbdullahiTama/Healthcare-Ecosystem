import { describe, it, expect, vi } from 'vitest'
import { contentLabelNotice, fileReport, reportCategory, REPORT_OPTIONS, CATEGORY_PRIORITY } from './healthContent.js'

const clientWith = (...answers) => {
  const insert = vi.fn()
  for (const a of answers) insert.mockResolvedValueOnce(a)
  return { client: { from: vi.fn(() => ({ insert })) }, insert }
}

describe('contentLabelNotice', () => {
  it('says nothing about ordinary news, a missing label or a label without its evidence', () => {
    expect(contentLabelNotice({ content_label: 'news' })).toBeNull()
    expect(contentLabelNotice({})).toBeNull()
    expect(contentLabelNotice({ content_label: 'sponsored' })).toBeNull()
    expect(contentLabelNotice({ content_label: 'clinician_reviewed' })).toBeNull()
  })

  it('a clinician review: who, their verified role, when, and what it covers', () => {
    const n = contentLabelNotice({ content_label: 'clinician_reviewed', clinical_reviewed_at: '2026-12-01T10:00:00Z' },
      { id: 'd1', display_name: 'Dr Bisi', verification_label: 'Pharmacist' })
    expect(n.text).toBe('Reviewed by Dr Bisi (Pharmacist) on 1 December 2026. The review covers this article as it was then. It is not personal medical advice.')
    expect(n.reviewerId).toBe('d1')
  })

  it('a reviewer still loading, and one whose profile is gone, are told apart', () => {
    const a = { content_label: 'clinician_reviewed', clinical_reviewed_at: '2026-12-01T10:00:00Z' }
    expect(contentLabelNotice(a, undefined).text).toMatch(/^Reviewed by a verified professional on/)
    expect(contentLabelNotice(a, null).text).toMatch(/profile is no longer available/)
  })

  it('official information and sponsored content', () => {
    expect(contentLabelNotice({ content_label: 'official_public_health', label_source_name: 'NCDC', label_source_url: 'https://ncdc.gov.ng' }))
      .toMatchObject({ kind: 'official', link: { href: 'https://ncdc.gov.ng', label: 'Open NCDC' } })
    expect(contentLabelNotice({ content_label: 'sponsored', sponsor_name: 'Acme' }).text).toContain('not medical advice')
  })
})

describe('report reasons', () => {
  it('lists the health reasons first, each with a category the database accepts', () => {
    expect(REPORT_OPTIONS.slice(0, 3).map((o) => o.category)).toEqual(['dangerous_health_advice', 'misleading_health_claim', 'undisclosed_promotion'])
    for (const o of REPORT_OPTIONS) expect(reportCategory(o.reason)).toBe(o.category)
  })
  it('maps the older wording and anything unknown', () => {
    expect(reportCategory('False medical information')).toBe('misleading_health_claim')
    expect(reportCategory('Something else')).toBe('other')
  })
  it('one report of dangerous health advice outranks several ordinary ones', () => {
    expect(CATEGORY_PRIORITY.dangerous_health_advice).toBeGreaterThan(CATEGORY_PRIORITY.misleading_health_claim)
  })
})

describe('fileReport', () => {
  it('sends a post report with its category', async () => {
    const { client, insert } = clientWith({ error: null })
    expect(await fileReport(client, { userId: 'u', postId: 'p', reason: 'Dangerous health advice' })).toBe('sent')
    expect(insert).toHaveBeenCalledWith({ reporter_id: 'u', reason: 'Dangerous health advice', category: 'dangerous_health_advice', post_id: 'p' })
  })
  it('an article report already open is "already"', async () => {
    const { client } = clientWith({ error: { code: '23505' } })
    expect(await fileReport(client, { userId: 'u', newsId: 'n', reason: 'Spam' })).toBe('already')
  })
  it('before the migration: a post report is sent as before; an article report is "unavailable"', async () => {
    const missing = { error: { code: 'PGRST204', message: "Could not find the 'category' column of 'reports' in the schema cache" } }
    const post = clientWith(missing, { error: null })
    expect(await fileReport(post.client, { userId: 'u', postId: 'p', reason: 'Spam' })).toBe('sent')
    expect(post.insert).toHaveBeenLastCalledWith({ reporter_id: 'u', reason: 'Spam', post_id: 'p' })
    const article = clientWith(missing)
    expect(await fileReport(article.client, { userId: 'u', newsId: 'n', reason: 'Spam' })).toBe('unavailable')
  })
  it('refuses a report without a signed-in user or with no single target; other errors are thrown', async () => {
    const { client } = clientWith({ error: { code: '42501', message: 'denied' } })
    await expect(fileReport(client, { postId: 'p', reason: 'Spam' })).rejects.toThrow(/Sign in/)
    await expect(fileReport(client, { userId: 'u', reason: 'Spam' })).rejects.toThrow(/one post or one article/)
    await expect(fileReport(client, { userId: 'u', postId: 'p', newsId: 'n', reason: 'Spam' })).rejects.toThrow(/one post or one article/)
    await expect(fileReport(client, { userId: 'u', postId: 'p', reason: 'Spam' })).rejects.toMatchObject({ code: '42501' })
  })
})
