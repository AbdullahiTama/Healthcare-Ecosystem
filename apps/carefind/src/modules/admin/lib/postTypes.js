// The feed's post types as the admin names them. `value` is the stored posts.post_type.
export const POST_TYPES = Object.freeze([
  { value: 'text', label: 'Text' },
  { value: 'article', label: 'Article' },
  { value: 'video', label: 'Video' },
  { value: 'visual', label: 'Image card' },
  { value: 'question', label: 'Question' },
  { value: 'review', label: 'Review' },
  { value: 'premium', label: 'Subscriber article' },
  { value: 'news_repost', label: 'News repost' },
])

export function postTypeLabel(type) {
  return POST_TYPES.find((t) => t.value === type)?.label || (type ? String(type).replace(/_/g, ' ') : 'Post')
}

// "2 images, video" for a list row; empty when the post has no attachments.
export function mediaSummary(post) {
  const parts = []
  const images = (Array.isArray(post?.image_urls) ? post.image_urls.length : 0) || (post?.image_url ? 1 : 0)
  if (images) parts.push(`${images} image${images === 1 ? '' : 's'}`)
  if (post?.video_url) parts.push('video')
  if (post?.audio_url) parts.push('audio')
  return parts.join(', ')
}
