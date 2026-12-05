import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const toastShow = vi.hoisted(() => vi.fn())

const mockSupabase = vi.hoisted(() => {
  const ctrl = { wallet: { user_id: 'sender1', balance: 50 }, rpcResult: { data: 'ok', error: null } }
  const query = () => {
    const q = {}
    q.select = vi.fn(() => q)
    q.eq = vi.fn(() => q)
    q.order = vi.fn(() => q)
    q.limit = vi.fn(() => q)
    q.single = vi.fn(() => q)
    q.maybeSingle = vi.fn(() => q)
    q.insert = vi.fn(() => q)
    q.update = vi.fn(() => q)
    q.delete = vi.fn(() => q)
    q.then = (resolve) => resolve({ data: ctrl.wallet, error: null })
    return q
  }
  return {
    ctrl,
    from: vi.fn(() => query()),
    rpc: vi.fn(() => Promise.resolve(ctrl.rpcResult)),
  }
})

vi.mock('../../config/supabaseClient', () => ({ supabase: mockSupabase }))
vi.mock('../../providers/AuthContext', () => ({ useAuth: () => ({ user: { id: 'sender1', email: 'a@b.c' } }) }))
vi.mock('../../services/notify.js', () => ({ notify: vi.fn() }))
vi.mock('../../components/ui', () => ({
  Toast: () => null,
  useToast: () => ({ msg: null, type: null, actionLabel: null, onAction: null, show: toastShow }),
}))

const supabase = (await import('../../config/supabaseClient')).supabase
const notify = (await import('../../services/notify.js')).notify

import GiftPanel from './GiftPanel.jsx'

function renderPanel({ postId = 'post1', recipientId = 'recipient1' } = {}) {
  return render(
    <MemoryRouter>
      <GiftPanel postId={postId} recipientId={recipientId} onClose={vi.fn()} />
    </MemoryRouter>
  )
}

describe('GiftPanel (Feature 7 — gifting)', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    mockSupabase.ctrl.wallet = { user_id: 'sender1', balance: 50 }
    mockSupabase.ctrl.rpcResult = { data: 'ok', error: null }
    notify.mockClear()
    supabase.rpc.mockClear()
    toastShow.mockClear()
  })

  it('sends the selected gift via the send_gift RPC with the correct args', async () => {
    renderPanel()
    const send = await screen.findByRole('button', { name: /send .*pill/i })
    fireEvent.click(send)
    await waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith('send_gift', {
        p_recipient: 'recipient1',
        p_coins: 1,
        p_gift_type: 'Pill',
        p_gift_emoji: '💊',
        p_post_id: 'post1',
      })
    })
  })

  it('notifies the recipient after a successful gift', async () => {
    renderPanel()
    const send = await screen.findByRole('button', { name: /send .*pill/i })
    fireEvent.click(send)
    await waitFor(() => {
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        recipientId: 'recipient1',
        actorId: 'sender1',
        type: 'gift',
        postId: 'post1',
      }))
    })
  })

  it('does not notify when the gift fails', async () => {
    mockSupabase.ctrl.rpcResult = { data: null, error: { message: 'function not found' } }
    renderPanel()
    const send = await screen.findByRole('button', { name: /send .*pill/i })
    fireEvent.click(send)
    await new Promise((r) => setTimeout(r, 50))
    expect(notify).not.toHaveBeenCalled()
  })

  it.each([
    ['recipient_not_found', /can no longer receive gifts/i],
    ['invalid_coins', /at least one carecoin/i],
    ['self', /cannot send a gift to yourself/i],
    ['insufficient', /not enough carecoins\. top up/i],
  ])('explains the server refusing a gift (%s) in plain words, not a code', async (code, message) => {
    mockSupabase.ctrl.rpcResult = { data: code, error: null }
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: /send .*pill/i }))
    await waitFor(() => expect(toastShow).toHaveBeenCalled())
    const [shown] = toastShow.mock.calls.at(-1)
    expect(shown).toMatch(message)
    expect(shown).not.toMatch(new RegExp(`could not send gift: ${code}`, 'i')) // never the raw machine code
    expect(notify).not.toHaveBeenCalled()
  })

  it('blocks sending when the wallet cannot cover the gift', async () => {
    mockSupabase.ctrl.wallet = { user_id: 'sender1', balance: 0 }
    renderPanel()
    const blocked = await screen.findByRole('button', { name: /not enough carecoins/i })
    expect(blocked.disabled).toBe(true)
    fireEvent.click(blocked)
    expect(supabase.rpc).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })
})

// A gift on a News story (Phase 4, send_gift p_news_id): the reader picks a writer, the lead writer by default.
describe('GiftPanel on a News story', () => {
  const writers = [
    { id: 'lead1', name: 'Dr Ada', role: 'lead' },
    { id: 'co1', name: 'Daniel Okafor', role: 'coauthor' },
    { id: 'sender1', name: 'Me Myself', role: 'coauthor' },
  ]
  const onSent = vi.fn()
  function renderStory(recipients = writers) {
    return render(
      <MemoryRouter>
        <GiftPanel newsId="news1" recipients={recipients} onClose={vi.fn()} onSent={onSent} />
      </MemoryRouter>
    )
  }
  afterEach(() => cleanup())
  beforeEach(() => {
    mockSupabase.ctrl.wallet = { user_id: 'sender1', balance: 50 }
    mockSupabase.ctrl.rpcResult = { data: 'ok', error: null }
    notify.mockClear()
    supabase.rpc.mockClear()
    toastShow.mockClear()
    onSent.mockClear()
  })

  it('offers the writers except the reader, lead writer chosen; sends to the chosen one with the story id', async () => {
    renderStory()
    const group = screen.getByRole('group', { name: 'Send the gift to' })
    const choices = [...group.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])
    expect(choices).toEqual([['Dr AdaLead writer', 'true'], ['Daniel OkaforCo-author', 'false']])
    fireEvent.click(screen.getByRole('button', { name: /Daniel Okafor/ }))
    fireEvent.click(await screen.findByRole('button', { name: /send .*pill/i }))
    await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('send_gift', {
      p_recipient: 'co1', p_coins: 1, p_gift_type: 'Pill', p_gift_emoji: '💊', p_post_id: null, p_news_id: 'news1',
    }))
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'co1', link: '/news/news1', postId: undefined }))
    expect(onSent).toHaveBeenCalledWith({ recipientId: 'co1', coins: 1 })
  })

  it.each([
    ['not_an_author', /go to its writers/i],
    ['news_not_found', /no longer published/i],
    ['invalid_target', /could not be linked to the story/i],
  ])('explains the refusal %s in plain words, and nothing is reported as sent', async (code, message) => {
    mockSupabase.ctrl.rpcResult = { data: code, error: null }
    renderStory()
    fireEvent.click(await screen.findByRole('button', { name: /send .*pill/i }))
    await waitFor(() => expect(toastShow).toHaveBeenCalled())
    expect(toastShow.mock.calls.at(-1)[0]).toMatch(message)
    expect(onSent).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('a writer alone on their own story cannot send a gift to themselves', async () => {
    renderStory([{ id: 'sender1', name: 'Me Myself', role: 'lead' }])
    expect(screen.getByText('You are the only writer on this story.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /send .*pill/i })).toBeDisabled()
  })

  it('gifts elsewhere do not send a story id (the call is unchanged for feed posts and live shows)', async () => {
    render(<MemoryRouter><GiftPanel postId="post1" recipientId="r1" onClose={vi.fn()} /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: /send .*pill/i }))
    await waitFor(() => expect(supabase.rpc).toHaveBeenCalled())
    expect(supabase.rpc.mock.calls[0][1]).not.toHaveProperty('p_news_id')
  })
})
