import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Bookmark, Eye, Gift, Heart, MessageCircle, Repeat2, Share2 } from 'lucide-react'
import { theme } from '../../styles/theme'
import ShareSheet from '../../components/ShareSheet.jsx'
import { newsShareUrl } from '../../utils/share.js'
import { toShareText } from '../../utils/formatShare.js'
import { newsPath } from '../../lib/seo/slugs.js'
import { useNewsEngagement } from './useNewsEngagement.js'
import { countLabel, formatCount, shareChannel } from './newsEngagement.js'

const srOnly = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

const DONE = {
  like: { true: null, false: null },
  bookmark: { true: 'Saved to your articles', false: 'Removed from your saved articles' },
  repost: { true: 'Reposted to the community feed', false: 'Repost removed' },
}

// The engagement row of a News story, on the list and on the article page alike, in one fixed order:
// Likes | Comments | Shares | Reposts | Views | Gifts | Bookmarks (reading actions left, keeping and supporting right,
// the shape every authored surface shares; global.css .cf-eng-row).
//
// The list passes no `onComments` / `onGift`: those two then open the article (its comments, or its gift panel).
// The article page passes both, with `commentsOpen`.
// `mine` is the reader's own like/bookmark/repost, when known; `onChange` receives every answer from the database.
// The share sheet can also be opened from elsewhere on the page (the article's top bar) through `shareOpen` and
// `onShareOpenChange`; every share then goes through this row and is counted the same way.
function NewsEngagementBar({ article, user, mine, compact = false, commentsOpen, onComments, onGift, onChange, shareOpen: shareOpenProp, onShareOpenChange }) {
  const navigate = useNavigate()
  const { state, pending, toggle, recordShare } = useNewsEngagement({ article, user, mine, onChange })
  const [shareOpenOwn, setShareOpenOwn] = useState(false)
  const controlled = typeof shareOpenProp === 'boolean'
  const shareOpen = controlled ? shareOpenProp : shareOpenOwn
  const changeRef = useRef(onShareOpenChange)
  changeRef.current = onShareOpenChange
  const setShareOpen = useCallback((open) => {
    if (controlled) changeRef.current?.(open)
    else setShareOpenOwn(open)
  }, [controlled])
  // Stable: ShareSheet resets its note whenever onClose changes identity.
  const closeShare = useCallback(() => setShareOpen(false), [setShareOpen])
  const [status, setStatus] = useState({ text: '', error: false })
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  function say(text, error = false) {
    clearTimeout(timer.current)
    setStatus({ text, error })
    if (text) timer.current = setTimeout(() => setStatus({ text: '', error: false }), 4000)
  }

  async function onToggle(action) {
    const result = await toggle(action)
    if (result.needsSignIn) navigate('/login')
    else if (result.error) say(result.error, true)
    else if (result.ok && DONE[action][result.on]) say(DONE[action][result.on])
  }

  function onShared(result, target) {
    const channel = shareChannel(result, target)
    if (result === 'copied') say('Link copied. Paste it anywhere to share.')
    if (result === 'failed') say("This browser won't let us share or copy from here.", true)
    if (channel) recordShare(channel)
  }

  const articleHref = newsPath(article)
  const iconSize = compact ? 16 : 18
  const itemStyle = { minHeight: compact ? 36 : 40, padding: compact ? '4px 7px' : '8px 10px', textDecoration: 'none' }
  const muted = theme.gray500
  const num = (n) => (n > 0 ? <span aria-hidden="true">{formatCount(n)}</span> : null)
  const withCount = (label, n, one, many) => (n > 0 ? `${label}, ${countLabel(n, one, many)}` : label)

  const commentsLabel = withCount('Comments', state.comment_count, 'comment', 'comments')
  const giftLabel = withCount('Send a gift to the author', state.gift_count, 'gift', 'gifts')

  return (
    <div className="cf-eng-row" style={{ padding: compact ? '2px 0' : '4px 0', marginTop: compact ? 4 : 8 }}>
      <div className="cf-eng-group">
        <button
          type="button"
          className="cf-eng-item"
          onClick={() => onToggle('like')}
          aria-pressed={state.liked}
          aria-busy={!!pending.like}
          aria-label={withCount(state.liked ? 'Unlike this article' : 'Like this article', state.like_count, 'like', 'likes')}
          style={{ ...itemStyle, color: state.liked ? theme.danger : muted }}
        >
          <Heart size={iconSize} aria-hidden="true" fill={state.liked ? theme.danger : 'none'} />
          {num(state.like_count)}
        </button>

        {onComments ? (
          <button
            type="button"
            className="cf-eng-item"
            onClick={onComments}
            aria-expanded={!!commentsOpen}
            aria-label={commentsLabel}
            style={{ ...itemStyle, color: muted }}
          >
            <MessageCircle size={iconSize} aria-hidden="true" />
            {num(state.comment_count)}
          </button>
        ) : (
          <Link className="cf-eng-item" to={`${articleHref}?comments=1`} aria-label={commentsLabel} style={{ ...itemStyle, color: muted }}>
            <MessageCircle size={iconSize} aria-hidden="true" />
            {num(state.comment_count)}
          </Link>
        )}

        <button
          type="button"
          className="cf-eng-item"
          onClick={() => setShareOpen(true)}
          aria-haspopup="dialog"
          aria-label={withCount('Share this article', state.share_count, 'share', 'shares')}
          style={{ ...itemStyle, color: muted }}
        >
          <Share2 size={iconSize} aria-hidden="true" />
          {num(state.share_count)}
        </button>

        <button
          type="button"
          className="cf-eng-item"
          onClick={() => onToggle('repost')}
          aria-pressed={state.reposted}
          aria-busy={!!pending.repost}
          aria-label={withCount(state.reposted ? 'Undo repost' : 'Repost to the community feed', state.repost_count, 'repost', 'reposts')}
          style={{ ...itemStyle, color: state.reposted ? theme.tealDeep : muted }}
        >
          <Repeat2 size={iconSize} aria-hidden="true" />
          {num(state.repost_count)}
        </button>
      </div>

      <div className="cf-eng-group">
        <span className="cf-eng-meta" style={{ color: theme.gray400, minHeight: itemStyle.minHeight }}>
          <Eye size={compact ? 14 : 15} aria-hidden="true" />
          <span aria-hidden="true">{formatCount(state.view_count)}</span>
          <span style={srOnly}>{countLabel(state.view_count, 'view', 'views')}</span>
        </span>

        {onGift ? (
          <button type="button" className="cf-eng-item" onClick={onGift} aria-haspopup="dialog" aria-label={giftLabel} style={{ ...itemStyle, color: theme.tealDeep }}>
            <Gift size={iconSize} aria-hidden="true" />
            {num(state.gift_count)}
          </button>
        ) : (
          <Link className="cf-eng-item" to={`${articleHref}?gift=1`} aria-label={giftLabel} style={{ ...itemStyle, color: theme.tealDeep }}>
            <Gift size={iconSize} aria-hidden="true" />
            {num(state.gift_count)}
          </Link>
        )}

        <button
          type="button"
          className="cf-eng-item"
          onClick={() => onToggle('bookmark')}
          aria-pressed={state.bookmarked}
          aria-busy={!!pending.bookmark}
          aria-label={state.bookmarked ? 'Remove from saved articles' : 'Save this article'}
          style={{ ...itemStyle, color: state.bookmarked ? theme.tealDeep : muted }}
        >
          <Bookmark size={iconSize} aria-hidden="true" fill={state.bookmarked ? theme.tealDeep : 'none'} />
        </button>
      </div>

      <p
        role="status"
        aria-live="polite"
        style={{ flexBasis: '100%', margin: status.text ? '0 0 4px' : 0, fontSize: 12, fontWeight: 600, color: status.error ? theme.danger : theme.gray500, fontFamily: theme.fontFamily }}
      >
        {status.text}
      </p>

      <ShareSheet
        open={shareOpen}
        onClose={closeShare}
        url={newsShareUrl(article)}
        title={article.headline}
        text={article.subtitle ? `${article.headline}: ${toShareText(article.subtitle)}` : article.headline}
        onShareComplete={onShared}
      />
    </div>
  )
}

export default NewsEngagementBar
