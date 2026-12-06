import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../config/supabaseClient'
import { subscriptionRepository } from './repositories'
import { useAuth } from '../../providers/AuthContext'
import { notify } from '../../services/notify.js'
import { theme } from '../../styles/theme'
import { Toast, useToast } from '../../components/ui'

// The server decides whether a gift is allowed; these are its refusals in words a person can act on.
const GIFT_REFUSALS = {
  insufficient: 'Not enough CareCoins. Top up your wallet first.',
  self: 'You cannot send a gift to yourself.',
  invalid_coins: 'Choose a gift of at least one CareCoin.',
  recipient_not_found: 'This person can no longer receive gifts.',
  unauthorized: 'Please log in again to send a gift.',
  // A gift on a News story (send_gift p_news_id, carefind_20270305_news_engagement.sql).
  not_an_author: 'Gifts on a story go to its writers. Choose one of them.',
  news_not_found: 'This story is no longer published, so it cannot receive gifts.',
  invalid_target: 'This gift could not be linked to the story. Please try again.',
  // A gift in a live show (send_gift p_live_show_id, carefind_20270307_live_show_gifts.sql).
  show_not_found: 'This show is no longer available, so it cannot receive gifts.',
  not_a_host: 'Gifts in a show go to its host or guest. Choose one of them.',
}
const ROLE_LABEL = { lead: 'Lead writer', coauthor: 'Co-author', host: 'Host', guest: 'Guest' }
function giftFailureMessage(result, error) {
  // PGRST202: the database has no send_gift taking these arguments yet (a gift in a live show before
  // carefind_20270307_live_show_gifts is applied). No coins moved.
  if (error?.code === 'PGRST202') return 'Gifts here are not available yet. No coins were taken; please try again later.'
  return GIFT_REFUSALS[result] || 'Could not send gift: ' + (error?.message || result)
}


const GIFTS = [
  { emoji: '💊', name: 'Pill', coins: 1 },
  { emoji: '⭐', name: 'Star', coins: 5 },
  { emoji: '❤️', name: 'Heart', coins: 10 },
  { emoji: '🏆', name: 'Trophy', coins: 20 },
  { emoji: '🦁', name: 'Lion', coins: 100 },
  { emoji: '💎', name: 'Diamond', coins: 200 },
  { emoji: '🚀', name: 'Rocket', coins: 500 },
  { emoji: '👑', name: 'Crown', coins: 1000 },
]

function GiftAnimation({ gift, onDone }) {
  useEffect(() => {
    const timer = setTimeout(onDone, 2200)
    return () => clearTimeout(timer)
  }, [])

  return (
    <div style={{
      position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
      pointerEvents: 'none', zIndex: 9999, overflow: 'hidden',
    }}>
      <div style={{
        position: 'absolute', left: '50%', top: '40%',
        transform: 'translateX(-50%)',
        animation: 'giftBurst 2.2s ease-out forwards',
        fontSize: 80, filter: 'drop-shadow(0 0 20px rgba(255,200,0,0.8))',
      }}>
        {gift.emoji}
      </div>
      <div style={{
        position: 'absolute', bottom: '35%', left: '50%',
        transform: 'translateX(-50%)',
        background: 'rgba(0,0,0,0.75)', color: '#fff',
        borderRadius: 20, padding: '8px 18px', fontSize: 14, fontWeight: 800,
        whiteSpace: 'nowrap', animation: 'labelPop 2.2s ease-out forwards',
      }}>
        {gift.emoji} {gift.name} sent! 🎉
      </div>
      <style>{`
        @keyframes giftBurst {
          0% { transform: translateX(-50%) scale(0.2) translateY(60px); opacity: 0; }
          20% { transform: translateX(-50%) scale(1.4) translateY(-10px); opacity: 1; }
          50% { transform: translateX(-50%) scale(1.1) translateY(-40px); opacity: 1; }
          100% { transform: translateX(-50%) scale(0.8) translateY(-180px); opacity: 0; }
        }
        @keyframes labelPop {
          0% { opacity: 0; }
          30% { opacity: 1; }
          80% { opacity: 1; }
          100% { opacity: 0; }
        }
      `}</style>
    </div>
  )
}

// Feed posts and people pass `postId` and `recipientId`. A News story passes `newsId` and `recipients` (its lead
// writer first, then its co-authors: [{ id, name, role }]); a live show passes `liveShowId` and `recipients` (host,
// then guest: role 'host' | 'guest'). The sender picks who receives the gift, the first by default, and the database
// checks that the person is credited on that published story, or presents that show. `onSent` is told after a gift
// went through.
function GiftPanel({ postId, recipientId, newsId, liveShowId, recipients, onClose, onSent }) {
  const { user } = useAuth()
  // A story or a show has people to choose from (writers; host and guest); the sender is never one of the choices.
  const choosing = !!(newsId || liveShowId)
  const choices = choosing ? (recipients || []).filter((r) => r?.id && r.id !== user?.id) : []
  const [chosenId, setChosenId] = useState(choices[0]?.id || null)
  const target = choosing ? chosenId : recipientId
  const [wallet, setWallet] = useState(null)
  const [selected, setSelected] = useState(GIFTS[0])
  const [sending, setSending] = useState(false)
  const [animation, setAnimation] = useState(null)
  const { msg: toastMsg, type: toastType, actionLabel: toastActionLabel, onAction: toastOnAction, show: showToast } = useToast()

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    async function loadWallet() {
      if (!user) return
      let balance = await subscriptionRepository.getWalletBalance(user.id)
      if (balance === 0) {
        await subscriptionRepository.ensureWallet(user.id)
        balance = 0
      }
      setWallet({ balance })
    }
    loadWallet()
  }, [user?.id])

  async function sendGift() {
    if (!user || sending) return
    if ((wallet?.balance || 0) < selected.coins) {
      showToast('Not enough CareCoins. Top up your wallet first.', { type: 'warning' })
      return
    }
    if (!target) {
      showToast(newsId ? 'There is no one on this story who can receive a gift.' : liveShowId ? 'There is no one in this show who can receive a gift.' : 'This person can no longer receive gifts.', { type: 'warning' })
      return
    }
    setSending(true)

    // p_news_id and p_live_show_id are sent only for a story or a show, so other callers keep the exact call they
    // made before those existed. A show's id is never sent as a post (A86: gifts.post_id points at posts).
    const args = {
      p_recipient: target,
      p_coins: selected.coins,
      p_gift_type: selected.name,
      p_gift_emoji: selected.emoji,
      p_post_id: choosing ? null : postId,
    }
    if (newsId) args.p_news_id = newsId
    else if (liveShowId) args.p_live_show_id = liveShowId
    const { data: result, error } = await supabase.rpc('send_gift', args)

    if (error || result !== 'ok') {
      showToast(giftFailureMessage(result, error), { type: result === 'insufficient' ? 'warning' : 'error' })
      setSending(false)
      return
    }

    setWallet((prev) => ({ ...prev, balance: (prev?.balance || 0) - selected.coins }))
    // Tell the recipient they received a gift. Fire-and-forget — a failed
    // notification must never look like a failed gift (the RPC already
    // moved the coins).
    notify({
      recipientId: target,
      actorId: user.id,
      type: 'gift',
      message: newsId ? `sent you a ${selected.emoji} ${selected.name} gift for your story`
        : liveShowId ? `sent you a ${selected.emoji} ${selected.name} gift in your live show`
          : `sent you a ${selected.emoji} ${selected.name} gift`,
      link: newsId ? `/news/${newsId}` : liveShowId ? `/live-show/${liveShowId}` : postId ? `/feed` : `/u/${recipientId}`,
      postId: choosing ? undefined : postId,
    })
    onSent?.({ recipientId: target, coins: selected.coins })
    setAnimation(selected)
    setSending(false)
  }

  if (!user) {
    return (
      <div style={{ position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)', width: '100%', maxWidth: 480, background: '#1e293b', borderRadius: '24px 24px 0 0', padding: '20px 20px 40px 20px', zIndex: 500 }}>
        <p style={{ color: '#fff', textAlign: 'center', fontSize: 14 }}>
          <Link to="/login" style={{ color: theme.tealBright, fontWeight: 700 }}>Log in</Link> to send gifts
        </p>
        <button onClick={onClose} style={{ display: 'block', margin: '12px auto 0', background: 'none', border: 'none', color: '#64748b', fontSize: 13 }}>Close</button>
      </div>
    )
  }

  return (
    <>
      {animation && <GiftAnimation gift={animation} onDone={() => { setAnimation(null); onClose() }} />}

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Send a gift"
        style={{ position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)', width: '100%', maxWidth: 480, background: '#1e293b', borderRadius: '24px 24px 0 0', padding: '20px 16px 40px 16px', zIndex: 500 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ width: 36, height: 4, background: '#475569', borderRadius: 2, margin: '0 auto 16px auto' }} />
        <p style={{ color: '#fff', fontWeight: 800, fontSize: 15, textAlign: 'center', margin: '0 0 4px 0' }}>Send a Gift 🎁</p>
        <p style={{ color: '#64748b', fontSize: 12, textAlign: 'center', margin: '0 0 16px 0' }}>Gifts convert to real naira earnings</p>

        {choosing && (
          <div role="group" aria-label="Send the gift to" style={{ marginBottom: 14 }}>
            <p style={{ margin: '0 0 6px 0', fontSize: 11, color: theme.slateMuted, fontWeight: 700 }}>Send to</p>
            {choices.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12.5, color: '#cbd5e1' }}>{newsId ? 'You are the only writer on this story.' : 'You are the only person presenting this show.'}</p>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {choices.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setChosenId(r.id)}
                    aria-pressed={chosenId === r.id}
                    style={{
                      minHeight: 36, padding: '0 12px', borderRadius: 18, cursor: 'pointer',
                      background: chosenId === r.id ? '#0f2a2a' : theme.slate,
                      border: `2px solid ${chosenId === r.id ? theme.tealBright : 'transparent'}`,
                      color: '#fff', fontSize: 12.5, fontWeight: 700,
                    }}
                  >
                    {r.name}
                    <span style={{ color: theme.slateMuted, fontWeight: 600, marginLeft: 6 }}>{ROLE_LABEL[r.role] || 'Co-author'}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: theme.slate, borderRadius: 12, padding: '10px 14px', marginBottom: 16 }}>
          <div>
            <p style={{ margin: 0, fontSize: 10.5, color: '#64748b', fontWeight: 700 }}>CareCoins balance</p>
            <p style={{ margin: 0, fontSize: 15, fontWeight: 900, color: theme.tealBright }}>🪙 {wallet?.balance || 0}</p>
          </div>
          <Link to="/wallet" onClick={onClose} style={{ background: theme.tealGradient, color: '#fff', border: 'none', borderRadius: 8, padding: '6px 12px', fontSize: 11, fontWeight: 700, textDecoration: 'none' }}>
            + Top Up
          </Link>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 16 }}>
          {GIFTS.map((g) => (
            <button
              key={g.name}
              type="button"
              onClick={() => setSelected(g)}
              aria-pressed={selected.name === g.name}
              aria-label={`${g.name}, ${g.coins} CareCoin${g.coins === 1 ? '' : 's'}`}
              style={{
                background: selected.name === g.name ? '#0f2a2a' : theme.slate,
                border: `2px solid ${selected.name === g.name ? theme.tealBright : 'transparent'}`,
                borderRadius: 14, padding: '10px 6px', display: 'flex', flexDirection: 'column',
                alignItems: 'center', gap: 4, cursor: 'pointer',
              }}
            >
              <span style={{ fontSize: 26 }}>{g.emoji}</span>
              <span style={{ color: theme.slateMuted, fontSize: 10, fontWeight: 700 }}>{g.name}</span>
              <span style={{ color: theme.tealBright, fontSize: 11, fontWeight: 900 }}>{g.coins} 🪙</span>
            </button>
          ))}
        </div>

        <button
          onClick={sendGift}
          disabled={sending || !target || (wallet?.balance || 0) < selected.coins}
          style={{
            width: '100%', padding: 14,
            background: (wallet?.balance || 0) < selected.coins ? '#334155' : 'linear-gradient(135deg, #f97316, #db2777)',
            color: '#fff', border: 'none', borderRadius: 16, fontWeight: 800, fontSize: 15,
            boxShadow: (wallet?.balance || 0) >= selected.coins ? '0 4px 16px rgba(219,39,119,0.4)' : 'none',
          }}
        >
          {sending ? 'Sending...' : (wallet?.balance || 0) < selected.coins ? 'Not enough CareCoins' : `Send ${selected.emoji} ${selected.name} · ${selected.coins} 🪙`}
        </button>

        <button onClick={onClose} style={{ display: 'block', margin: '12px auto 0', background: 'none', border: 'none', color: '#64748b', fontSize: 13, fontWeight: 600 }}>
          Cancel
        </button>
      </div>

      <div onClick={onClose} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', zIndex: 499 }} />

      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </>
  )
}

export default GiftPanel
