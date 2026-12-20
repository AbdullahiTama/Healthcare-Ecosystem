// The News part of the admin content repository: what the review screen receives from /api/admin-auth and what it
// sends back. The screen tests mock this repository, so this file guards the boundary between the two (Phase 3: the
// co-authors must reach the screen, or an editor's save would send an empty list and remove them all).
import { describe, it, expect, vi } from 'vitest'
import { createContentRepository } from '../contentRepository.js'

const transport = (response) => ({ api: vi.fn(async () => response), query: vi.fn() })

describe('contentRepository News', () => {
  it('passes the co-authors and revisions of a story through to the screen', async () => {
    const contributors = [{ user_id: 'd', position: 1, name: 'Daniel Okafor' }]
    const t = transport({ story: { id: 's' }, author: { id: 'a' }, verifiedPhone: null, revisions: [{ id: 1, contributors }], contributors })
    const detail = await createContentRepository(t).getNewsDetail('s')
    expect(t.api).toHaveBeenCalledWith('get_news', { id: 's' })
    expect(detail.contributors).toEqual(contributors)
    expect(detail.revisions[0].contributors).toEqual(contributors)
  })

  it('a response without co-authors (server not yet updated) reads as none, never undefined', async () => {
    const detail = await createContentRepository(transport({ story: { id: 's' } })).getNewsDetail('s')
    expect(detail).toEqual({ story: { id: 's' }, author: null, verifiedPhone: null, revisions: [], contributors: [] })
  })

  it('sends the co-author list with the other fields on save and approve', async () => {
    const t = transport({ story: { id: 's' } })
    const repo = createContentRepository(t)
    await repo.saveNews('s', { fields: { contributors: ['m', 'd'] }, expectedVersion: 3 })
    await repo.approveNews('s', { fields: { headline: 'H', contributors: [] }, expectedVersion: 4 })
    expect(t.api).toHaveBeenNthCalledWith(1, 'update_news', { id: 's', fields: { contributors: ['m', 'd'] }, expectedVersion: 3 })
    expect(t.api).toHaveBeenNthCalledWith(2, 'approve_news', { id: 's', fields: { headline: 'H', contributors: [] }, expectedVersion: 4 })
  })
})

describe('contentRepository health content labels', () => {
  it('sends the label with its evidence and returns what the database stored', async () => {
    const t = transport({ success: true, label: { content_label: 'sponsored', sponsor_name: 'Acme' } })
    const stored = await createContentRepository(t).setNewsLabel('s', { label: 'sponsored', sponsorName: 'Acme' })
    expect(t.api).toHaveBeenCalledWith('set_news_label', { id: 's', label: 'sponsored', sourceName: undefined, sourceUrl: undefined, reviewerId: undefined, sponsorName: 'Acme' })
    expect(stored).toEqual({ content_label: 'sponsored', sponsor_name: 'Acme' })
  })

  it('lists verified reviewers, and reads a missing list as none', async () => {
    expect(await createContentRepository(transport({ data: [{ id: 'r' }] })).listNewsReviewers()).toEqual([{ id: 'r' }])
    expect(await createContentRepository(transport({})).listNewsReviewers()).toEqual([])
  })
})
