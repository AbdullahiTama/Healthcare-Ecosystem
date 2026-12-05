import { describe, it, expect } from 'vitest'
import { articleAuthors, bylineText, contributorIds, memberName, pickerItem, safeAvatarUrl, LEAD_FALLBACK_NAME } from './newsAuthors.js'

const JOSEPH = { full_name: 'Joseph Bello', display_name: 'joe', avatar_url: 'https://cdn.example.org/j.jpg', is_verified: true }

describe('bylineText', () => {
  it('reads like the brief: one, two, three names', () => {
    expect(bylineText([])).toBe('')
    expect(bylineText(['Joseph'])).toBe('Joseph')
    expect(bylineText(['Joseph', 'Daniel'])).toBe('Joseph and Daniel')
    expect(bylineText(['Joseph', 'Daniel', 'Mary'])).toBe('Joseph, Daniel and Mary')
  })

  it('shortens long lists, and can name everyone', () => {
    expect(bylineText(['A', 'B', 'C', 'D'])).toBe('A, B, C and 1 other')
    expect(bylineText(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C and 2 others')
    expect(bylineText(['A', 'B', 'C', 'D', 'E'], { max: Infinity })).toBe('A, B, C, D and E')
  })

  it('ignores blank names', () => {
    expect(bylineText(['Joseph', '  ', null, 'Mary'])).toBe('Joseph and Mary')
  })
})

describe('articleAuthors', () => {
  it('a single-author story: the lead writer only, as before', () => {
    expect(articleAuthors({ author_id: 'j', profiles: JOSEPH })).toEqual([
      { id: 'j', name: 'Joseph Bello', avatarUrl: 'https://cdn.example.org/j.jpg', profile: JOSEPH, role: 'lead' },
    ])
  })

  it('co-authors follow in their saved order; the current name wins over the recorded one', () => {
    const authors = articleAuthors({
      author_id: 'j',
      profiles: JOSEPH,
      news_contributors: [
        { user_id: 'm', position: 2, display_name: 'Mary E', profiles: null },
        { user_id: 'd', position: 1, display_name: 'Dan (old name)', profiles: { full_name: 'Daniel Okafor', avatar_url: null } },
      ],
    })
    expect(authors.map((a) => [a.id, a.name, a.role])).toEqual([['j', 'Joseph Bello', 'lead'], ['d', 'Daniel Okafor', 'coauthor'], ['m', 'Mary E', 'coauthor']])
  })

  it('never lists the lead writer twice, and survives missing data', () => {
    expect(articleAuthors({ author_id: 'j', profiles: JOSEPH, news_contributors: [{ user_id: 'j', position: 1, display_name: 'Joseph' }] })).toHaveLength(1)
    expect(articleAuthors({ author_id: null, profiles: null })[0]).toMatchObject({ id: null, name: LEAD_FALLBACK_NAME })
    expect(articleAuthors(null)).toEqual([])
  })
})

describe('safeAvatarUrl', () => {
  it('draws https images only', () => {
    expect(safeAvatarUrl('https://cdn.example.org/a.jpg')).toBe('https://cdn.example.org/a.jpg')
    for (const bad of ['http://cdn.example.org/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAA', 'https://x.org/a.jpg) , url(https://evil', '', null, 42]) {
      expect(safeAvatarUrl(bad), String(bad)).toBeNull()
    }
  })
})

describe('picker helpers', () => {
  it('maps search rows and saved credits to picker items', () => {
    expect(pickerItem({ id: 'd', full_name: 'Daniel Okafor', display_name: 'dan', avatar_url: 'http://x/a.jpg', is_verified: true, verification_label: null, specialty: 'Paediatrics' }))
      .toEqual({ id: 'd', name: 'Daniel Okafor', avatarUrl: null, isVerified: true, label: 'Paediatrics' })
    expect(pickerItem({ user_id: 'm', name: 'Mary Eze', avatar_url: null, is_verified: false })).toMatchObject({ id: 'm', name: 'Mary Eze', isVerified: false, label: '' })
  })

  it('sends the ids in order', () => {
    expect(contributorIds([{ id: 'b' }, { id: 'a' }, {}])).toEqual(['b', 'a'])
    expect(memberName({ full_name: ' ', display_name: 'dan' })).toBe('dan')
  })
})
