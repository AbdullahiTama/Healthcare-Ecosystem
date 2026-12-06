// The article content model: an ordered JSON array of blocks stored in `news.body` (and `posts.content` for feed
// article posts). Decision D2 in docs/carefind/CAREFIND_TECHNICAL_DECISIONS.md.
//
//   { id, type: 'text',    content: '<marker text: **bold**, *italic*, ==#hex|highlight==, # headings, - lists, [link](https://…)>' }
//   { id, type: 'drawing', strokes: [...], labels: [...], caption }
//   { id, type: 'image',   path: '<uid>/<ms>-<rand>.jpg', alt, caption, width, height }
//
// An image block stores only its path in the news-images bucket. The URL is built here from the configured project
// URL, never read from the stored block, so a body cannot point readers at another site.
//
// validateArticle mirrors public.news_content_problem (supabase/migrations/carefind_20270303_news_editorial_workflow.sql)
// with the same limits and messages, so a writer sees the reason before anything is sent. The database check is the
// one that counts; this one is for the writer.
//
// Pure module: no React, no Supabase client. Used by the editor, the article page, the admin review and the server.

export const NEWS_IMAGES_BUCKET = 'news-images'
export const LIMITS = Object.freeze({
  headline: 200,
  subtitle: 300,
  bodyBytes: 500000,
  blocks: 400,
  images: 20,
  alt: 250,
  caption: 300,
  rejectionReason: 1000,
})

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const IMAGE_PATH_RE = new RegExp(`^(${UUID})/[0-9]{10,16}-[a-z0-9]{1,16}\\.(jpg|jpeg|png|webp)$`)
const HERO_PREFIX_RE = /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/news-images\//

const BLOCK_TYPES = new Set(['text', 'drawing', 'image'])

function configuredSupabaseUrl() {
  try {
    const env = import.meta.env
    if (env && env.VITE_SUPABASE_URL) return env.VITE_SUPABASE_URL
  } catch {
    // not a Vite build
  }
  if (typeof process !== 'undefined' && process.env) return process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  return ''
}

// Public URL of an image stored in news-images. Returns '' for a path that does not have the upload shape, so a
// tampered block renders nothing rather than an arbitrary URL.
export function newsImageUrl(path, baseUrl = configuredSupabaseUrl()) {
  if (typeof path !== 'string' || !IMAGE_PATH_RE.test(path) || !baseUrl) return ''
  return `${String(baseUrl).replace(/\/+$/, '')}/storage/v1/object/public/${NEWS_IMAGES_BUCKET}/${path}`
}

// The storage path inside news-images for a public URL of that bucket, or null.
export function newsImagePathFromUrl(url) {
  const m = typeof url === 'string' ? url.match(/\/storage\/v1\/object\/public\/news-images\/([^?#]+)/) : null
  return m ? decodeURIComponent(m[1]) : null
}

let seq = 0
export function blockId() {
  seq += 1
  return `${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

// One block into its stored shape. Unknown types become text blocks (their content kept), which is how the editor
// has always treated them; the database refuses unknown types on write, so this only matters for very old bodies.
export function normalizeBlock(b, { repairText = (t) => t } = {}) {
  if (!b || typeof b !== 'object') {
    return { id: blockId(), type: 'text', content: repairText(b == null ? '' : String(b)) }
  }
  const type = BLOCK_TYPES.has(b.type) ? b.type : 'text'
  if (type === 'image') {
    const out = { id: b.id || blockId(), type, path: typeof b.path === 'string' ? b.path : '', alt: typeof b.alt === 'string' ? b.alt : '' }
    if (typeof b.caption === 'string' && b.caption) out.caption = b.caption
    if (Number.isFinite(b.width)) out.width = b.width
    if (Number.isFinite(b.height)) out.height = b.height
    return out
  }
  if (type === 'drawing') return { ...b, id: b.id || blockId(), type }
  return { ...b, id: b.id || blockId(), type, content: repairText(typeof b.content === 'string' ? b.content : (b.content == null ? '' : String(b.content))) }
}

// Blocks from a stored body: a JSON array string, an already-parsed array, or legacy plain text.
export function parseArticleBlocks(value, options) {
  if (value == null || value === '') return []
  let parsed = value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('[')) {
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        parsed = value
      }
    }
  }
  if (Array.isArray(parsed)) return parsed.map((b) => normalizeBlock(b, options))
  return [normalizeBlock({ type: 'text', content: typeof value === 'string' ? value : String(value) }, options)]
}

export function serializeBlocks(blocks) {
  return JSON.stringify(blocks)
}

const byteLength = (s) => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : String(s).length)
const len = (s) => [...String(s ?? '')].length

// Where an image in this article may come from: the author's own folder, plus any folders given (the signed-in
// editor's own folder when an admin edits). The database also accepts any active admin's folder.
function folderAllowed(folder, authorId, extraFolders) {
  return folder === authorId || (extraFolders || []).includes(folder)
}

// Returns null when the article may be submitted, otherwise the reason (same wording as the database).
export function validateArticle({ authorId, headline, subtitle, body, heroUrl, extraFolders } = {}) {
  const h = String(headline ?? '').trim()
  if (!h) return 'Add a headline.'
  if (len(h) > LIMITS.headline) return `The headline is too long (${LIMITS.headline} characters at most).`
  if (subtitle != null && len(subtitle) > LIMITS.subtitle) return `The summary is too long (${LIMITS.subtitle} characters at most).`
  const raw = body == null ? '' : String(body)
  if (!raw.trim()) return 'Write the article before submitting.'
  if (byteLength(raw) > LIMITS.bodyBytes) return 'The article is too long. Split it into two stories.'

  if (heroUrl) {
    if (!HERO_PREFIX_RE.test(heroUrl)) return 'The main image must be uploaded through CareFind.'
    const path = newsImagePathFromUrl(heroUrl) || ''
    const m = path.match(IMAGE_PATH_RE)
    const legacy = authorId && new RegExp(`^news-${authorId}-[0-9]+\\.[A-Za-z0-9]+$`).test(path)
    if (m ? !folderAllowed(m[1], authorId, extraFolders) : !legacy) return 'The main image must be one uploaded for this story.'
  }

  if (!raw.trim().startsWith('[')) return null
  let blocks
  try {
    blocks = JSON.parse(raw)
  } catch {
    return 'The article could not be read. Copy your text somewhere safe and try again.'
  }
  if (!Array.isArray(blocks)) return 'The article could not be read. Copy your text somewhere safe and try again.'
  if (blocks.length === 0) return 'Write the article before submitting.'
  if (blocks.length > LIMITS.blocks) return `The article has too many sections (${LIMITS.blocks} at most).`

  let images = 0
  for (const b of blocks) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return 'A section of the article could not be read.'
    const type = b.type ?? 'text'
    if (type === 'text') {
      if ('content' in b && b.content !== null && typeof b.content !== 'string') return 'A section of the article could not be read.'
    } else if (type === 'drawing') {
      if (len(b.caption ?? '') > LIMITS.caption) return `A drawing caption is too long (${LIMITS.caption} characters at most).`
    } else if (type === 'image') {
      images += 1
      if (images > LIMITS.images) return `An article can have ${LIMITS.images} images at most.`
      const m = typeof b.path === 'string' ? b.path.match(IMAGE_PATH_RE) : null
      if (!m) return 'An image in the article was not uploaded through CareFind. Remove it and add it again.'
      if (!folderAllowed(m[1], authorId, extraFolders)) return 'An image in the article was not uploaded for this story. Remove it and add it again.'
      if (!String(b.alt ?? '').trim()) return 'Describe every image for readers who cannot see it (alt text).'
      if (len(b.alt) > LIMITS.alt) return `An image description is too long (${LIMITS.alt} characters at most).`
      if (len(b.caption ?? '') > LIMITS.caption) return `An image caption is too long (${LIMITS.caption} characters at most).`
      for (const dim of ['width', 'height']) {
        if (dim in b && (typeof b[dim] !== 'number' || b[dim] < 1 || b[dim] > 20000)) {
          return 'An image in the article has an unusable size. Remove it and add it again.'
        }
      }
    } else {
      return 'The article contains a kind of section CareFind does not support.'
    }
  }
  return null
}
