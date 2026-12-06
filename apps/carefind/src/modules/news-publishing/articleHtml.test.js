// The story body for server-rendered pages (articleHtml.js): the blocks in order, safely.
import { describe, it, expect } from 'vitest'
import { articleBodyHtml, articleWordCount, withoutTitleLine } from './articleHtml.js'
import { renderArticleHtml } from './articleFormat.js'

const UID = '1c6f2c4e-1111-4222-8333-944455556666'
const PATH = `${UID}/1733400000000-abc123.jpg`
const BASE = 'https://abc.supabase.co'
const body = (...blocks) => JSON.stringify(blocks)

describe('articleBodyHtml', () => {
  it('keeps the order of text, headings, lists and images; the writer\'s headings start at h2', () => {
    const html = articleBodyHtml(body(
      { id: 1, type: 'text', content: 'Opening **words**.' },
      { id: 2, type: 'text', content: '# Why it matters\n## Details\n###### Deep' },
      { id: 3, type: 'image', path: PATH, alt: 'A nurse "vaccinating" <child>', caption: 'Kano & Kaduna', width: 1200.4, height: 800 },
      { id: 4, type: 'text', content: '1. First\n2. Second' },
    ), { imageBaseUrl: BASE })
    const parts = ['<p>Opening <strong>words</strong>.</p>', '>Why it matters</h2>', '>Details</h3>', '>Deep</h6>',
      `<figure><img src="${BASE}/storage/v1/object/public/news-images/${PATH}" alt="A nurse &quot;vaccinating&quot; &lt;child&gt;" width="1200" height="800" loading="lazy" decoding="async" /><figcaption>Kano &amp; Kaduna</figcaption></figure>`,
      '<ol', '<li>First</li>']
    const at = parts.map((p) => html.indexOf(p))
    expect(at.every((i) => i > -1), JSON.stringify(parts.filter((_, i) => at[i] < 0))).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(html).not.toMatch(/<h1[ >]/)
  })
  it('escapes the writer\'s text and drops images whose path is not an upload (no outside addresses)', () => {
    const html = articleBodyHtml(body(
      { type: 'text', content: '<img src=x onerror=alert(1)> [bad](javascript:alert(1)) [ok](https://who.int)' },
      { type: 'image', path: 'https://evil.example/x.jpg', alt: 'x' },
      { type: 'image', path: `../${PATH}`, alt: 'x' },
    ), { imageBaseUrl: BASE })
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toMatch(/<img|javascript:alert\(1\)"|evil\.example/)
    expect(html).toContain('<a href="https://who.int" target="_blank" rel="noopener noreferrer nofollow ugc">ok</a>')
  })
  it('a drawing keeps its caption; an image without size has no width/height; empty text blocks are skipped', () => {
    const html = articleBodyHtml(body(
      { type: 'drawing', strokes: [[1, 2]], caption: ' Where the rash starts ' },
      { type: 'drawing', strokes: [] },
      { type: 'text', content: '   ' },
      { type: 'image', path: PATH, alt: '' },
    ), { imageBaseUrl: BASE })
    expect(html).toBe(`<figure><figcaption>Drawing: Where the rash starts</figcaption></figure>\n<figure><img src="${BASE}/storage/v1/object/public/news-images/${PATH}" alt="" loading="lazy" decoding="async" /></figure>`)
  })
  it('a legacy plain-text body is rendered as paragraphs; nothing at all gives an empty string', () => {
    expect(articleBodyHtml('First paragraph.\n\nSecond.')).toBe('<p>First paragraph.</p><p>Second.</p>')
    expect(articleBodyHtml(null)).toBe('')
    expect(articleBodyHtml('[not json')).toBe('<p>[not json</p>')
  })
})

describe('renderArticleHtml headingOffset', () => {
  it('shifts levels for reading views, never past h6, keeping the on-screen size; the editor gets the writer\'s levels', () => {
    expect(renderArticleHtml('# Title', { headingOffset: 1 })).toBe('<h2 style="font-size:22px;font-weight:800;color:#0f172a;margin:6px 0 4px;">Title</h2>')
    expect(renderArticleHtml('###### Deep', { headingOffset: 1 })).toMatch(/^<h6 style="font-size:13.5px/)
    expect(renderArticleHtml('# Title')).toMatch(/^<h1 style="font-size:22px/)
    expect(renderArticleHtml('# Title', { headingOffset: -2 })).toMatch(/^<h1 /)
    expect(['# A'].map(renderArticleHtml)[0]).toMatch(/^<h1 /)    // used as a map callback: the index is ignored
  })
})

describe('articleWordCount', () => {
  it('counts the words a reader reads, not markup or entities', () => {
    expect(articleWordCount('<h2 style="x">Why it matters</h2><p>Kano &amp; Lagos: don’t wait, re-check.</p><figure><img alt="ignored words" /></figure>')).toBe(8)
    expect(articleWordCount('')).toBe(0)
  })
})

describe('withoutTitleLine (feed article posts, A90)', () => {
  const textOf = (blocks) => blocks.map((b) => b.content ?? `[${b.type}]`)
  it('drops the opening line when, as plain text, it is the title; the rest of the block stays', () => {
    const out = withoutTitleLine(body({ id: 1, type: 'text', content: '**Movement Is Medicine at Every Age**\nWalk daily.\n\nRest too.' }, { id: 2, type: 'text', content: 'More.' }), 'Movement Is Medicine at Every Age')
    expect(textOf(out)).toEqual(['Walk daily.\n\nRest too.', 'More.'])
  })
  it('a heading line counts; a block that held only the title goes', () => {
    const out = withoutTitleLine(body({ id: 1, type: 'text', content: '\n# Clean water saves lives\n' }, { id: 2, type: 'text', content: 'Boil it.' }), 'Clean water saves lives')
    expect(textOf(out)).toEqual(['Boil it.'])
  })
  it('keeps everything when the title was cut short, taken from a sentence, or the post opens with a drawing', () => {
    const long = body({ id: 1, type: 'text', content: 'Short. Then a much longer second sentence follows here.' })
    expect(withoutTitleLine(long, 'Short.')).toHaveLength(1)
    expect(withoutTitleLine(long, 'Short.')[0].content).toMatch(/^Short\./)
    const cut = body({ id: 1, type: 'text', content: 'A'.repeat(120) + '\nBody' })
    expect(withoutTitleLine(cut, 'A'.repeat(89) + '…')[0].content).toMatch(/^A{120}\n/)
    const drawn = body({ id: 1, type: 'drawing', strokes: [], caption: 'Hand washing steps' }, { id: 2, type: 'text', content: 'Hand washing steps\nWet hands.' })
    expect(textOf(withoutTitleLine(drawn, 'Hand washing steps'))).toEqual(['[drawing]', 'Hand washing steps\nWet hands.'])
  })
  it('works on plain-text posts (no block array) and empty input', () => {
    expect(textOf(withoutTitleLine('Title line here, long enough\nBody text.', 'Title line here, long enough'))).toEqual(['Body text.'])
    expect(withoutTitleLine('', 'x')).toEqual([])
    expect(textOf(withoutTitleLine('Only body', ''))).toEqual(['Only body'])
  })
})

