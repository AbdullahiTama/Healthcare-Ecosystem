import { describe, it, expect, vi, beforeEach } from 'vitest'

const storage = vi.hoisted(() => ({ upload: vi.fn(), getPublicUrl: vi.fn() }))
vi.mock('../config/supabaseClient', () => ({ supabase: { storage: { from: vi.fn(() => storage) } } }))

import { uploadMedia, validateMedia } from './mediaUpload.js'

const file = (type, size, name = 'f') => ({ type, size, name })
const MB = 1024 * 1024

describe('validateMedia', () => {
  it('accepts a supported image within the limit', () => {
    expect(validateMedia(file('image/png', 2 * MB), 'image')).toBeNull()
  })
  it.each([
    [file('image/svg+xml', 1000), 'image', /not supported/],
    [file('application/pdf', 1000), 'image', /not supported/],
    [file('image/jpeg', 11 * MB), 'image', /11\.0 MB/],
    [file('video/mp4', 101 * MB), 'video', /MB/],
    [file('image/png', 0), 'image', /empty/],
    [null, 'image', /Choose a file/],
  ])('refuses %o as %s', (f, kind, message) => {
    expect(validateMedia(f, kind)).toMatch(message)
  })
})

describe('validateMedia for a member story photo (story-images bucket)', () => {
  it.each([
    ['image/heic', 12 * MB],
    ['image/heif', 1 * MB],
    ['image/avif', 1 * MB],
    ['image/jpeg', 25 * MB],
  ])('accepts %s of %d bytes, as the bucket does', (type, size) => {
    expect(validateMedia(file(type, size), 'storyImage')).toBeNull()
  })
  it.each([
    [file('image/jpeg', 25 * MB + 1), /25\.0 MB/],
    [file('image/svg+xml', 1000), /not supported/],
    [file('', 1000), /not supported/],
  ])('refuses %o', (f, message) => {
    expect(validateMedia(f, 'storyImage')).toMatch(message)
  })
})

describe('uploadMedia', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('returns the public URL and never uses the uploaded file name in the path', async () => {
    storage.upload.mockResolvedValue({ error: null })
    storage.getPublicUrl.mockReturnValue({ data: { publicUrl: 'https://x/storage/v1/object/public/story-images/story-1.png' } })
    const url = await uploadMedia('story-images', file('image/png', 1000, '../../evil.html'), 'image', 'story')
    expect(url).toMatch(/story-images/)
    const [path, , opts] = storage.upload.mock.calls[0]
    expect(path).toMatch(/^story-[\w-]+\.png$/)
    expect(path).not.toContain('evil')
    expect(opts).toMatchObject({ contentType: 'image/png', upsert: false })
  })

  it('throws, so nothing is saved, when the upload fails', async () => {
    storage.upload.mockResolvedValue({ error: { message: 'Bucket quota exceeded' } })
    await expect(uploadMedia('promo-images', file('image/jpeg', 1000), 'image', 'promo')).rejects.toThrow(/nothing was saved/)
  })

  it('refuses an invalid file before contacting storage', async () => {
    await expect(uploadMedia('promo-images', file('text/html', 1000), 'image', 'promo')).rejects.toThrow(/not supported/)
    expect(storage.upload).not.toHaveBeenCalled()
  })
})
