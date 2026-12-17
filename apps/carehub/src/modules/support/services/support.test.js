import { describe, it, expect } from 'vitest'
import { validateNewConversation, availabilityText, statusMeta, readableError, isAgentOnline, liveStatusText, chatSubject, awaitingReplyCount, CHAT_SUBJECT_MAX } from './support.js'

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

  it('says an agent is online only when the database reports one', () => {
    expect(isAgentOnline({ agent_online: true })).toBe(true)
    for (const info of [null, {}, { agent_online: false }, { agent_online: 'true' }]) expect(isAgentOnline(info)).toBe(false)
    expect(liveStatusText({ agent_online: true }).title).toBe('A support agent is online')
    const off = liveStatusText({ agent_online: false, response_target_hours: 8, working_hours_text: 'Mon–Fri, 8am–6pm WAT' })
    expect(off.title).toBe('No agents online right now')
    expect(off.detail).toMatch(/Leave a message\. We usually reply within 8 working hours \(Mon–Fri, 8am–6pm WAT\)/)
    expect(liveStatusText({}).detail).toMatch(/as soon as we can/)
    for (const t of [liveStatusText({ agent_online: true }), off]) expect(`${t.title} ${t.detail}`).not.toMatch(/24\/7|round the clock|always/i)
  })

  it('derives a chat subject from the first line of the message', () => {
    expect(chatSubject('My card was charged twice\nIt happened on Monday')).toBe('My card was charged twice')
    expect(chatSubject('  hi ')).toBe('Live chat')
    expect(chatSubject('')).toBe('Live chat')
    expect(chatSubject('a   b\tc')).toBe('a b c')
    const long = chatSubject('x'.repeat(200))
    expect(long.length).toBe(CHAT_SUBJECT_MAX)
    expect(long.endsWith('…')).toBe(true)
  })

  it('counts conversations waiting for the customer', () => {
    expect(awaitingReplyCount([{ status: 'awaiting_customer' }, { status: 'open' }, { status: 'awaiting_customer' }])).toBe(2)
    expect(awaitingReplyCount(null)).toBe(0)
  })
})
