// Search and social values for a news story (src/lib/seo/newsSeo.js): the editor's values when set, generated ones
// otherwise, checked by the same rules as public.news_seo_problem (carefind_20270306_news_seo).
import { describe, it, expect } from 'vitest'
import { SEO_LIMITS, cleanSeoText, parseKeywords, seoProblem, generatedDescription, shareImage, newsSeo, pickRelated } from './newsSeo.js'
import { newsImageUrl } from '../../modules/news-publishing/articleBlocks.js'

const UID = '1c6f2c4e-1111-4222-8333-944455556666'
const PATH = `${UID}/1733400000000-abc123.jpg`
const body = (...blocks) => JSON.stringify(blocks)

describe('cleaning and keywords', () => {
  it('collapses runs of spaces, tabs and line breaks, and trims', () => {
    expect(cleanSeoText('  Free   malaria\n\ttesting \r\n ')).toBe('Free malaria testing')
    expect(cleanSeoText(null)).toBe('')
  })
  it('keywords: from typed text or a list; lower case, no repeats, no empties, first one kept in place', () => {
    expect(parseKeywords(' Malaria, KANO ,, malaria , free   testing ')).toEqual(['malaria', 'kano', 'free testing'])
    expect(parseKeywords(['Kano', 'kano', ' ', 'Lagos'])).toEqual(['kano', 'lagos'])
    expect(parseKeywords(null)).toEqual([])
  })
})

describe('seoProblem mirrors the database rules and messages', () => {
  const desc = 'd'.repeat(SEO_LIMITS.descriptionMin)
  it.each([
    [{ seo_title: 'Too short' }, /title is too short/],
    [{ seo_title: 'x'.repeat(71) }, /title is too long/],
    [{ seo_description: 'Short.' }, /description is too short/],
    [{ seo_description: 'y'.repeat(161) }, /description is too long/],
    [{ seo_keywords: Array.from({ length: 11 }, (_, i) => `k${i}`) }, /10 keywords at most/],
    [{ seo_keywords: 'a, kano' }, /2 to 40 characters: "a"/],
    [{ seo_keywords: ['z'.repeat(41)] }, /2 to 40 characters/],
    [{ seo_keywords: ['malaria, kano'] }, /cannot contain one/],
  ])('%j', (fields, message) => expect(seoProblem(fields)).toMatch(message))
  it('accepts empty values (generated) and values at the limits', () => {
    expect(seoProblem({})).toBeNull()
    expect(seoProblem({ seo_title: '   ', seo_description: '', seo_keywords: [] })).toBeNull()
    expect(seoProblem({ seo_title: 'x'.repeat(70), seo_description: desc, seo_keywords: Array.from({ length: 10 }, (_, i) => `k${i}`) })).toBeNull()
    expect(seoProblem({ seo_title: 'x'.repeat(10), seo_description: 'y'.repeat(160) })).toBeNull()
  })
  it('measures the value as it will be stored (spaces collapsed)', () => {
    expect(seoProblem({ seo_title: `  ${'x'.repeat(5)}     ${'y'.repeat(4)}  ` })).toBeNull()   // 10 characters once cleaned
  })
})

describe('generated values', () => {
  it('description: the summary, else the opening of the story without markup, cut at a word and never over 160', () => {
    expect(generatedDescription({ subtitle: '  A short   summary ', body: body({ type: 'text', content: 'Body' }) })).toBe('A short summary')
    const long = body({ type: 'text', content: '# Why it matters\n**Measles** spreads [fast](https://who.int). ' + 'word '.repeat(60) })
    const d = generatedDescription({ body: long })
    expect(d.startsWith('Why it matters Measles spreads fast.')).toBe(true)
    expect(d.length).toBeLessThanOrEqual(160)
    expect(d.endsWith('…')).toBe(true)
    expect(d).not.toMatch(/[#*[\]]/)
  })
  it('newsSeo uses the editor\'s values when set, and says which values were generated', () => {
    const story = { headline: 'Measles cases rise', subtitle: 'Parents urged to vaccinate', body: '' }
    expect(newsSeo(story)).toMatchObject({ title: 'Measles cases rise', description: 'Parents urged to vaccinate', keywords: [], generated: { title: true, description: true } })
    expect(newsSeo({ ...story, seo_title: 'Measles in Kano: what to do', seo_description: 'An editor wrote this one.', seo_keywords: ['measles'] }))
      .toMatchObject({ title: 'Measles in Kano: what to do', description: 'An editor wrote this one.', keywords: ['measles'], generated: { title: false, description: false } })
    expect(newsSeo({}).title).toBe('CareFind news')
  })
})

describe('shareImage', () => {
  it('the main image when it is https', () => {
    expect(shareImage({ headline: 'H', hero_image_url: 'https://x.supabase.co/storage/v1/object/public/news-images/a.jpg' }))
      .toEqual({ url: 'https://x.supabase.co/storage/v1/object/public/news-images/a.jpg', alt: 'H' })
  })
  it('the main image is described by its own description when the story has one (A89), cleaned', () => {
    const hero = 'https://x.supabase.co/storage/v1/object/public/news-images/a.jpg'
    expect(shareImage({ headline: 'H', hero_image_url: hero, hero_image_alt: ' A nurse \n at a clinic ' })).toEqual({ url: hero, alt: 'A nurse at a clinic' })
    expect(shareImage({ headline: 'H', hero_image_url: hero, hero_image_alt: '   ' })).toEqual({ url: hero, alt: 'H' })
  })
  it('else the first valid image in the story, with its own description and size', () => {
    const story = { headline: 'H', hero_image_url: 'http://insecure.example/a.jpg', body: body(
      { type: 'text', content: 'Intro' },
      { type: 'image', path: 'https://evil.example/x.jpg', alt: 'tampered' },
      { type: 'image', path: PATH, alt: 'A nurse', width: 1200, height: 800 },
    ) }
    expect(shareImage(story)).toEqual({ url: newsImageUrl(PATH), alt: 'A nurse', width: 1200, height: 800 })
    expect(shareImage(story, { imageBaseUrl: 'https://abc.supabase.co' }).url).toBe(`https://abc.supabase.co/storage/v1/object/public/news-images/${PATH}`)
  })
  it('none when the story has no usable image', () => {
    expect(shareImage({ headline: 'H', body: body({ type: 'text', content: 'x' }) })).toBeNull()
    expect(shareImage(null)).toBeNull()
  })
})

describe('pickRelated', () => {
  it('the same writer first, then the newest, without repeats, at most the limit', () => {
    const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' }, d = { id: 'd' }
    expect(pickRelated([b, c], [a, b, d], 3)).toEqual([b, c, a])
    expect(pickRelated([], [a, b], 5)).toEqual([a, b])
    expect(pickRelated(null, [null, a], 5)).toEqual([a])
  })
})
