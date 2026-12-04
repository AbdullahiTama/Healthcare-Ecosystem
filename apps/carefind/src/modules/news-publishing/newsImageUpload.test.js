import { describe, it, expect, vi } from 'vitest'
import { uploadNewsImage, uploadNewsImageFile, checkPickedNewsImage, NewsImageError, NEWS_IMAGE_MAX_BYTES } from './newsImageUpload.js'

vi.mock('../../config/supabaseClient', () => ({ supabase: {} }))

const USER = '10000000-0000-4000-8000-000000000001'

function recordingClient({ uploadError = null } = {}) {
  const calls = []
  const client = {
    storage: {
      from: (bucket) => ({
        upload: async (path, body, options) => { calls.push({ bucket, path, body, options }); return { error: uploadError } },
        getPublicUrl: (path) => ({ data: { publicUrl: `https://cdn.test/${bucket}/${path}` } }),
      }),
    },
  }
  return { client, calls }
}
const blob = (type, size = 1000) => ({ type, size, name: 'x' })
const resizeTo = (out) => vi.fn(async () => out)

describe('checkPickedNewsImage', () => {
  it('accepts any image and refuses anything else', () => {
    expect(checkPickedNewsImage(blob('image/jpeg'))).toBeNull()
    expect(checkPickedNewsImage(blob('image/heic'))).toBeNull() // decided after resizing
    expect(checkPickedNewsImage(blob('text/html'))).toMatch(/image file/)
    expect(checkPickedNewsImage(blob(''))).toMatch(/image file/)
    expect(checkPickedNewsImage(null)).toMatch(/Choose an image/)
  })
})

describe('uploadNewsImage', () => {
  it("uploads the resized JPEG into the writer's own folder with its content type and returns the public URL", async () => {
    const { client, calls } = recordingClient()
    const resized = blob('image/jpeg', 300_000)
    const resize = resizeTo(resized)
    const url = await uploadNewsImage(blob('image/png', 7_000_000), USER, { client, resize })

    expect(resize).toHaveBeenCalledWith(expect.anything(), 1600, 0.85)
    expect(calls).toHaveLength(1)
    expect(calls[0].bucket).toBe('news-images')
    expect(calls[0].path).toMatch(new RegExp(`^${USER}/\\d+-[a-z0-9]+\\.jpg$`))
    expect(calls[0].body).toBe(resized)
    expect(calls[0].options).toEqual({ contentType: 'image/jpeg', upsert: false })
    expect(url).toBe(`https://cdn.test/news-images/${calls[0].path}`)
  })

  it('refuses a file the browser could not convert (e.g. HEIC) before sending anything', async () => {
    const { client, calls } = recordingClient()
    const heic = blob('image/heic', 2_000_000)
    await expect(uploadNewsImage(heic, USER, { client, resize: resizeTo(heic) })).rejects.toThrow(NewsImageError)
    await expect(uploadNewsImage(heic, USER, { client, resize: resizeTo(heic) })).rejects.toThrow(/JPG, PNG or WebP/)
    expect(calls).toEqual([])
  })

  it('refuses an image still over 5 MB after resizing', async () => {
    const { client, calls } = recordingClient()
    const big = blob('image/jpeg', NEWS_IMAGE_MAX_BYTES + 1)
    await expect(uploadNewsImage(big, USER, { client, resize: resizeTo(big) })).rejects.toThrow(/larger than 5 MB/)
    expect(calls).toEqual([])
  })

  it('accepts exactly 5 MB', async () => {
    const { client, calls } = recordingClient()
    const edge = blob('image/webp', NEWS_IMAGE_MAX_BYTES)
    await uploadNewsImage(edge, USER, { client, resize: resizeTo(edge) })
    expect(calls[0].path).toMatch(/\.webp$/)
  })

  it('refuses non-images and signed-out writers', async () => {
    const { client, calls } = recordingClient()
    await expect(uploadNewsImage(blob('image/svg+xml'), USER, { client, resize: resizeTo(blob('image/svg+xml')) })).rejects.toThrow(NewsImageError)
    await expect(uploadNewsImage(blob('text/html'), USER, { client })).rejects.toThrow(/image file/)
    await expect(uploadNewsImage(blob('image/jpeg'), null, { client })).rejects.toThrow(/sign in/)
    expect(calls).toEqual([])
  })

  it('passes a storage refusal through as a non-writer error', async () => {
    const refusal = new Error('new row violates row-level security policy')
    const { client } = recordingClient({ uploadError: refusal })
    const err = await uploadNewsImage(blob('image/jpeg'), USER, { client, resize: resizeTo(blob('image/jpeg')) }).catch((e) => e)
    expect(err).toBe(refusal)
    expect(err).not.toBeInstanceOf(NewsImageError)
  })
})

describe('uploadNewsImageFile (inline images)', () => {
  it('returns the storage path in the writer’s folder, the public URL and the measured size', async () => {
    const { client, calls } = recordingClient()
    const out = await uploadNewsImageFile(blob('image/png'), USER, { client, resize: resizeTo(blob('image/jpeg')), measure: async () => ({ width: 1600, height: 900 }) })
    expect(out.path).toMatch(new RegExp(`^${USER}/\\d{13}-[a-z0-9]+\\.jpg$`))
    expect(out).toMatchObject({ url: `https://cdn.test/news-images/${out.path}`, width: 1600, height: 900 })
    expect(calls[0].path).toBe(out.path)
  })

  it('leaves the size out when it cannot be measured', async () => {
    const { client } = recordingClient()
    const out = await uploadNewsImageFile(blob('image/jpeg'), USER, { client, resize: resizeTo(blob('image/jpeg')), measure: async () => null })
    expect(out).not.toHaveProperty('width')
  })
})
