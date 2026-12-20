import { describe, it, expect, vi } from 'vitest'
import { createNewsRepository } from '../newsRepository.js'

// Phase 5: the article read asks for the editor's SEO values and still works before carefind_20270306 is applied;
// related stories put the same writer's first.
function client(answers) {
  const calls = []
  const from = vi.fn(() => {
    const call = { filters: [], select: null }
    calls.push(call)
    const q = {
      select: (cols) => { call.select = cols; return q },
      eq: (k, v) => { call.filters.push(['eq', k, v]); return q },
      neq: (k, v) => { call.filters.push(['neq', k, v]); return q },
      order: () => q,
      limit: (n) => { call.limit = n; return q },
      maybeSingle: () => q,
      then: (resolve) => resolve(answers(call)),
    }
    return q
  })
  return { client: { from }, calls }
}

describe('getArticleById', () => {
  it('reads the SEO columns with the story', async () => {
    const { client: c, calls } = client(() => ({ data: { id: 'n1', seo_title: 'T' }, error: null }))
    expect(await createNewsRepository({ client: c }).getArticleById('n1')).toEqual({ id: 'n1', seo_title: 'T' })
    expect(calls[0].select).toContain('seo_title, seo_description, seo_keywords')
  })
  it('reads the main image description with them (A89)', async () => {
    const { client: c, calls } = client(() => ({ data: { id: 'n1', hero_image_alt: 'A nurse' }, error: null }))
    expect(await createNewsRepository({ client: c }).getArticleById('n1')).toEqual({ id: 'n1', hero_image_alt: 'A nurse' })
    expect(calls).toHaveLength(1)
    expect(calls[0].select).toContain('seo_keywords, hero_image_alt')
  })
  it('before carefind_20270308 (no description column), keeps the SEO values and drops only the description', async () => {
    const { client: c, calls } = client((call) => (call.select.includes('hero_image_alt')
      ? { data: null, error: { code: '42703', message: 'column news.hero_image_alt does not exist' } }
      : { data: { id: 'n1', seo_title: 'T' }, error: null }))
    expect(await createNewsRepository({ client: c }).getArticleById('n1')).toEqual({ id: 'n1', seo_title: 'T' })
    expect(calls).toHaveLength(3)
    expect(calls[2].select).toContain('seo_title, seo_description, seo_keywords')
    expect(calls[2].select).not.toContain('hero_image_alt')
  })
  it('before the migration (column does not exist), reads the story without them', async () => {
    const { client: c, calls } = client((call) => (call.select.includes('seo_title')
      ? { data: null, error: { code: '42703', message: 'column news.seo_title does not exist' } }
      : { data: { id: 'n1' }, error: null }))
    expect(await createNewsRepository({ client: c }).getArticleById('n1')).toEqual({ id: 'n1' })
    expect(calls).toHaveLength(4)
    expect(calls[3].select).not.toContain('seo_')
    expect(calls[3].select).not.toContain('hero_image_alt')
  })
  it('reads the content label with them (carefind_20270414)', async () => {
    const { client: c, calls } = client(() => ({ data: { id: 'n1', content_label: 'sponsored' }, error: null }))
    expect(await createNewsRepository({ client: c }).getArticleById('n1')).toEqual({ id: 'n1', content_label: 'sponsored' })
    expect(calls).toHaveLength(1)
    expect(calls[0].select).toContain('content_label, label_source_name, label_source_url, sponsor_name, clinical_reviewer_id, clinical_reviewed_at')
  })
  it('before carefind_20270414 (no label columns), keeps the SEO values and the description', async () => {
    const { client: c, calls } = client((call) => (call.select.includes('content_label')
      ? { data: null, error: { code: '42703', message: 'column news.content_label does not exist' } }
      : { data: { id: 'n1', hero_image_alt: 'A nurse' }, error: null }))
    expect(await createNewsRepository({ client: c }).getArticleById('n1')).toEqual({ id: 'n1', hero_image_alt: 'A nurse' })
    expect(calls).toHaveLength(2)
    expect(calls[1].select).toContain('seo_keywords, hero_image_alt')
    expect(calls[1].select).not.toContain('content_label')
  })
  it('any other error is thrown, not retried', async () => {
    const refusal = { code: '42501', message: 'permission denied' }
    const { client: c, calls } = client(() => ({ data: null, error: refusal }))
    await expect(createNewsRepository({ client: c }).getArticleById('n1')).rejects.toBe(refusal)
    expect(calls).toHaveLength(1)
  })
})

describe('getMoreApprovedNews', () => {
  const a = { id: 'a' }, b = { id: 'b' }, c2 = { id: 'c' }
  it('the same writer\'s published stories first, then the newest, without the story itself or repeats', async () => {
    const { client: c, calls } = client((call) => ({ data: call.filters.some(([, k]) => k === 'author_id') ? [b] : [a, b, c2], error: null }))
    expect(await createNewsRepository({ client: c }).getMoreApprovedNews('n1', 'u1')).toEqual([b, a, c2])
    for (const call of calls) expect(call.filters).toEqual(expect.arrayContaining([['eq', 'status', 'approved'], ['neq', 'id', 'n1']]))
    expect(calls.find((call) => call.filters.some(([, k]) => k === 'author_id')).limit).toBe(3)
  })
  it('without a writer, just the newest; if the writer\'s list fails, the newest are still shown', async () => {
    const one = client(() => ({ data: [a], error: null }))
    expect(await createNewsRepository({ client: one.client }).getMoreApprovedNews('n1')).toEqual([a])
    expect(one.calls).toHaveLength(1)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = client((call) => (call.filters.some(([, k]) => k === 'author_id') ? { data: null, error: { message: 'x' } } : { data: [a], error: null }))
    expect(await createNewsRepository({ client: failing.client }).getMoreApprovedNews('n1', 'u1')).toEqual([a])
  })
  it('throws when the newest stories cannot be read', async () => {
    const err = { message: 'down' }
    const { client: c } = client(() => ({ data: null, error: err }))
    await expect(createNewsRepository({ client: c }).getMoreApprovedNews('n1')).rejects.toBe(err)
  })
})
