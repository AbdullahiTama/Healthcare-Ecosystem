// What an administrator may change on a member's feed post, and the checks every change must pass. Pure (no browser or
// server APIs) so the editor shows exactly what the server will accept, and the server (update_post in
// api/_handlers/admin-auth.js) enforces the same rules. The server is the authority.
//
// Editable:
//   content     the post's text. Article and subscriber posts keep their structured body and pass the same publish
//               gate a member's edit passes (validateArticleForPublish).
//   image_urls  only a subset of the post's current images, in their current order: an admin may take an image down
//               but not add or swap one. `image_url` (the legacy single-image column) is kept equal to the first.
//
// Deliberately not editable (see apps/carefind/docs/ADMIN_FUNCTIONALITY_MATRIX.md, Posts):
//   user_id, posted_as_*, posting_as_business_id   ownership and identity
//   post_type, repost_of, repost_of_news           the kind of post and what it reposts
//   subscriber_only, is_premium                    the author's own monetisation choice
//   video_url, audio_url, theme, rating            they define the post (a video post without its video is not one), and
//                                                  changes to them do not move posts.updated_at, which would defeat the
//                                                  stale-edit check
//   is_quarantined                                 no CareFind reader honours it, so it would hide nothing
//   new or replacement media                       post-images is owner-scoped storage; an admin cannot upload into a
//                                                  member's folder, and replacing a member's photo would put words in
//                                                  their mouth. Remove the image, or the post, instead.
import { validateArticleForPublish } from '../../news-publishing/articleContent.js'

export const POST_EDITABLE_FIELDS = Object.freeze(['content', 'image_urls'])

// Columns the server reads to edit a post and returns after saving.
export const POST_EDIT_COLUMNS = 'id, user_id, content, post_type, image_url, image_urls, video_url, audio_url, subscriber_only, created_at, updated_at'

// Large enough for any article body members can write; small enough to refuse an abusive payload.
export const MAX_POST_CONTENT_CHARS = 100_000

const STRUCTURED_TYPES = new Set(['article', 'premium'])

// The post's images as one ordered list: image_urls when it holds any, else the single legacy image_url.
export function currentImages(post) {
  const list = Array.isArray(post?.image_urls) ? post.image_urls.filter((u) => typeof u === 'string' && u) : []
  if (list.length) return list
  return typeof post?.image_url === 'string' && post.image_url ? [post.image_url] : []
}

// True when `next` keeps only images from `current`, each at most once, in the same relative order.
export function isOrderedSubset(next, current) {
  let i = 0
  const seen = new Set()
  for (const url of next) {
    if (seen.has(url)) return false
    seen.add(url)
    while (i < current.length && current[i] !== url) i += 1
    if (i === current.length) return false
    i += 1
  }
  return true
}

// Compare two stored timestamps as instants (Postgres and the browser may format the same instant differently).
// Both missing counts as equal: most posts written before carefind_20270201 have no updated_at.
export function sameVersion(a, b) {
  if (a == null || b == null) return a == null && b == null
  const ta = new Date(a).getTime()
  const tb = new Date(b).getTime()
  return Number.isFinite(ta) && ta === tb
}

// validatePostEdit(post, changes) ->
//   { ok: true, patch, before, after }   patch: the columns to write; before/after: the changed values, for the audit log
//   { ok: false, status, error }         400 for invalid input
export function validatePostEdit(post, changes, { logger } = {}) {
  if (!post || typeof post !== 'object') return { ok: false, status: 404, error: 'This post no longer exists.' }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    return { ok: false, status: 400, error: 'Send the changes to save.' }
  }
  const forbidden = Object.keys(changes).filter((k) => !POST_EDITABLE_FIELDS.includes(k))
  if (forbidden.length) {
    return { ok: false, status: 400, error: `These fields cannot be changed here: ${forbidden.slice(0, 5).join(', ')}.` }
  }

  const patch = {}
  const before = {}
  const after = {}

  if (Object.prototype.hasOwnProperty.call(changes, 'content')) {
    if (typeof changes.content !== 'string') return { ok: false, status: 400, error: 'The post text must be text.' }
    let content = changes.content.trim()
    if (!content) return { ok: false, status: 400, error: 'A post needs some text. To take it down, remove the post instead.' }
    if (content.length > MAX_POST_CONTENT_CHARS) {
      return { ok: false, status: 400, error: `The post text is too long (at most ${MAX_POST_CONTENT_CHARS.toLocaleString('en')} characters).` }
    }
    if (STRUCTURED_TYPES.has(post.post_type)) {
      const check = validateArticleForPublish(content, { logger: logger || { info() {}, error() {} } })
      if (!check.ok) return { ok: false, status: 400, error: check.error }
      content = check.content
    }
    if (content !== post.content) {
      patch.content = content
      before.content = post.content
      after.content = content
    }
  }

  if (Object.prototype.hasOwnProperty.call(changes, 'image_urls')) {
    const next = changes.image_urls
    if (!Array.isArray(next) || !next.every((u) => typeof u === 'string' && u)) {
      return { ok: false, status: 400, error: 'Images must be a list of the post\'s existing images.' }
    }
    const current = currentImages(post)
    if (!isOrderedSubset(next, current)) {
      return { ok: false, status: 400, error: 'Images can only be removed here, not added, repeated or reordered.' }
    }
    if (next.length !== current.length) {
      patch.image_urls = next
      patch.image_url = next[0] || null
      before.image_urls = current
      after.image_urls = next
    }
  }

  if (!Object.keys(patch).length) return { ok: false, status: 400, error: 'Nothing has changed, so there is nothing to save.' }
  return { ok: true, patch, before, after }
}
