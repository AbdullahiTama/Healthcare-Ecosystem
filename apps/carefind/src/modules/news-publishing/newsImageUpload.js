// Uploads an image for a News article: the hero image (public URL) and inline images (storage path, size).
//
// The rules match the news-images bucket (supabase/migrations/carefind_20270301_news_images_upload_guard.sql,
// CODE_AUDIT A72): signed-in writers only, into their own `<uid>/` folder, JPEG / PNG / WebP, 5 MB at most. The
// bucket enforces them; checking here as well lets the writer see a clear reason before anything is sent.
//
// Every image is resized in the browser to JPEG (longest side 1600 px), as the feed does, so a phone photo of
// 5–10 MB becomes a fast upload. When the browser cannot decode the file (HEIC in most browsers, a corrupt file)
// resizeImage returns the original, and the type check below refuses it with a message the writer can act on.
import { supabase } from '../../config/supabaseClient'
import { resizeImage } from '../../utils/imageResize.js'

export const NEWS_IMAGES_BUCKET = 'news-images'
export const NEWS_IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const NEWS_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_EDGE = 1600
const QUALITY = 0.85

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

// A refusal the writer can fix: shown as is.
export class NewsImageError extends Error {}

// Checks a file the writer has just picked. Returns an error message, or null when it can go ahead.
// Size is checked after resizing (in uploadNewsImage), because a large photo usually shrinks well below the limit.
export function checkPickedNewsImage(file) {
  if (!file) return 'Choose an image.'
  if (!file.type || !file.type.startsWith('image/')) return 'Choose an image file (JPG, PNG or WebP).'
  return null
}

function objectPath(userId, type) {
  const rand = Math.random().toString(36).slice(2, 8)
  return `${userId}/${Date.now()}-${rand}.${EXT[type]}`
}

// Width and height of the prepared image, for the image block (lets the page reserve space while it loads).
// Null when the browser cannot tell; the block is valid without them.
async function measureImage(blob) {
  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob)
      const size = { width: bitmap.width, height: bitmap.height }
      bitmap.close?.()
      return size.width > 0 && size.height > 0 ? size : null
    }
  } catch {
    // unknown size is fine
  }
  return null
}

// Resizes, checks and uploads. Returns { path, url, width, height }. Throws NewsImageError for a file the writer can
// replace, and the storage error otherwise (network, refusal).
export async function uploadNewsImageFile(file, userId, { client = supabase, resize = resizeImage, measure = measureImage } = {}) {
  if (!userId) throw new NewsImageError('Please sign in to add images.')
  const picked = checkPickedNewsImage(file)
  if (picked) throw new NewsImageError(picked)

  const prepared = await resize(file, MAX_EDGE, QUALITY)
  const type = prepared?.type
  if (!NEWS_IMAGE_TYPES.includes(type)) {
    throw new NewsImageError("This image type can't be used. Choose a JPG, PNG or WebP image.")
  }
  if (prepared.size > NEWS_IMAGE_MAX_BYTES) {
    throw new NewsImageError('This image is larger than 5 MB. Choose a smaller image.')
  }

  const path = objectPath(userId, type)
  const bucket = client.storage.from(NEWS_IMAGES_BUCKET)
  const { error } = await bucket.upload(path, prepared, { contentType: type, upsert: false })
  if (error) throw error
  const { data } = bucket.getPublicUrl(path)
  const size = await measure(prepared)
  return { path, url: data.publicUrl, ...(size ? { width: size.width, height: size.height } : {}) }
}

// The hero image: the public URL only.
export async function uploadNewsImage(file, userId, options) {
  return (await uploadNewsImageFile(file, userId, options)).url
}
