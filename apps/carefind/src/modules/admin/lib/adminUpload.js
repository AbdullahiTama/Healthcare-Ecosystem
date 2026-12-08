// Uploads from the admin panel to CareFind's public media buckets.
//
// validateMedia() checks a file before anything is sent, and uploadMedia() throws when the upload fails. The old panel
// ignored a failed upload and saved the story, promotion or trailer without its media, telling the admin it worked.
// Callers stop at the first failure and say so. The limits match supabase/migrations/
// carefind_20270309_media_bucket_upload_hardening.sql, so a file the panel accepts is one the bucket will accept.
import { supabase } from '../../../config/supabaseClient'

const MB = 1024 * 1024

export const MEDIA_RULES = {
  image: { types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], maxBytes: 10 * MB, describe: 'a JPG, PNG, WebP or GIF image up to 10 MB' },
  video: { types: ['video/mp4', 'video/webm', 'video/quicktime'], maxBytes: 100 * MB, describe: 'an MP4, WebM or MOV video up to 100 MB' },
  audio: { types: ['audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/ogg', 'audio/wav', 'audio/x-m4a'], maxBytes: 25 * MB, describe: 'an MP3, M4A, WebM, OGG or WAV audio file up to 25 MB' },
}

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav' }

// -> null when the file is acceptable, otherwise a sentence saying what is wrong.
export function validateMedia(file, kind) {
  const rule = MEDIA_RULES[kind]
  if (!rule) throw new Error(`Unknown media kind: ${kind}`)
  if (!file) return 'Choose a file.'
  if (!rule.types.includes(file.type)) return `That file is not supported. Choose ${rule.describe}.`
  if (file.size > rule.maxBytes) return `That file is ${(file.size / MB).toFixed(1)} MB. Choose ${rule.describe}.`
  if (file.size === 0) return 'That file is empty.'
  return null
}

// Uploads `file` to `bucket` under `prefix` and returns its public URL. Throws an Error with a readable message.
// The object name comes from the type and a random id, never from the uploaded file's name.
export async function uploadMedia(bucket, file, kind, prefix) {
  const problem = validateMedia(file, kind)
  if (problem) throw new Error(problem)
  const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const path = `${prefix}-${id}.${EXTENSIONS[file.type] || 'bin'}`
  const { error } = await supabase.storage.from(bucket).upload(path, file, { contentType: file.type, upsert: false })
  if (error) {
    console.error(`[admin] upload to ${bucket} failed:`, error.message)
    throw new Error('The file could not be uploaded, so nothing was saved. Check your connection and try again.')
  }
  const { data } = supabase.storage.from(bucket).getPublicUrl(path)
  if (!data?.publicUrl) throw new Error('The file was uploaded but its address could not be read, so nothing was saved.')
  return data.publicUrl
}
