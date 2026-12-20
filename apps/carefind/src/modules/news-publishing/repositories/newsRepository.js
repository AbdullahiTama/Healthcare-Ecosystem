import { supabase } from '../../../config/supabaseClient'
import { pickerItem } from '../../../lib/newsAuthors.js'
import { pickRelated } from '../../../lib/seo/newsSeo.js'
import { isMissingColumn } from '../../../lib/dbErrors.js'
import { fileReport } from '../../../lib/healthContent.js'

// Co-authors in byline order, with the profile fields a byline shows (news_contributors, RLS: published stories, or
// the caller's own). One foreign key to profiles, so the embed is unambiguous.
const CREDITS = 'news_contributors(user_id, position, display_name, profiles(id, full_name, display_name, avatar_url, is_verified, verification_label, specialty))'

// The engagement counts on a story, kept by database triggers (carefind_20270305_news_engagement.sql).
const ENGAGEMENT_COLS = 'like_count, comment_count, share_count, repost_count, view_count, gift_count'

// The editor's search and social values (carefind_20270306_news_seo.sql). Until that migration is applied the
// database answers "column does not exist" (42703); the story is then read without them and the page uses the
// generated values, so the article never breaks on the missing columns.
const SEO_COLS = 'seo_title, seo_description, seo_keywords'
// The main image's description (carefind_20270308_news_hero_alt.sql), read the same way, a step after the SEO columns:
// each step is dropped in turn while the database does not have it yet.
// The article's content label (carefind_20270414_referrals_and_health_content.sql), dropped first while it is missing.
export const LABEL_COLS = 'content_label, label_source_name, label_source_url, sponsor_name, clinical_reviewer_id, clinical_reviewed_at'
const OPTIONAL_STEPS = [`${LABEL_COLS}, ${SEO_COLS}, hero_image_alt, `, `${SEO_COLS}, hero_image_alt, `, `${SEO_COLS}, `, '']

// A writer's function called with the main image's description. Before carefind_20270308 the function has no
// p_hero_image_alt and PostgREST cannot find it (PGRST202); the call is then made again without it, so writing keeps
// working and the description waits for the migration (there is nowhere to keep it until then). The database rule
// that a main image needs a description arrives with the same migration, so the retry can never skip it.
async function rpcWithHeroAlt(client, fn, params, heroImageAlt) {
  const alt = typeof heroImageAlt === 'string' && heroImageAlt.trim() ? heroImageAlt : null
  if (!alt) return client.rpc(fn, params)
  const res = await client.rpc(fn, { ...params, p_hero_image_alt: alt })
  if (res.error?.code === 'PGRST202') {
    console.warn(`[news] ${fn} does not take a main image description yet (carefind_20270308 not applied); saved without it`)
    return client.rpc(fn, params)
  }
  return res
}

// Comment threads per page (A87). Today's largest story has 19 comments, so most stories load in one page.
export const COMMENT_PAGE_SIZE = 20
const COMMENT_COLS = 'id, news_id, content, created_at, user_id, parent_id, deleted_at, profiles!news_comments_user_id_fkey(full_name, display_name, avatar_url, is_verified, specialty, verification_label)'

export function createNewsRepository({ client = supabase } = {}) {
  return {
    async markNewsSeen(userId) {
      const { error } = await client
        .from('profiles')
        .update({ news_last_seen: new Date().toISOString() })
        .eq('id', userId)
      if (error) throw error
    },

    async getApprovedNews() {
      const { data, error } = await client
        .from('news')
        .select(`id, headline, subtitle, hero_image_url, published_at, created_at, status, author_id, ${ENGAGEMENT_COLS}, profiles!news_author_id_fkey(full_name, display_name), ${CREDITS}`)
        .eq('status', 'approved')
        .order('published_at', { ascending: false })
        .limit(40)
      if (error) throw error
      return data || []
    },

    // The author's stories that are not published: pending (with their place in the queue elsewhere) and rejected
    // (with the editor's reason). RLS returns only the caller's own unpublished rows.
    async getPendingNewsByAuthor(authorId) {
      const { data, error } = await client
        .from('news')
        .select('id, headline, status, created_at, submitted_at, rejection_reason, content_version')
        .eq('author_id', authorId)
        .neq('status', 'approved')
        .order('submitted_at', { ascending: false })
      if (error) throw error
      return data || []
    },

    // One of the caller's own stories with its contact details, for editing (get_my_news_draft).
    async getMyDraft(id) {
      const { data, error } = await client.rpc('get_my_news_draft', { p_id: id })
      if (error) throw error
      return data
    },

    // Saves the author's edit of a pending or rejected story; a rejected one goes back to the queue. Refused when
    // the story changed since it was opened (expectedVersion), or once it is published (update_my_news).
    // contributors: co-author ids in byline order; undefined leaves the list as it is. heroImageAlt: the main image's
    // description, required by the database when the image or its description changes (carefind_20270308).
    async updateMyArticle({ id, expectedVersion, headline, subtitle, body, heroImageUrl, heroImageAlt, contactPhone, contactEmail, contributors }) {
      const { data, error } = await rpcWithHeroAlt(client, 'update_my_news', {
        p_id: id,
        p_expected_version: expectedVersion,
        p_headline: headline,
        p_subtitle: subtitle,
        p_body: body,
        p_hero_image_url: heroImageUrl,
        p_contact_phone: contactPhone,
        p_contact_email: contactEmail,
        p_contributors: contributors === undefined ? null : contributors,
      }, heroImageAlt)
      if (error) throw error
      return data
    },

    // A new story and its co-authors, saved together or not at all (submit_news). Every rule of a submission is
    // applied by the database; a refusal explains itself in words meant for the writer.
    async submitArticle({ headline, subtitle, body, heroImageUrl, heroImageAlt, contactPhone, contactEmail, contributors = [] }) {
      const { data, error } = await rpcWithHeroAlt(client, 'submit_news', {
        p_headline: headline,
        p_subtitle: subtitle,
        p_body: body,
        p_hero_image_url: heroImageUrl,
        p_contact_phone: contactPhone,
        p_contact_email: contactEmail,
        p_contributors: contributors,
      }, heroImageAlt)
      if (error) throw error
      return data
    },

    // Members a writer can credit, found by name (search_news_contributors: signed-in callers, 10 at most).
    async searchContributors(query) {
      const { data, error } = await client.rpc('search_news_contributors', { p_query: query })
      if (error) throw error
      return (data || []).map(pickerItem)
    },

    // A credited member removes their own name from a story (leave_news_byline).
    async leaveByline(id) {
      const { data, error } = await client.rpc('leave_news_byline', { p_id: id })
      if (error) throw error
      return data
    },

    // { total_pending, mine: [{ id, position }] }: everyone's pending stories counted, only the caller's listed.
    async getQueueInfo() {
      const { data, error } = await client.rpc('news_queue_info')
      if (error) throw error
      return data || { total_pending: 0, mine: [] }
    },

    async getArticleById(id) {
      const read = (extra) => client
        .from('news')
        .select(`id, headline, subtitle, body, hero_image_url, published_at, created_at, updated_at, status, author_id, ${ENGAGEMENT_COLS}, ${extra}profiles!news_author_id_fkey(id, full_name, display_name, avatar_url, verification_label, specialty, is_verified), ${CREDITS}`)
        .eq('id', id)
        .maybeSingle()
      let res
      for (const extra of OPTIONAL_STEPS) {
        res = await read(extra)
        if (!res.error || !isMissingColumn(res.error)) break
      }
      if (res.error) throw res.error
      return res.data || null
    },

    // The public profile of the clinician who reviewed an article (null if it no longer exists).
    async getReviewer(profileId) {
      if (!profileId) return null
      const { data, error } = await client.from('profiles')
        .select('id, display_name, full_name, verification_label, is_verified').eq('id', profileId).maybeSingle()
      if (error) throw error
      return data || null
    },

    // Reports a published article. Returns 'sent', 'already' or 'unavailable' (lib/healthContent.js fileReport).
    async reportArticle(newsId, userId, reason) {
      return fileReport(client, { userId, newsId, reason })
    },

    // Other published stories for the end of an article (D20): the same lead writer's latest first, then the newest;
    // the same rule as the server-rendered page (api/_handlers/seo.js), so readers and crawlers see the same links.
    async getMoreApprovedNews(excludeId, authorId = null, limit = 4) {
      const latest = (byAuthor) => {
        let q = client
          .from('news')
          .select('id, headline, hero_image_url, published_at, created_at')
          .eq('status', 'approved')
          .neq('id', excludeId)
        if (byAuthor) q = q.eq('author_id', byAuthor)
        return q.order('published_at', { ascending: false }).limit(byAuthor ? 3 : limit)
      }
      const [mine, newest] = await Promise.all([authorId ? latest(authorId) : { data: [], error: null }, latest(null)])
      if (newest.error) throw newest.error
      // The writer's own list is a bonus: if it fails, the newest stories are still shown.
      if (mine.error) console.error('[news] could not load the writer\'s other stories:', mine.error)
      return pickRelated(mine.error ? [] : mine.data, newest.data, limit)
    },

    // Published stories by id, for the cards that point at them (a news repost in the community feed or on a
    // profile, the Saved Articles list). Unpublished or deleted stories are simply absent: callers show nothing.
    async getStoriesByIds(ids) {
      const wanted = [...new Set((ids || []).filter(Boolean))].slice(0, 100)
      if (wanted.length === 0) return {}
      const { data, error } = await client
        .from('news')
        .select(`id, headline, subtitle, hero_image_url, published_at, created_at, author_id, profiles!news_author_id_fkey(full_name, display_name), ${CREDITS}`)
        .in('id', wanted)
        .eq('status', 'approved')
      if (error) throw error
      return Object.fromEntries((data || []).map((n) => [n.id, n]))
    },

    // The story each news-repost feed row points at ({ postId: newsId }). Used where a posts query did not select
    // repost_of_news (profile grids); only rows already known to be news reposts are asked about, and those exist
    // only once carefind_20270305 is applied, so the column is always there when this runs.
    async getNewsRepostTargets(postIds) {
      const ids = [...new Set((postIds || []).filter(Boolean))].slice(0, 100)
      if (ids.length === 0) return {}
      const { data, error } = await client.from('posts').select('id, repost_of_news').in('id', ids)
      if (error) throw error
      return Object.fromEntries((data || []).filter((r) => r.repost_of_news).map((r) => [r.id, r.repost_of_news]))
    },

    // The reader's saved articles, newest save first (saved_news: own rows only, carefind_20270305 S2).
    async getSavedStories() {
      const { data, error } = await client
        .from('saved_news')
        .select(`id, created_at, news!inner(id, headline, subtitle, hero_image_url, published_at, created_at, status, author_id, ${ENGAGEMENT_COLS}, profiles!news_author_id_fkey(full_name, display_name), ${CREDITS})`)
        .order('created_at', { ascending: false })
        .limit(200)
      if (error) throw error
      return (data || []).map((r) => r.news).filter((n) => n && n.status === 'approved')
    },

    // ── Engagement (carefind_20270305_news_engagement.sql) ─────────────────────────────────────────────────────
    // Every change goes through a database function that checks the story is published, applies the throttles and
    // returns the authoritative counts, so the screen shows what the database holds rather than a local guess.

    // Like, bookmark or repost (on = true) or undo it. Returns { like_count, ..., liked, bookmarked, reposted }.
    async engage(newsId, action, on) {
      const { data, error } = await client.rpc('news_engage', { p_news: newsId, p_action: action, p_on: on })
      if (error) throw error
      return data
    },

    // Counts and the caller's own state for one story; null when the story is not visible to the caller.
    async getEngagement(newsId) {
      const { data, error } = await client.rpc('news_engagement', { p_news: newsId })
      if (error) throw error
      return data || null
    },

    // The caller's likes, bookmarks and reposts among a list of stories, keyed by story id (one call per list).
    async getMyEngagement(newsIds) {
      const ids = [...new Set(newsIds || [])].slice(0, 100)
      if (ids.length === 0) return {}
      const { data, error } = await client.rpc('my_news_engagement', { p_ids: ids })
      if (error) throw error
      return Object.fromEntries((data || []).map((r) => [r.news_id, { liked: !!r.liked, bookmarked: !!r.bookmarked, reposted: !!r.reposted }]))
    },

    // Counts a reader's view once a day (signed in: by account; signed out: by the browser key). Returns { counted, view_count }.
    async recordView(newsId, browserKey = null) {
      const { data, error } = await client.rpc('record_news_view', { p_news: newsId, p_browser_key: browserKey })
      if (error) throw error
      return data
    },

    // Call only after a share happened. channel: native | copy | whatsapp | x | facebook | linkedin | telegram | email.
    async recordShare(newsId, channel, browserKey = null) {
      const { data, error } = await client.rpc('record_news_share', { p_news: newsId, p_channel: channel, p_browser_key: browserKey })
      if (error) throw error
      return data
    },

    // One page of a story's visible comments (A87): up to `limit` top-level comments, oldest first, each with all its
    // replies (replies are one level deep), so a thread is never split across pages. Keyset paging on (created_at, id):
    // `after` is the previous page's cursor, so comments posted or deleted meanwhile neither repeat nor go missing.
    // Returns { rows, hasMore, cursor }; rows are flat, the screen nests them (threadComments). The profile embed names
    // its foreign key: news_comments has two to profiles, and an unnamed embed is ambiguous (CODE_AUDIT A84).
    async getComments(newsId, { after = null, limit = COMMENT_PAGE_SIZE } = {}) {
      let top = client
        .from('news_comments')
        .select(COMMENT_COLS)
        .eq('news_id', newsId)
        .is('parent_id', null)
      if (after?.created_at && after?.id) {
        // Quoted: timestamps contain "." and ":", which PostgREST reserves inside or().
        top = top.or(`created_at.gt."${after.created_at}",and(created_at.eq."${after.created_at}",id.gt.${after.id})`)
      }
      const { data, error } = await top
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(limit + 1)
      if (error) throw error
      const tops = (data || []).slice(0, limit)
      let replies = []
      if (tops.length) {
        const res = await client
          .from('news_comments')
          .select(COMMENT_COLS)
          .in('parent_id', tops.map((c) => c.id))
          .order('created_at', { ascending: true })
        if (res.error) throw res.error
        replies = res.data || []
      }
      const last = tops[tops.length - 1]
      return {
        rows: [...tops, ...replies],
        hasMore: (data || []).length > limit,
        cursor: last ? { created_at: last.created_at, id: last.id } : after,
      }
    },

    // Posts a comment, or a reply when parentId is given. The database trims and checks it and notifies the writer
    // (and the person replied to). Returns the new comment with its author's profile.
    async addComment(newsId, content, parentId = null) {
      const { data, error } = await client.rpc('add_news_comment', { p_news: newsId, p_content: content, p_parent: parentId })
      if (error) throw error
      return data
    },

    // Deletes the caller's own comment. One with replies is blanked so the replies stay. Returns { id, removed, comment_count }.
    async deleteComment(commentId) {
      const { data, error } = await client.rpc('delete_news_comment', { p_id: commentId })
      if (error) throw error
      return data
    },

  }
}

export const newsRepository = createNewsRepository()
