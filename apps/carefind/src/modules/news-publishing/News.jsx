import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../providers/AuthContext'
import { ArrowLeft, Newspaper, Pencil, Clock } from 'lucide-react'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import NewsEngagementBar from './NewsEngagementBar.jsx'
import { useT, useText } from '../../i18n/LanguageContext.jsx'
import NewsComposer from './NewsComposer.jsx'
import { ErrorState, CardSkeleton, Toast, useToast } from '../../components/ui'
import { useNewsArticles, useMyNewsEngagement, useMyPendingNews, useNewsQueueInfo, keys } from '../../hooks/queries'
import { useQueryClient } from '@tanstack/react-query'
import { articleAuthors, bylineText } from '../../lib/newsAuthors.js'
import { countsOf, flagsOf } from './newsEngagement.js'
import { newsPath } from '../../lib/seo/slugs.js'

function News() {
  const { user } = useAuth()
  const { isMobile } = useBreakpoint()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const qc = useQueryClient()
  // Interface text from the catalogue (ui.news.*); headlines, bylines and stories stay as their writers wrote them.
  const t = useT()
  const text = useText()

  const { data: articles = [], isLoading, error: loadError, refetch } = useNewsArticles()
  const { data: myPending = [] } = useMyPendingNews(user?.id)
  const { data: queueInfo = { totalPending: 0, userSubmissions: [] } } = useNewsQueueInfo(user?.id)
  const { data: mine = {} } = useMyNewsEngagement(user?.id, articles.map((a) => a.id))

  // Every answer from the database lands in the cached list, so a card shows the same counts after the reader leaves
  // the list and comes back.
  function engagementChanged(id, answer) {
    const counts = countsOf(answer)
    const flags = flagsOf(answer)
    qc.setQueryData(keys.newsArticles, (list) => (list ? list.map((a) => (a.id === id ? { ...a, ...counts } : a)) : list))
    if (user?.id && Object.keys(flags).length) {
      qc.setQueriesData({ queryKey: keys.myNewsEngagement(user.id) }, (m) => (m ? { ...m, [id]: { ...m[id], ...flags } } : m))
    }
  }

  // Composer: closed, a new story (editingId null) or one of the writer's own stories (editingId set)
  const [composer, setComposer] = useState(null)
  const { msg: toastMsg, type: toastType, actionLabel: toastActionLabel, onAction: toastOnAction, show: showToast } = useToast()

  function composerSaved() {
    setComposer(null)
    qc.invalidateQueries({ queryKey: keys.newsArticles })
    qc.invalidateQueries({ queryKey: keys.myPendingNews(user.id) })
    qc.invalidateQueries({ queryKey: keys.newsQueueInfo(user.id) })
  }

  function timeAgo(dateStr) {
    if (!dateStr) return ''
    const diff = Math.floor((Date.now() - new Date(dateStr)) / 1000)
    if (diff < 60) return text('ui.time.justNow')
    if (diff < 3600) return text('ui.time.minutesAgo', { count: Math.floor(diff / 60) })
    if (diff < 86400) return text('ui.time.hoursAgo', { count: Math.floor(diff / 3600) })
    return text('ui.time.daysAgo', { count: Math.floor(diff / 86400) })
  }

  // "Joseph", "Joseph and Daniel", "Joseph, Daniel and Mary", "Joseph, Daniel, Mary and 2 others" (lib/newsAuthors.js).
  // Plain text here: each card is a link to the story, where the names link to the authors' profiles.
  function byline(a) {
    return bylineText(articleAuthors(a).map((p) => p.name))
  }

  const lead = articles[0]
  const rest = articles.slice(1)

  const canOpenComposer = !!user?.id

  const bodyContent = (
    <div style={{ fontFamily: theme.fontDisplay, maxWidth: isMobile ? 480 : 900, margin: '0 auto', paddingBottom: isMobile ? 90 : 40, background: '#fff' }}>
      {/* Masthead */}
      <div style={{ borderBottom: `2px solid ${theme.navy}`, padding: '18px 16px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <div>
          <p style={{ margin: 0, fontFamily: theme.fontFamily, fontSize: 10, fontWeight: 700, letterSpacing: '0.15em', color: theme.tealDeep, textTransform: 'uppercase' }}>CareFind</p>
          <h1 style={{ margin: '2px 0 0 0', fontSize: 30, fontWeight: 900, color: theme.navy, letterSpacing: '-0.02em' }}>{t('ui.nav.healthNews')}</h1>
        </div>
        {isMobile && <Link to="/" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: theme.fontFamily, fontSize: 12, fontWeight: 700, color: theme.gray500, textDecoration: 'none' }}><ArrowLeft size={14} aria-hidden="true" /> {t('ui.news.feed')}</Link>}
      </div>

      {/* Submit button */}
      {canOpenComposer && (
        <div style={{ padding: '12px 16px 0' }}>
          <button
            onClick={() => setComposer({ editingId: null })}
            style={{ width: '100%', padding: 11, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 13, fontFamily: theme.fontFamily }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}><Pencil size={15} aria-hidden="true" /> {t('ui.news.submit')}</span>
          </button>
        </div>
      )}

      {/* My pending submissions */}
      {myPending.length > 0 && (
        <div style={{ padding: '12px 16px 0', fontFamily: theme.fontFamily }}>
          <p style={{ margin: '0 0 6px 0', fontSize: 11, fontWeight: 800, color: theme.textLight, textTransform: 'uppercase' }}>{t('ui.news.yourSubmissions')}</p>
          {myPending.map(m => {
            const submissionQueue = queueInfo.userSubmissions.find(s => s.id === m.id)
            const rejected = m.status === 'rejected'
            return (
              <div key={m.id} style={{ padding: '8px 10px', background: theme.bg, borderRadius: 10, marginBottom: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, color: theme.textMid }}>{m.headline}</div>
                    {submissionQueue && m.status === 'pending' && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, fontSize: 10, color: theme.tealDeep }}>
                        <Clock size={10} aria-hidden="true" />
                        <span>{t('ui.news.queuePosition', { position: submissionQueue.position })} · {t('ui.news.estimatedReview')} <span lang="en">{submissionQueue.estimatedText}</span></span>
                      </div>
                    )}
                  </div>
                  <span style={{ fontSize: 10, fontWeight: 800, padding: '3px 8px', borderRadius: 12, background: rejected ? theme.dangerBg : theme.amberBg, color: rejected ? theme.alert : theme.amberText }}>
                    {rejected ? t('ui.news.notApproved') : t('ui.news.underReview')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setComposer({ editingId: m.id })}
                    aria-label={`${rejected ? text('ui.news.editResubmitLong') : text('ui.news.edit')} “${m.headline}”`}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 32, padding: '0 10px', borderRadius: 8, border: `1px solid ${theme.tealDeep}`, background: '#fff', color: theme.tealDeep, fontSize: 11, fontWeight: 800 }}
                  >
                    <Pencil size={12} aria-hidden="true" /> {rejected ? t('ui.news.editResubmit') : t('ui.news.edit')}
                  </button>
                </div>
                {rejected && m.rejection_reason && (
                  <p style={{ margin: '6px 0 0', fontSize: 11.5, color: theme.textMid }}>
                    <strong>{t('ui.news.editorsNote')}</strong> {m.rejection_reason}
                  </p>
                )}
              </div>
            )
          })}
          {queueInfo.totalPending > 0 && (
            <div style={{ marginTop: 8, padding: '8px 10px', background: theme.tealMist, borderRadius: 10, fontSize: 11, color: theme.tealDeep }}>
              <Clock size={11} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              {t(queueInfo.totalPending === 1 ? 'ui.news.inQueueOne' : 'ui.news.inQueueMany', { count: queueInfo.totalPending })}
            </div>
          )}
        </div>
      )}

      {isLoading && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '16px 16px 0' }}>
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      )}
      {!isLoading && loadError && <ErrorState message={loadError.message || text('ui.news.loadError')} onRetry={refetch} />}
      {!isLoading && !loadError && articles.length === 0 && (
        <div style={{ textAlign: 'center', padding: '50px 20px', fontFamily: theme.fontFamily }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}><Newspaper size={40} color={theme.gray300} strokeWidth={1.5} aria-hidden="true" /></div>
          <h3 style={{ fontSize: 15, fontWeight: 800, color: theme.navy, margin: '0 0 4px 0' }}>{t('ui.news.emptyTitle')}</h3>
          <p style={{ fontSize: 13, color: theme.textLight, margin: 0 }}>{t('ui.news.emptyBody')}</p>
        </div>
      )}

      {/* Lead story. The engagement row sits beside the link, not inside it: buttons inside a link are not allowed
          and a tap on them used to need stopPropagation to avoid opening the story. */}
      {lead && (
        <article style={{ padding: '16px 16px 20px' }}>
          <Link to={newsPath(lead)} style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}>
            {lead.hero_image_url && (
              <div style={{ width: '100%', height: 200, borderRadius: 6, background: `url(${lead.hero_image_url})`, backgroundSize: 'cover', backgroundPosition: 'center', marginBottom: 12 }} />
            )}
            <p style={{ margin: '0 0 6px 0', fontFamily: theme.fontFamily, fontSize: 10.5, fontWeight: 800, letterSpacing: '0.1em', color: theme.tealDeep, textTransform: 'uppercase' }}>{t('ui.news.lead')}</p>
            <h2 style={{ margin: '0 0 8px 0', fontSize: 25, fontWeight: 900, color: theme.navy, lineHeight: 1.15, letterSpacing: '-0.01em' }}>{lead.headline}</h2>
            {lead.subtitle && <p style={{ margin: '0 0 10px 0', fontSize: 15.5, color: theme.textMid, lineHeight: 1.4, fontStyle: 'italic' }}>{lead.subtitle}</p>}
            <p style={{ margin: 0, fontFamily: theme.fontFamily, fontSize: 12, color: theme.textLight }}>
              {t('ui.news.by')} <strong style={{ color: theme.navy }}>{byline(lead)}</strong> · {timeAgo(lead.published_at || lead.created_at)}
            </p>
          </Link>
          <NewsEngagementBar article={lead} user={user} mine={mine[lead.id]} onChange={(answer) => engagementChanged(lead.id, answer)} />
        </article>
      )}

      {/* Divider */}
      {rest.length > 0 && <div style={{ height: 8, background: theme.bg }} />}

      {/* Rest of stories — a true multi-column broadsheet grid once there's
          the width for it (GRID_SYSTEM.md), each still its own row-style card */}
      <div style={isMobile ? {} : { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 24 }}>
        {rest.map((a) => (
          <article key={a.id} style={{ padding: '14px 16px', borderBottom: `1px solid ${theme.border}` }}>
            <Link to={newsPath(a)} style={{ textDecoration: 'none', color: 'inherit', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h3 style={{ margin: '0 0 5px 0', fontSize: 16.5, fontWeight: 800, color: theme.navy, lineHeight: 1.25 }}>{a.headline}</h3>
                {a.subtitle && <p style={{ margin: '0 0 6px 0', fontSize: 13, color: theme.textMid, lineHeight: 1.4 }}>{a.subtitle.slice(0, 90)}{a.subtitle.length > 90 ? '…' : ''}</p>}
                <p style={{ margin: 0, fontFamily: theme.fontFamily, fontSize: 11, color: theme.textLight }}>
                  {t('ui.news.by')} {byline(a)} · {timeAgo(a.published_at || a.created_at)}
                </p>
              </div>
              {a.hero_image_url && (
                <div style={{ width: 92, height: 92, borderRadius: 6, flexShrink: 0, background: `url(${a.hero_image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
              )}
            </Link>
            <NewsEngagementBar article={a} user={user} mine={mine[a.id]} compact onChange={(answer) => engagementChanged(a.id, answer)} />
          </article>
        ))}
      </div>

      {composer && (
        <NewsComposer
          key={composer.editingId || 'new'}
          user={user}
          editingId={composer.editingId}
          authorName={myUsername}
          authorAvatar={myAvatar}
          onClose={() => setComposer(null)}
          onSaved={composerSaved}
          showToast={showToast}
        />
      )}

      {isMobile && <BottomNav />}
      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />
    </div>
  )

  if (isMobile) return bodyContent

  return (
    <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
      {bodyContent}
    </AppShell>
  )
}

export default News
