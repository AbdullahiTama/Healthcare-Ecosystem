import { describe, it, expect } from 'vitest'
import { validateNewConversation, availabilityText, statusMeta, readableError } from './support.js'

describe('support presentation rules', () => {
  it('validates a new conversation', () => {
    expect(validateNewConversation({})).toMatchObject({ category: expect.any(String), subject: expect.any(String), message: expect.any(String) })
    expect(validateNewConversation({ category: 'payments', subject: 'Charged twice', message: 'x'.repeat(5001) }).message).toMatch(/5000/)
    expect(validateNewConversation({ category: 'payments', subject: 'Charged twice', message: 'Help' })).toEqual({})
  })

  it('never claims round-the-clock live agents', () => {
    const text = availabilityText({ working_hours_text: 'Mon–Fri, 8am–6pm WAT', response_target_hours: 8 })
    expect(text).toMatch(/any time/)
    expect(text).toMatch(/Mon–Fri, 8am–6pm WAT/)
    expect(text).toMatch(/within 8 working hours/)
    expect(text).not.toMatch(/24\/7|online now|live agent|available now/i)
    expect(availabilityText(null)).toMatch(/working hours/)
  })

  it('labels statuses for staff and customers', () => {
    expect(statusMeta('awaiting_customer')).toMatchObject({ label: 'Awaiting customer', customer: 'Waiting for your reply' })
    expect(statusMeta('weird').label).toBe('weird')
  })

  it('reads database errors', () => {
    expect(readableError(new Error('Supabase error (400): This conversation is closed.'))).toBe('This conversation is closed.')
  })
})
