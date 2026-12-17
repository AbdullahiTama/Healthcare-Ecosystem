import { describe, it, expect } from 'vitest'
import { validateNewConversation, availabilityText, statusMeta, readableError, isAgentOnline, liveStatusText, chatSubject, awaitingReplyCount, CHAT_SUBJECT_MAX, connectionState, agentEventLines, CONNECT_PATIENCE_MS } from './support.js'
import { checkFiles, displayName, formatBytes, FILE_MAX_BYTES, FILES_PER_MESSAGE } from './attachments.js'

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

// carehub_20270406
describe('connection to an agent', () => {
  const T = (extra) => ({ status: 'open', agent: null, queue_position: 1, agent_online: true, ...extra })
  it('connecting, with the place in the queue, then busy after a while', () => {
    expect(connectionState(T({}))).toMatchObject({ kind: 'connecting', title: 'Connecting you to an agent…', detail: 'You are next in the queue.' })
    expect(connectionState(T({ queue_position: 3 })).detail).toBe("You're number 3 in the queue.")
    const busy = connectionState(T({ queue_position: 3 }), { waitingMs: CONNECT_PATIENCE_MS })
    expect(busy.kind).toBe('busy')
    expect(busy.detail).toMatch(/we will email you/)
  })
  it('connected or away only with a named agent from the database', () => {
    expect(connectionState(T({ agent: { name: 'Ada', online: true }, queue_position: null }))).toMatchObject({ kind: 'connected', title: "You're chatting with Ada" })
    expect(connectionState(T({ agent: { name: 'Ada', online: false }, queue_position: null }))).toMatchObject({ kind: 'away' })
  })
  it('offline says so, with the published reply time; nothing for finished chats or an older database', () => {
    const off = connectionState(T({ agent_online: false }), { info: { response_target_hours: 1, working_hours_text: 'Mon–Fri' } })
    expect(off).toMatchObject({ kind: 'offline', title: 'No agents are online right now' })
    expect(off.detail).toContain('within 1 working hour (Mon–Fri)')
    expect(off.detail).not.toMatch(/24\/7|always/i)
    expect(connectionState(T({ status: 'resolved' }))).toBeNull()
    expect(connectionState({ status: 'open' })).toBeNull()
    expect(connectionState(T({ status: 'awaiting_customer', queue_position: null }))).toBeNull()
  })
  it('turns agent events into lines', () => {
    expect(agentEventLines([{ at: 'a', joined: 'Ada' }, { at: 'b', left: 'Ada' }, { at: 'c', left: 'Ada', joined: 'Bo' }, { at: 'd' }]).map((l) => l.text))
      .toEqual(['Ada joined the chat', 'Ada left the chat', 'Ada handed the chat to Bo'])
    expect(agentEventLines(undefined)).toEqual([])
  })
})

describe('file checks', () => {
  const f = (name, type, size = 10) => ({ name, type, size })
  it('accepts pictures and PDFs only, never empty, at most five', () => {
    expect(checkFiles([f('a.png', 'image/png'), f('b.pdf', 'application/pdf')]).accepted).toHaveLength(2)
    expect(checkFiles([f('x.svg', 'image/svg+xml')]).error).toMatch(/only pictures/)
    expect(checkFiles([f('x.html', 'text/html')]).accepted).toHaveLength(0)
    expect(checkFiles([f('e.png', 'image/png', 0)]).error).toMatch(/empty/)
    const six = Array.from({ length: 6 }, (_, i) => f(`${i}.png`, 'image/png'))
    const r = checkFiles(six)
    expect(r.accepted).toHaveLength(FILES_PER_MESSAGE)
    expect(r.error).toMatch(/up to 5/)
    expect(checkFiles([f('a.png', 'image/png')], six.slice(0, 5)).accepted).toHaveLength(0)
  })
  it('a large PDF or GIF is refused; a large photo is allowed through to be shrunk', () => {
    expect(checkFiles([f('big.pdf', 'application/pdf', FILE_MAX_BYTES + 1)]).error).toMatch(/larger than 10.0 MB/)
    expect(checkFiles([f('big.gif', 'image/gif', FILE_MAX_BYTES + 1)]).accepted).toHaveLength(0)
    expect(checkFiles([f('big.jpg', 'image/jpeg', FILE_MAX_BYTES + 1)]).accepted).toHaveLength(1)
  })
  it('shows safe names and readable sizes', () => {
    expect(displayName('../../etc/pass\u0000wd')).toBe('.._.._etc_pass_wd')
    expect(displayName('')).toBe('file')
    expect(formatBytes(900)).toBe('900 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB')
  })
})
