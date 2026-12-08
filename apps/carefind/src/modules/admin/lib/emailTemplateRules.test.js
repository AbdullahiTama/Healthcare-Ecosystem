import { describe, expect, it } from 'vitest'
import { auditSnapshot, isEmailAddress, slugify, validateEmailTemplate, variablesProblem } from './emailTemplateRules.js'

const VALID = { name: ' Welcome ', slug: 'welcome', subject: ' Hello ', html_body: '<p>Hi</p>', variables: [{ name: 'first_name', example: 'Ada' }], category: 'general' }

describe('email template rules', () => {
  it('accepts a valid template, trims text and defaults category and variables', () => {
    const v = validateEmailTemplate(VALID)
    expect(v).toEqual({ ok: true, row: { name: 'Welcome', slug: 'welcome', subject: 'Hello', html_body: '<p>Hi</p>', variables: [{ name: 'first_name', example: 'Ada' }], category: 'general' } })
    const d = validateEmailTemplate({ ...VALID, variables: undefined, category: undefined })
    expect(d.row).toMatchObject({ variables: [], category: 'general' })
  })

  it('names the field that is wrong', () => {
    expect(validateEmailTemplate({ ...VALID, name: '   ' }).field).toBe('name')
    expect(validateEmailTemplate({ ...VALID, name: 'x'.repeat(121) }).field).toBe('name')
    expect(validateEmailTemplate({ ...VALID, slug: '_lead' }).field).toBe('slug')
    expect(validateEmailTemplate({ ...VALID, slug: 'UPPER' }).field).toBe('slug')
    expect(validateEmailTemplate({ ...VALID, slug: 'a'.repeat(81) }).field).toBe('slug')
    expect(validateEmailTemplate({ ...VALID, subject: 7 }).field).toBe('subject')
    expect(validateEmailTemplate({ ...VALID, html_body: 'x'.repeat(200_001) }).field).toBe('html_body')
    expect(validateEmailTemplate({ ...VALID, category: 'other' }).field).toBe('category')
    expect(validateEmailTemplate({ ...VALID, is_active: 'yes' }).field).toBe('is_active')
  })

  it('checks only the fields an update sends, and needs at least one', () => {
    expect(validateEmailTemplate({ is_active: false }, { partial: true })).toEqual({ ok: true, row: { is_active: false } })
    expect(validateEmailTemplate({ id: 'x', created_by: 'y' }, { partial: true })).toMatchObject({ ok: false, error: 'Nothing to change.' })
  })

  it('never passes through fields outside the whitelist', () => {
    const v = validateEmailTemplate({ ...VALID, created_by: 'someone', id: 'x', updated_at: 'now' })
    expect(Object.keys(v.row).sort()).toEqual(['category', 'html_body', 'name', 'slug', 'subject', 'variables'])
  })

  it('validates variables strictly', () => {
    expect(variablesProblem([])).toBeNull()
    expect(variablesProblem({})).toMatch(/list/)
    expect(variablesProblem([{ name: '1bad' }])).toMatch(/name/)
    expect(variablesProblem([{ name: 'a' }, { name: 'a' }])).toMatch(/twice/)
    expect(variablesProblem([{ name: 'a', style: 'x' }])).toMatch(/unknown field "style"/)
    expect(variablesProblem([{ name: 'a', example: 5 }])).toMatch(/text/)
    expect(variablesProblem(Array.from({ length: 51 }, (_, i) => ({ name: `v${i}` })))).toMatch(/at most 50/)
  })

  it('recognises one plain email address', () => {
    expect(isEmailAddress('qa@example.com')).toBe(true)
    for (const bad of ['', 'qa', 'qa@example', 'a@b.c', 'a@b.com,c@d.com', 'a b@c.com', null]) expect(isEmailAddress(bad)).toBe(false)
  })

  it('slugifies names and records only the size of the HTML in audit entries', () => {
    expect(slugify('Order Shipped!')).toBe('order_shipped')
    expect(auditSnapshot({ name: 'A', html_body: '<p>12345</p>', variables: [{ name: 'x' }], created_by: 'z' })).toEqual({ name: 'A', html_body_length: 12, variables: ['x'] })
  })
})
