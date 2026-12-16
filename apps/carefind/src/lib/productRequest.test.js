// The shared validation for "Request this product" (Part E).
import { describe, it, expect } from 'vitest'
import { validateProductRequest, normalizePhone, sniffImageType } from './productRequest.js'

describe('normalizePhone', () => {
  it.each([
    ['0803 123 4567', '08031234567'],
    ['+234 (803) 123-4567', '+2348031234567'],
    ['', ''],
    [undefined, ''],
    ['12345', null],
    ['0803abc4567', null],
    ['+1234567890123456', null],
  ])('%j -> %j', (input, out) => expect(normalizePhone(input)).toBe(out))
})

describe('validateProductRequest', () => {
  const ok = { productName: ' Augmentin 625mg ', requesterName: ' Ada ', phone: '08031234567' }

  it('accepts and tidies a valid request', () => {
    const { errors, values } = validateProductRequest({ ...ok, email: ' Ada@Example.com ', details: ' ', location: 'Yaba' })
    expect(errors).toEqual({})
    expect(values).toEqual({ productName: 'Augmentin 625mg', details: null, searchQuery: null, requesterName: 'Ada', phone: '08031234567', email: 'ada@example.com', location: 'Yaba' })
  })

  it('needs a phone or an email, not both', () => {
    expect(validateProductRequest({ ...ok, phone: '', email: 'ada@example.com' }).errors).toEqual({})
    expect(validateProductRequest({ ...ok, phone: '' }).errors.phone).toMatch(/phone number or an email/)
  })

  it.each([
    [{ productName: 'x' }, 'productName'],
    [{ productName: 'x'.repeat(121) }, 'productName'],
    [{ requesterName: '' }, 'requesterName'],
    [{ phone: '123' }, 'phone'],
    [{ email: 'ada@' }, 'email'],
    [{ details: 'x'.repeat(1001) }, 'details'],
    [{ location: 'x'.repeat(121) }, 'location'],
  ])('%j is refused on %s', (patch, field) => {
    expect(Object.keys(validateProductRequest({ ...ok, ...patch }).errors)).toEqual([field])
  })

  it('cuts a long search query instead of refusing the request', () => {
    expect(validateProductRequest({ ...ok, searchQuery: 'q'.repeat(300) }).values.searchQuery).toHaveLength(200)
  })

  it('ignores values that are not text', () => {
    expect(validateProductRequest({ productName: { x: 1 }, requesterName: ['Ada'], phone: 8031234567 }).errors).toMatchObject({ productName: expect.any(String), requesterName: expect.any(String) })
  })
})

describe('sniffImageType', () => {
  const pad = (head) => Uint8Array.from([...head, ...new Array(12).fill(0)])
  it('reads JPEG, PNG and WebP from their first bytes, and nothing else', () => {
    expect(sniffImageType(pad([0xff, 0xd8, 0xff]))).toBe('image/jpeg')
    expect(sniffImageType(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffImageType(Uint8Array.from([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]))).toBe('image/webp')
    expect(sniffImageType(pad([...Buffer.from('GIF89a')]))).toBeNull()
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8]))).toBeNull()
  })
})
