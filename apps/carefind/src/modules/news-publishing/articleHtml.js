// A story's body as HTML for pages rendered on the server (search engines and AI crawlers, api/_handlers/seo.js):
// the same blocks, in the same order, as readers see in the app (ArticleBody.jsx). Text keeps its headings, lists,
// emphasis and links; images stay where the writer put them, with their description (alt), caption and size.
//
// SAFETY. Text goes through renderArticleHtml, which escapes the writer's text before it adds its own fixed set of
// tags (and accepts only http, https and mailto links). Image addresses are built by newsImageUrl from the stored
// path, which must have the upload shape, so a body cannot point readers or crawlers at another site. Every
// attribute value written here is escaped. Drawings are canvas strokes with no text equivalent: their caption is
// kept, as a figure caption.
//
// Pure module: no React, no DOM, no Supabase client.
import { renderArticleHtml } from './articleFormat.js'
import { newsImageUrl, parseArticleBlocks } from './articleBlocks.js'
import { plainTextFromContent } from '../../lib/openGraph.js'

const attr = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

// headingOffset 1: the headline is the page's <h1>, so the writer's headings start at <h2>.
export function articleBodyHtml(body, { imageBaseUrl, headingOffset = 1 } = {}) {
  const out = []
  for (const b of parseArticleBlocks(body)) {
    if (b.type === 'image') {
      const src = imageBaseUrl ? newsImageUrl(b.path, imageBaseUrl) : newsImageUrl(b.path)
      if (!src) continue
      const sized = Number.isFinite(b.width) && Number.isFinite(b.height) ? ` width="${Math.round(b.width)}" height="${Math.round(b.height)}"` : ''
      out.push(`<figure><img src="${attr(src)}" alt="${attr(b.alt)}"${sized} loading="lazy" decoding="async" />` +
        `${b.caption ? `<figcaption>${attr(b.caption)}</figcaption>` : ''}</figure>`)
      continue
    }
    if (b.type === 'drawing') {
      if (typeof b.caption === 'string' && b.caption.trim()) out.push(`<figure><figcaption>Drawing: ${attr(b.caption.trim())}</figcaption></figure>`)
      continue
    }
    if (typeof b.content === 'string' && b.content.trim()) out.push(renderArticleHtml(b.content, { headingOffset }))
  }
  return out.join('\n')
}

// A feed article post has no separate headline: its title is its opening line (titleFromContent), which the page
// already shows as its <h1>. This returns the blocks with that line left out, so the title is not read twice. Only
// when the story opens with text and that line, as plain text, is exactly the title: when the title was cut short or
// taken from a sentence, the body is kept whole (repeating a line is better than losing one).
export function withoutTitleLine(body, title) {
  const blocks = parseArticleBlocks(body)
  const want = String(title ?? '').replace(/\s+/g, ' ').trim()
  const first = blocks.findIndex((b) => b.type === 'drawing' ? !!String(b.caption || '').trim() : b.type === 'image' || !!String(b.content || '').trim())
  if (!want || first < 0 || blocks[first].type !== 'text') return blocks
  const lines = blocks[first].content.split('\n')
  const at = lines.findIndex((l) => l.trim())
  if (plainTextFromContent(lines[at]) !== want) return blocks
  const rest = lines.slice(at + 1).join('\n')
  const out = blocks.slice()
  if (rest.trim()) out[first] = { ...blocks[first], content: rest.replace(/^\s*\n/, '') }
  else out.splice(first, 1)
  return out
}

// Words a reader reads (schema.org wordCount): the text blocks and image captions, without markup.
export function articleWordCount(html) {
  const text = String(html || '').replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ')
  return (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length
}
