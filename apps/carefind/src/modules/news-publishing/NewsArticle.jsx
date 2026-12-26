import { useCallback, useMemo, useEffect, useState } from 'react'
import { useParams, Link, useNavigate, useSearchParams, useLocation } from 'react-router-dom'
import { newsRepository } from './repositories'
import { useAuth } from '../../providers/AuthContext'
import { ArrowLeft, Newspaper, Share2 } from 'lucide-react'
import { theme } from '../../styles/theme'
import { readerKey } from '../../utils/readerKey.js'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import { StickySidebar, SidebarSection } from '../../components/layout/SidebarSection.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import ArticleBody from './ArticleBody.jsx'
import GiftPanel from '../subscriptions-monetization/GiftPanel.jsx'
import SupportPrompt from '../../components/SupportPrompt.jsx'
import { ConfirmDialog, Loading, Toast, useToast } from '../../components/ui'
import NewsEngagementBar from './NewsEngagementBar.jsx'
import NewsComments from './NewsComments.jsx'
import { countsOf, flagsOf } from './newsEngagement.js'
import { idFromParam, newsPath } from '../../lib/seo/slugs.js'
import { articleAuthors } from '../../lib/newsAuthors.js'
import Byline from './Byline.jsx'
import { useT, useText } from '../../i18n/LanguageContext.jsx'
import ContentLabel from './ContentLabel.jsx'
import ReportArticle from './ReportArticle.jsx'
import { newsPage } from '../../lib/seo/pages.js'
import { useSeoPage, appSiteUrl } from '../../lib/seo/useSeo.js'

function NewsArticle() {
  // A readable URL ("<name>-<id>", lib/seo/slugs.js) and a bare id open the same record.
  const { id: idParam } = useParams()
  const id = idFromParam(idParam) || idParam
  const { user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { isMobile } = useBreakpoint()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const toast = useToast()
  // Interface text from the catalogue (ui.news.*). The story, its byline and its content label stay as written.
  const t = useT()
  const text = useText()
  const [article, setArticle] = useState(null)
  const [loading, setLoading] = useState(true)
  const seoPage = useMemo(() => (article ? newsPage(appSiteUrl(), article) : null), [article])
  useSeoPage(seoPage, !loading)
  const [more, setMore] = useState([])
  // The reader's own like/bookmark/repost (news_engagement); the counts live on `article`.
  const [mine, setMine] = useState(null)
  // ?comments=1 and ?gift=1 come from the News list's engagement row.
  const [commentsOpen, setCommentsOpen] = useState(searchParams.get('comments') === '1' || searchParams.get('comments') === 'true')
  const [gifting, setGifting] = useState(searchParams.get('gift') === '1')
  const [shareOpen, setShareOpen] = useState(false)
  const [error, setError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)

  // An answer from the database (news_engage, news_engagement, record_news_share) updates the story's counts and the
  // reader's flags, which the engagement row then shows.
  const applyEngagement = useCallback((newsId, answer) => {
    const counts = countsOf(answer)
    const flags = flagsOf(answer)
    setArticle((a) => (a && a.id === newsId ? { ...a, ...counts } : a))
    if (Object.keys(flags).length) setMine((m) => ({ ...(m || {}), ...flags }))
  }, [])

  const commentCountChanged = useCallback((update) => {
    setArticle((a) => (a ? { ...a, comment_count: Math.max(0, update(a.comment_count || 0)) } : a))
  }, [])

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setError(false)
      try {
        const data = await newsRepository.getArticleById(id)
        if (cancelled) return
        setArticle(data || null)
        setMine(null)
        if (data?.status === 'approved') {
          // One address per story (D5): an old headline, a bare id or a notification link is replaced by the current
          // canonical URL, keeping ?comments=1 and the like. Same id, so nothing reloads. Crawlers get a 301
          // (api/_handlers/seo.js).
          // Only when the canonical URL resolves to this same story, so the replacement can never loop or reload.
          const canonical = newsPath(data)
          if (location.pathname !== canonical && idFromParam(canonical.split('/').pop()) === data.id) {
            navigate(`${canonical}${location.search}${location.hash}`, { replace: true })
          }
          // One view per reader and day, counted by the database (record_news_view); never blocks or blanks the page.
          newsRepository.recordView(data.id, user ? null : readerKey())
            .then((r) => { if (!cancelled && r && typeof r.view_count === 'number') setArticle((a) => (a && a.id === data.id ? { ...a, view_count: r.view_count } : a)) })
            .catch((err) => console.error('[news] could not record the view:', err))
          if (user) {
            newsRepository.getEngagement(data.id)
              .then((e) => { if (!cancelled && e) applyEngagement(data.id, e) })
              .catch((err) => console.error('[news] could not load your likes and bookmarks:', err))
          }
        }

        // A few more approved stories to show at the bottom
        const moreData = await newsRepository.getMoreApprovedNews(id, data?.author_id || null)
        if (!cancelled) setMore(moreData || [])
        setLoading(false)
        window.scrollTo(0, 0)
      } catch (e) {
        console.error('News article load failed:', e)
        if (!cancelled) { setError(true); setLoading(false) }
      }
    }
    load()
    return () => { cancelled = true }
    // `user` is read through its id: a new object for the same reader must not reload the story.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, retryKey, user?.id, applyEngagement])

  function giftSent() {
    newsRepository.getEngagement(article.id)
      .then((e) => { if (e) applyEngagement(article.id, e) })
      .catch((err) => console.error('[news] could not refresh the gift count:', err))
  }

  function openGift() {
    if (!user) { navigate('/login'); return }
    setGifting(true)
  }

  function formatDate(dateStr) {
    if (!dateStr) return ''
    const d = new Date(dateStr)
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  }

  // "Published <date>", and "Updated <date>" when the story was changed on a later day (updated_at moves only with
  // the story's content or status, never with counts or SEO fields). Machine-readable through <time>.
  function storyDates(a) {
    const published = a.published_at || a.created_at
    if (!published) return null
    const changed = a.updated_at && new Date(a.updated_at).toDateString() !== new Date(published).toDateString() && new Date(a.updated_at) > new Date(published)
    return (
      <>
        <time dateTime={new Date(published).toISOString()}>{formatDate(published)}</time>
        {changed && <> · {t('ui.news.updated')} <time dateTime={new Date(a.updated_at).toISOString()}>{formatDate(a.updated_at)}</time></>}
      </>
    )
  }

  // A credited co-author can take their name off the story (leave_news_byline); the lead writer is told.
  async function leaveByline() {
    if (leaving) return
    setLeaving(true)
    try {
      const result = await newsRepository.leaveByline(article.id)
      const remaining = new Set((result?.contributors || []).map((c) => c.user_id))
      setArticle((a) => ({ ...a, news_contributors: (a.news_contributors || []).filter((c) => remaining.has(c.user_id)) }))
      setLeaveOpen(false)
      toast.show(text('ui.news.nameRemoved'), { type: 'success' })
    } catch (err) {
      console.error('[news] could not remove the co-author credit:', err)
      toast.show(err?.message || text('ui.news.nameRemoveFailed'), { type: 'error' })
    } finally {
      setLeaving(false)
    }
  }

  if (loading) return <Loading />

  if (error) {
    const errContent = (
      <div style={{ fontFamily: theme.fontFamily, maxWidth: 480, margin: '0 auto', padding: '60px 20px', textAlign: 'center' }}>
        <h3 style={{ fontSize: 15, fontWeight: 800, color: theme.navy, margin: '0 0 6px 0' }}>{t('ui.news.openFailed')}</h3>
        <p style={{ fontSize: 13, color: theme.textLight, margin: '0 0 16px 0' }}>{t('ui.news.openFailedBody')}</p>
        <button onClick={() => setRetryKey(k => k + 1)} style={{ padding: '10px 20px', background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 14, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>{t('ui.common.retry')}</button>
      </div>
    )
    if (isMobile) return errContent
    return (
      <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
        {errContent}
      </AppShell>
    )
  }

  // Allow article author to view their own pending/rejected submissions
  const isAuthor = user && article && article.author_id === user.id
  const authors = articleAuthors(article)
  const isCoauthor = !!user && authors.some((a) => a.role === 'coauthor' && a.id === user.id)
  if (!article || (article.status !== 'approved' && !isAuthor)) {
    const notFoundContent = (
      <div style={isMobile ? { fontFamily: theme.fontFamily, maxWidth: 480, margin: '0 auto', paddingBottom: 'calc(90px + env(safe-area-inset-bottom))' } : { fontFamily: theme.fontFamily }}>
        <div style={{ padding: '40px 20px', textAlign: 'center' }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}><Newspaper size={40} color={theme.gray300} strokeWidth={1.5} aria-hidden="true" /></div>
          <h3 style={{ fontSize: 15, fontWeight: 800, color: theme.navy, margin: '0 0 6px 0' }}>{t('ui.news.notAvailable')}</h3>
          <p style={{ fontSize: 13, color: theme.textLight }}>{t('ui.news.notAvailableBody')}</p>
          <Link to="/news" style={{ display: 'inline-block', marginTop: 16, padding: '10px 20px', background: theme.tealDeep, color: '#fff', borderRadius: 14, textDecoration: 'none', fontWeight: 700, fontSize: 13 }}>{t('ui.news.back')}</Link>
        </div>
        {isMobile && <BottomNav />}
      </div>
    )

    if (isMobile) return notFoundContent

    return (
      <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
        {notFoundContent}
      </AppShell>
    )
  }

  const sidebarContent = more.length > 0 && (
    <StickySidebar>
      <SidebarSection title={text('ui.news.more')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {more.map((m) => (
            <Link key={m.id} to={newsPath(m)} style={{ display: 'flex', gap: 10, textDecoration: 'none', alignItems: 'center' }}>
              <div style={{
                width: 48, height: 48, borderRadius: theme.radius.sm, flexShrink: 0,
                background: m.hero_image_url ? `url(${m.hero_image_url}) center/cover` : theme.navy,
              }} />
              <div>
                <p style={{ margin: 0, fontSize: 12.5, fontWeight: 700, color: theme.navy, lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{m.headline}</p>
                <p style={{ margin: '2px 0 0 0', fontSize: 10.5, color: theme.textLight, fontFamily: theme.fontFamily }}>{formatDate(m.published_at || m.created_at)}</p>
              </div>
            </Link>
          ))}
        </div>
      </SidebarSection>
    </StickySidebar>
  )

  const bodyContent = (
    <div style={isMobile
      ? { fontFamily: theme.fontDisplay, maxWidth: 480, margin: '0 auto', paddingBottom: 'calc(90px + env(safe-area-inset-bottom))', background: '#fff' }
      : { fontFamily: theme.fontDisplay, maxWidth: 700, margin: '0 auto', background: '#fff' }}>
      {/* Top bar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px', borderBottom: `1px solid ${theme.border}`, fontFamily: theme.fontFamily }}>
        {isMobile
          ? (
            <Link to="/news" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13, fontWeight: 700, color: theme.textMid, textDecoration: 'none' }}>
              <ArrowLeft size={15} aria-hidden="true" /> {t('ui.news.news')}
            </Link>
          )
          : <span />}
        <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.12em', color: theme.tealDeep, textTransform: 'uppercase' }}>CareFind Health News</span>
        {article.status === 'approved' ? (
        <button
          type="button"
          onClick={() => setShareOpen(true)}
          aria-haspopup="dialog"
          aria-label={text('ui.news.share')}
          style={{ width: 40, height: 40, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', color: theme.gray500, cursor: 'pointer' }}
        >
          <Share2 size={17} aria-hidden="true" />
        </button>
        ) : <span />}
      </div>

      <article aria-labelledby="news-article-headline">
      <header style={{ padding: '20px 18px 0' }}>
        {/* Kicker */}
        <p style={{ margin: '0 0 10px 0', fontFamily: theme.fontFamily, fontSize: 11, fontWeight: 800, letterSpacing: '0.1em', color: theme.tealDeep, textTransform: 'uppercase' }}>{t('ui.news.health')}</p>

        {/* Headline */}
        <h1 id="news-article-headline" style={{ margin: '0 0 12px 0', fontSize: 29, fontWeight: 900, color: theme.navy, lineHeight: 1.12, letterSpacing: '-0.02em' }}>
          {article.headline}
        </h1>

        {/* Subtitle */}
        {article.subtitle && (
          <p style={{ margin: '0 0 16px 0', fontSize: 17, color: theme.textMid, lineHeight: 1.45, fontStyle: 'italic' }}>
            {article.subtitle}
          </p>
        )}

        {/* Status badge for author viewing own pending/rejected article */}
        {isAuthor && article.status !== 'approved' && (
          <p style={{ margin: '0 0 16px 0', padding: '6px 12px', borderRadius: 20, fontSize: 11, fontWeight: 800, display: 'inline-block', background: article.status === 'rejected' ? theme.dangerBg : theme.amberBg, color: article.status === 'rejected' ? theme.danger : theme.amberText }}>
            {article.status === 'rejected' ? t('ui.news.notApproved') : t('ui.news.underReview')}
          </p>
        )}

        {/* Byline: the lead writer and every co-author, linked to their profiles */}
        <Byline authors={authors} date={storyDates(article)} />

        {/* Official, clinician-reviewed or sponsored (lib/healthContent.js); ordinary news shows nothing */}
        <ContentLabel article={article} />

        {isCoauthor && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '-8px 0 18px', padding: '8px 12px', borderRadius: 10, background: theme.tealMist, fontFamily: theme.fontFamily, fontSize: 12.5, color: theme.tealDeep }}>
            <span style={{ flex: 1, minWidth: 180 }}>{t('ui.news.coauthor')}</span>
            <button type="button" onClick={() => setLeaveOpen(true)} style={{ minHeight: 36, padding: '0 12px', borderRadius: 8, border: `1px solid ${theme.tealDeep}`, background: '#fff', color: theme.tealDeep, fontSize: 12, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>
              {t('ui.news.removeName')}
            </button>
          </div>
        )}
      </header>

      {/* Hero image */}
      {article.hero_image_url && (
        <figure style={{ margin: '0 0 20px 0' }}>
          {/* The page's main image: loaded first (fetchpriority), never lazily. */}
          <img src={article.hero_image_url} alt={article.hero_image_alt || ''} fetchpriority="high" decoding="async" style={{ width: '100%', height: 'auto', display: 'block' }} />
        </figure>
      )}

      {/* Body */}
      <div style={{ padding: '0 18px' }}>
        <div style={{ fontSize: 17, lineHeight: 1.7, color: '#1f2937' }}>
          {article.body ? (
            <ArticleBody value={article.body} textSize={17} />
          ) : (
            <p style={{ color: theme.textLight, fontStyle: 'italic' }}>{t('ui.news.noContent')}</p>
          )}
        </div>
      </div>

      {/* End mark */}
      <div style={{ textAlign: 'center', padding: '24px 0 8px' }}>
        <span aria-hidden="true" style={{ fontSize: 18, color: theme.tealDeep, fontWeight: 900 }}>■</span>
      </div>
      </article>

      {/* Readers report dangerous or misleading health content; a writer does not report their own story. */}
      {article.status === 'approved' && !isAuthor && (
        <div style={{ padding: '0 18px 4px', textAlign: 'right' }}>
          <ReportArticle article={article} user={user} isMobile={isMobile} onDone={(msg, type) => toast.show(msg, { type })} />
        </div>
      )}

      {/* Engagement row: the same component, order and shape as on the News list (NewsEngagementBar). Only a
          published story can be liked, shared, commented on or gifted; a writer previewing their own pending story
          sees none of it. */}
      {article.status === 'approved' && (
        <div style={{ padding: '0 18px', borderTop: `1px solid ${theme.border}`, borderBottom: `1px solid ${theme.border}`, margin: '8px 0' }}>
          <NewsEngagementBar
            article={article}
            user={user}
            mine={mine}
            commentsOpen={commentsOpen}
            onComments={() => setCommentsOpen((o) => !o)}
            onGift={openGift}
            onChange={(answer) => applyEngagement(article.id, answer)}
            shareOpen={shareOpen}
            onShareOpenChange={setShareOpen}
          />
        </div>
      )}

      <Toast msg={toast.msg} type={toast.type} />

      {article.status === 'approved' && commentsOpen && (
        <NewsComments
          newsId={article.id}
          user={user}
          toast={toast}
          onCountChange={commentCountChanged}
          autoFocus={searchParams.get('comments') === '1' && !!user}
        />
      )}

      {/* Gift panel */}
      {/* Gifts go to a writer the reader picks (the lead writer by default), through the coin ledger (send_gift). */}
      {gifting && article.status === 'approved' && (
        <GiftPanel newsId={article.id} recipients={authors.filter((a) => a.id)} onClose={() => setGifting(false)} onSent={giftSent} />
      )}

      <ConfirmDialog
        show={leaveOpen}
        onClose={() => !leaving && setLeaveOpen(false)}
        onConfirm={leaveByline}
        title={text('ui.news.removeNameTitle')}
        consequence={text('ui.news.removeNameBody')}
        confirmLabel={leaving ? text('ui.news.removing') : text('ui.news.removeName')}
        cancelLabel={text('ui.common.cancel')}
      />

      {article.author_id && article.status === 'approved' && <SupportPrompt onGift={openGift} creatorName="this article" />}

      {/* More news (mobile inline; desktop shows this in the sidebar instead) */}
      {isMobile && more.length > 0 && (
        <div style={{ borderTop: `8px solid ${theme.bg}`, marginTop: 12, padding: '16px 18px' }}>
          <h2 style={{ margin: '0 0 12px 0', fontFamily: theme.fontFamily, fontSize: 12, fontWeight: 800, letterSpacing: '0.08em', color: theme.tealDeep, textTransform: 'uppercase' }}>{t('ui.news.more')}</h2>
          {more.map((m) => (
            <Link key={m.id} to={newsPath(m)} style={{ textDecoration: 'none', color: 'inherit', display: 'flex', gap: 12, padding: '10px 0', borderBottom: `1px solid ${theme.border}` }}>
              <div style={{ flex: 1 }}>
                <h3 style={{ margin: '0 0 4px 0', fontSize: 15, fontWeight: 800, color: theme.navy, lineHeight: 1.25 }}>{m.headline}</h3>
                <p style={{ margin: 0, fontFamily: theme.fontFamily, fontSize: 11, color: theme.textLight }}>{formatDate(m.published_at || m.created_at)}</p>
              </div>
              {m.hero_image_url && (
                <div style={{ width: 74, height: 74, borderRadius: 6, flexShrink: 0, background: `url(${m.hero_image_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
              )}
            </Link>
          ))}
        </div>
      )}

      {isMobile && <BottomNav />}
    </div>
  )

  if (isMobile) return bodyContent

  return (
    <AppShell
      user={user}
      myUsername={myUsername}
      myAvatar={myAvatar}
      unreadNotifs={unreadNotifs}
      rightSidebar={sidebarContent}
    >
      {bodyContent}
    </AppShell>
  )
}

export default NewsArticle
