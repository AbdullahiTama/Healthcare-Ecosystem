import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Bookmark, Newspaper } from 'lucide-react'
import { theme } from '../../styles/theme'
import { CardSkeleton, Empty, ErrorState } from '../../components/ui'
import { useSavedStories } from '../../hooks/queries'
import { newsPath } from '../../lib/seo/slugs.js'
import { articleAuthors, bylineText } from '../../lib/newsAuthors.js'
import { newsRepository } from './repositories'
import { engagementErrorMessage } from './newsEngagement.js'

// The News stories a reader bookmarked (saved_news, own rows only), newest save first. Shown on the Saved page.
// A story that is unpublished after it was saved drops out of the list (it can no longer be read).
function SavedArticles({ user }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { data: stories = [], isLoading, error, refetch } = useSavedStories(user?.id)
  const [removing, setRemoving] = useState(null)
  const [status, setStatus] = useState({ text: '', error: false })

  async function remove(story) {
    if (removing) return
    setRemoving(story.id)
    setStatus({ text: '', error: false })
    try {
      await newsRepository.engage(story.id, 'bookmark', false)
      qc.setQueryData(['news', 'saved', user.id], (list) => (list || []).filter((s) => s.id !== story.id))
      qc.invalidateQueries({ queryKey: ['news', 'mine', user.id] })
      setStatus({ text: `Removed “${story.headline}” from your saved articles.`, error: false })
    } catch (err) {
      console.error('[news] could not remove the saved article:', err)
      setStatus({ text: engagementErrorMessage(err, 'Could not remove it. Please try again.'), error: true })
    } finally {
      setRemoving(null)
    }
  }

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Loading saved articles</span>
        <CardSkeleton />
        <CardSkeleton />
      </div>
    )
  }
  if (error) return <ErrorState message="Could not load your saved articles." onRetry={refetch} />

  return (
    <div>
      <p role="status" aria-live="polite" style={{ margin: status.text ? '0 0 10px' : 0, fontSize: 12.5, fontWeight: 600, color: status.error ? theme.danger : theme.gray500 }}>{status.text}</p>
      {stories.length === 0 ? (
        <Empty
          icon={<Newspaper size={44} color={theme.gray300} strokeWidth={1.5} />}
          message={
            <>
              <div style={{ fontSize: 15, fontWeight: 800, color: theme.navy, marginBottom: 4 }}>No saved articles yet</div>
              <div style={{ fontSize: 13, color: theme.gray500 }}>Tap the bookmark on any News story to keep it here.</div>
            </>
          }
          action="Go to News"
          onAction={() => navigate('/news')}
        />
      ) : (
        <ul aria-label="Saved articles" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {stories.map((story) => (
            <li key={story.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', background: theme.cardBg, border: `1px solid ${theme.border}`, borderRadius: theme.radius.lg, padding: 12 }}>
              <Link to={newsPath(story)} style={{ display: 'flex', gap: 12, flex: 1, minWidth: 0, textDecoration: 'none', color: 'inherit' }}>
                {story.hero_image_url ? (
                  <img src={story.hero_image_url} alt="" style={{ width: 72, height: 72, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }} />
                ) : (
                  <div aria-hidden="true" style={{ width: 72, height: 72, borderRadius: 8, background: theme.tealMist, color: theme.tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Newspaper size={22} /></div>
                )}
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: '0 0 4px', fontSize: 15, fontWeight: 800, color: theme.navy, lineHeight: 1.25, fontFamily: theme.fontDisplay }}>{story.headline}</h3>
                  <p style={{ margin: 0, fontSize: 12, color: theme.textLight }}>By {bylineText(articleAuthors(story).map((a) => a.name))}</p>
                </div>
              </Link>
              <button
                type="button"
                onClick={() => remove(story)}
                disabled={removing === story.id}
                aria-busy={removing === story.id}
                aria-label={`Remove “${story.headline}” from saved articles`}
                style={{ minWidth: 40, minHeight: 40, display: 'grid', placeItems: 'center', border: 'none', background: 'none', color: theme.tealDeep, cursor: 'pointer', borderRadius: 8 }}
              >
                <Bookmark size={18} fill={theme.tealDeep} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default SavedArticles
