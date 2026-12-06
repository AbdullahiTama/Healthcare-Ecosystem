// What a news story says about itself to search engines and share cards: its search title, description, keywords
// and image. An editor may set the first three (news.seo_title, seo_description, seo_keywords, migration
// carefind_20270306_news_seo, decision D19); anything left empty is generated from the story, so every published
// story has a complete, accurate set without anyone filling in a form.
//
// The limits and messages mirror public.news_seo_problem. The database check is the one that counts; this one lets
// the editor see the problem before saving. Pure module: used by the app, the admin panel and the server.
import { plainTextFromContent, truncate } from '../openGraph.js'
import { newsImageUrl, parseArticleBlocks } from '../../modules/news-publishing/articleBlocks.js'

export const SEO_LIMITS = Object.freeze({
  titleMin: 10, title: 70,
  descriptionMin: 50, description: 160,
  keywords: 10, keywordMin: 2, keyword: 40,
})

// Runs of spaces (line breaks and tabs included) become one space; the ends are trimmed. As public.news_seo_clean.
export const cleanSeoText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

// Keywords from what an editor typed ("Malaria, kano , free testing") or a stored list: cleaned, lower case, repeats
// and empties dropped, first occurrence kept in place.
export function parseKeywords(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(',')
  const out = []
  for (const k of raw) {
    const clean = cleanSeoText(k).toLowerCase()
    if (clean && !out.includes(clean)) out.push(clean)
  }
  return out
}

// The first rule a value breaks, as the database words it, or null. Empty values are allowed ("generated").
// Values are checked as they will be stored (cleaned), as the database does.
export function seoProblem({ seo_title: title, seo_description: description, seo_keywords: keywords } = {}) {
  const t = cleanSeoText(title)
  if (t) {
    if (t.length < SEO_LIMITS.titleMin) return 'The search title is too short (at least 10 characters).'
    if (t.length > SEO_LIMITS.title) return 'The search title is too long (70 characters at most).'
  }
  const d = cleanSeoText(description)
  if (d) {
    if (d.length < SEO_LIMITS.descriptionMin) return 'The search description is too short (at least 50 characters).'
    if (d.length > SEO_LIMITS.description) return 'The search description is too long (160 characters at most).'
  }
  const list = parseKeywords(keywords)
  if (list.length > SEO_LIMITS.keywords) return 'Use 10 keywords at most.'
  if (list.some((k) => k.includes(','))) return 'Separate keywords with commas; a keyword cannot contain one.'
  const bad = list.find((k) => k.length < SEO_LIMITS.keywordMin || k.length > SEO_LIMITS.keyword)
  if (bad) return `Each keyword must be 2 to 40 characters: "${bad.slice(0, 40)}".`
  return null
}

// Generated values: the headline, and the summary or else the opening of the story, cut at a word.
export const generatedTitle = (article) => cleanSeoText(article?.headline) || 'CareFind news'
export const generatedDescription = (article) =>
  truncate(cleanSeoText(article?.subtitle) || plainTextFromContent(article?.body), SEO_LIMITS.description)

const httpsUrl = (u) => (/^https:\/\//i.test(String(u || '')) ? String(u) : null)

// The image for a share card and structured data: the main image, else the first image in the story (built from its
// validated storage path, never from a URL in the body). Null when the story has neither. The alt text is the image's
// own description (hero_image_alt, 20270308; an inline image's alt), else the headline for stories from before it.
export function shareImage(article, { imageBaseUrl } = {}) {
  const hero = httpsUrl(article?.hero_image_url)
  if (hero) return { url: hero, alt: cleanSeoText(article?.hero_image_alt) || cleanSeoText(article?.headline) }
  for (const b of parseArticleBlocks(article?.body)) {
    if (b.type !== 'image') continue
    const url = imageBaseUrl ? newsImageUrl(b.path, imageBaseUrl) : newsImageUrl(b.path)
    if (url) {
      return {
        url, alt: cleanSeoText(b.alt) || cleanSeoText(article?.headline),
        ...(Number.isFinite(b.width) && Number.isFinite(b.height) ? { width: b.width, height: b.height } : {}),
      }
    }
  }
  return null
}

// Everything a page needs, with which values were generated (the admin panel shows that).
export function newsSeo(article, options) {
  const customTitle = cleanSeoText(article?.seo_title)
  const customDescription = cleanSeoText(article?.seo_description)
  return {
    title: customTitle || generatedTitle(article),
    description: customDescription || generatedDescription(article),
    keywords: parseKeywords(article?.seo_keywords),
    image: shareImage(article, options),
    generated: { title: !customTitle, description: !customDescription },
  }
}

// Stories to link at the end of one (D20): the same lead writer's first, then the newest, without repeats, at most
// `limit`. Both lists come already ordered newest first and without the story itself.
export function pickRelated(byAuthor = [], newest = [], limit = 5) {
  const out = []
  for (const r of [...(byAuthor || []), ...(newest || [])]) {
    if (r?.id && !out.some((o) => o.id === r.id)) out.push(r)
    if (out.length >= limit) break
  }
  return out
}
