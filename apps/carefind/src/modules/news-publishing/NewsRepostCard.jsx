import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Newspaper, Repeat2 } from 'lucide-react'
import { theme } from '../../styles/theme'
import { newsPath } from '../../lib/seo/slugs.js'
import { articleAuthors, bylineText } from '../../lib/newsAuthors.js'
import { newsRepository } from './repositories'
import { engagementErrorMessage } from './newsEngagement.js'

// A News story reposted into the community feed (newsReposts.js). It carries no words of its own; the card says who
// reposted and links to the story. Undoing removes the repost and its feed row together (the database keeps
// news_reposts and posts in step).
// `story` is undefined while the stories load and null when it is not (or no longer) published: the card then shows
// nothing, as an unpublished story must not be advertised.
function NewsRepostCard({ post, story, reposterName, user, onUndone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (story === null) return null
  const mine = !!user && post.user_id === user.id

  async function undo() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await newsRepository.engage(post.repost_of_news, 'repost', false)
      onUndone?.(post)
    } catch (err) {
      console.error('[news] could not undo the repost:', err)
      setError(engagementErrorMessage(err, 'Could not undo the repost. Please try again.'))
      setBusy(false)
    }
  }

  return (
    <article aria-label={`${mine ? 'You' : reposterName} reposted a news story`} style={{ background: theme.cardBg, border: `1px solid ${theme.border}`, borderRadius: theme.radius.lg, padding: 14, marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700, color: theme.gray500, marginBottom: 10 }}>
        <Repeat2 size={14} aria-hidden="true" />
        <span style={{ flex: 1, minWidth: 0 }}>{mine ? 'You' : reposterName} reposted a story from CareFind News</span>
        {mine && (
          <button type="button" onClick={undo} disabled={busy} aria-busy={busy} style={{ minHeight: 32, padding: '0 10px', borderRadius: 8, border: `1px solid ${theme.border}`, background: '#fff', color: theme.textMid, fontSize: 12, fontWeight: 700, cursor: busy ? 'default' : 'pointer' }}>
            {busy ? 'Undoing…' : 'Undo repost'}
          </button>
        )}
      </div>
      {story === undefined ? (
        <div role="status" aria-label="Loading the story" className="cf-skeleton" style={{ height: 88, borderRadius: theme.radius.md, background: theme.gray100 }} />
      ) : (
        <Link to={newsPath(story)} style={{ display: 'flex', gap: 12, textDecoration: 'none', color: 'inherit', border: `1px solid ${theme.border}`, borderRadius: theme.radius.md, overflow: 'hidden' }}>
          {story.hero_image_url ? (
            <img src={story.hero_image_url} alt="" style={{ width: 96, minHeight: 96, objectFit: 'cover', flexShrink: 0 }} />
          ) : (
            <div aria-hidden="true" style={{ width: 96, minHeight: 96, background: theme.tealMist, color: theme.tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Newspaper size={26} strokeWidth={1.6} />
            </div>
          )}
          <div style={{ padding: '10px 12px 10px 0', minWidth: 0 }}>
            <p style={{ margin: '0 0 4px', fontSize: 10, fontWeight: 800, letterSpacing: '0.1em', color: theme.tealDeep, textTransform: 'uppercase' }}>CareFind News</p>
            <h3 style={{ margin: '0 0 4px', fontSize: 15, fontWeight: 800, color: theme.navy, lineHeight: 1.25, fontFamily: theme.fontDisplay }}>{story.headline}</h3>
            {story.subtitle && <p style={{ margin: '0 0 4px', fontSize: 12.5, color: theme.textMid, lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{story.subtitle}</p>}
            <p style={{ margin: 0, fontSize: 11.5, color: theme.textLight }}>By {bylineText(articleAuthors(story).map((a) => a.name))}</p>
          </div>
        </Link>
      )}
      {error && <p role="alert" style={{ margin: '8px 0 0', fontSize: 12, color: theme.danger }}>{error}</p>}
    </article>
  )
}

export default NewsRepostCard
