import { describe, it, expect } from 'vitest'
import { IMAGE_PATH_RE, newsImageUrl, newsImagePathFromUrl, normalizeBlock, parseArticleBlocks, validateArticle, LIMITS } from './articleBlocks.js'

const ALICE = '10000000-0000-4000-8000-000000000001'
const BOB = '20000000-0000-4000-8000-000000000002'
const BASE = 'https://szdybxmgmhndoytqanfb.supabase.co'
const PATH = `${ALICE}/1733330000000-ab12cd.jpg`
const img = (extra = {}) => ({ id: 'i', type: 'image', path: PATH, alt: 'A nurse at a clinic', ...extra })
const article = (blocks, extra = {}) => ({ authorId: ALICE, headline: 'Headline', body: JSON.stringify(blocks), ...extra })

describe('newsImageUrl', () => {
  it('builds the public URL from a stored path and the configured project', () => {
    expect(newsImageUrl(PATH, BASE)).toBe(`${BASE}/storage/v1/object/public/news-images/${PATH}`)
    expect(newsImageUrl(PATH, `${BASE}/`)).toBe(`${BASE}/storage/v1/object/public/news-images/${PATH}`)
  })

  it('returns nothing for a path that is not an upload path, so a tampered block cannot point elsewhere', () => {
    for (const bad of ['https://evil.example/x.jpg', '../x.jpg', `${ALICE}/x.svg`, `${ALICE}/../${BOB}/1733330000000-a.jpg`, '', null, 42]) {
      expect(newsImageUrl(bad, BASE)).toBe('')
    }
  })

  it('reads the path back from a public URL', () => {
    expect(newsImagePathFromUrl(`${BASE}/storage/v1/object/public/news-images/${PATH}`)).toBe(PATH)
    expect(newsImagePathFromUrl('https://other.example/a.jpg')).toBeNull()
    expect(IMAGE_PATH_RE.exec(PATH)[1]).toBe(ALICE)
  })
})

describe('parseArticleBlocks / normalizeBlock', () => {
  it('reads JSON strings, arrays and legacy plain text', () => {
    expect(parseArticleBlocks('[{"id":"a","type":"text","content":"Hi"}]')).toEqual([{ id: 'a', type: 'text', content: 'Hi' }])
    expect(parseArticleBlocks('plain words')).toEqual([expect.objectContaining({ type: 'text', content: 'plain words' })])
    expect(parseArticleBlocks([{ id: 'b', type: 'drawing', strokes: [] }])).toEqual([{ id: 'b', type: 'drawing', strokes: [] }])
    expect(parseArticleBlocks('')).toEqual([])
  })

  it('keeps only the stored fields of an image block (no url, no extras)', () => {
    expect(normalizeBlock({ id: 'i', type: 'image', path: PATH, alt: 'x', caption: 'c', width: 10, height: 5, url: 'https://evil', onerror: 'x' }))
      .toEqual({ id: 'i', type: 'image', path: PATH, alt: 'x', caption: 'c', width: 10, height: 5 })
  })

  it('treats an unknown block type as text, keeping its content', () => {
    expect(normalizeBlock({ id: 'u', type: 'video', content: 'words' })).toMatchObject({ type: 'text', content: 'words' })
    expect(normalizeBlock(null)).toMatchObject({ type: 'text', content: '' })
  })
})

describe('validateArticle (mirrors news_content_problem)', () => {
  it('accepts text, lists, links, drawings and images in the author’s folder', () => {
    expect(validateArticle(article([{ type: 'text', content: '## H\n- a\n[x](https://who.int)' }, img({ caption: 'c', width: 1600, height: 900 }), { type: 'drawing', strokes: [] }]))).toBeNull()
    expect(validateArticle({ authorId: ALICE, headline: 'H', body: 'legacy plain text' })).toBeNull()
  })

  it('accepts an image in an extra allowed folder (an editor’s own uploads)', () => {
    expect(validateArticle(article([img({ path: `${BOB}/1733330000000-ab12cd.jpg` })], { extraFolders: [BOB] }))).toBeNull()
  })

  it.each([
    [{ headline: '  ' }, /Add a headline/],
    [{ headline: 'x'.repeat(LIMITS.headline + 1) }, /headline is too long/],
    [{ subtitle: 'x'.repeat(LIMITS.subtitle + 1) }, /summary is too long/],
    [{ body: '' }, /Write the article/],
    [{ body: '[]' }, /Write the article/],
    [{ body: '[{"type":"text",' }, /could not be read/],
    [{ body: JSON.stringify([img({ path: `${BOB}/1733330000000-ab12cd.jpg` })]) }, /not uploaded for this story/],
    [{ body: JSON.stringify([{ type: 'image', url: 'https://evil.example/x.jpg', alt: 'x' }]) }, /not uploaded through CareFind/],
    [{ body: JSON.stringify([img({ alt: ' ' })]) }, /alt text/],
    [{ body: JSON.stringify([img({ alt: 'x'.repeat(LIMITS.alt + 1) })]) }, /description is too long/],
    [{ body: JSON.stringify([img({ caption: 'x'.repeat(LIMITS.caption + 1) })]) }, /caption is too long/],
    [{ body: JSON.stringify([img({ width: 0 })]) }, /unusable size/],
    [{ body: JSON.stringify([{ type: 'html', content: '<b>x</b>' }]) }, /does not support/],
    [{ body: JSON.stringify([{ type: 'text', content: { a: 1 } }]) }, /could not be read/],
    [{ body: JSON.stringify(Array.from({ length: LIMITS.images + 1 }, () => img())) }, /20 images at most/],
    [{ heroUrl: 'https://evil.example/storage/v1/object/public/news-images/x.jpg' }, /uploaded through CareFind/],
    [{ heroUrl: `${BASE}/storage/v1/object/public/news-images/${BOB}/1733330000000-ab12cd.jpg` }, /uploaded for this story/],
  ])('refuses %o', (override, message) => {
    expect(validateArticle({ ...article([{ type: 'text', content: 'ok' }]), ...override })).toMatch(message)
  })

  it('accepts a hero image in the author’s folder and the deployed app’s flat name', () => {
    expect(validateArticle(article([{ type: 'text', content: 'ok' }], { heroUrl: `${BASE}/storage/v1/object/public/news-images/${PATH}` }))).toBeNull()
    expect(validateArticle(article([{ type: 'text', content: 'ok' }], { heroUrl: `${BASE}/storage/v1/object/public/news-images/news-${ALICE}-1751500000000.jpg` }))).toBeNull()
  })
})
