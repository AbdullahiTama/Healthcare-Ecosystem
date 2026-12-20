import { adminTransport } from './transport.js'

export function createContentRepository(transport = adminTransport) {
  return {
    async getPosts({ search = '', type = 'all', dateFrom = '', dateTo = '', limit = 50, offset = 0 } = {}) {
      const { data } = await transport.api('list_posts', { search, type, dateFrom, dateTo, limit, offset })
      return data || []
    },

    async deletePost(id) {
      return transport.api('delete_post', { id })
    },

    async getStories() {
      const { data } = await transport.query('stories', {
        select: '*',
        order: { column: 'created_at', ascending: false },
      })
      return data
    },

    async createStory({ title, body, imageUrl, bgColor }) {
      return transport.api('create_story', { title, body, imageUrl, bgColor })
    },

    async deleteStory(id) {
      return transport.api('delete_story', { id })
    },

    // News review (docs/carefind/CAREFIND_TECHNICAL_DECISIONS.md, D9). Every call needs the `news` admin permission;
    // review writes go through public.news_admin_review on the server.
    async listNews({ status = 'pending', search = '', page = 1, pageSize = 25 } = {}) {
      const { data, total, counts } = await transport.api('list_news', { status, search: search || undefined, page, pageSize })
      return { items: data || [], total: total || 0, counts: counts || { pending: 0, approved: 0, rejected: 0 } }
    },

    async getNewsDetail(id) {
      const { story, author, verifiedPhone, revisions, contributors } = await transport.api('get_news', { id })
      return { story, author: author || null, verifiedPhone: verifiedPhone || null, revisions: revisions || [], contributors: contributors || [] }
    },

    // fields: any of headline, subtitle, body, hero_image_url, contributors (member ids in byline order). expectedVersion: the content_version the editor opened.
    async saveNews(id, { fields, expectedVersion } = {}) {
      const { story } = await transport.api('update_news', { id, fields, expectedVersion })
      return story
    },

    async approveNews(id, { fields, expectedVersion } = {}) {
      const { story } = await transport.api('approve_news', { id, fields, expectedVersion })
      return story
    },

    async rejectNews(id, { reason, expectedVersion } = {}) {
      const { story } = await transport.api('reject_news', { id, reason, expectedVersion })
      return story
    },

    async deleteNews(id) {
      return transport.api('delete_news', { id })
    },

    // Health content label (Phase 11.3). label: news | official_public_health | clinician_reviewed | sponsored, with
    // sourceName + sourceUrl, reviewerId, or sponsorName. The database checks and stores it (news_set_content_label).
    async setNewsLabel(id, { label, sourceName, sourceUrl, reviewerId, sponsorName } = {}) {
      const { label: stored } = await transport.api('set_news_label', { id, label, sourceName, sourceUrl, reviewerId, sponsorName })
      return stored
    },

    // Verified professionals who may be named as an article's clinical reviewer.
    async listNewsReviewers() {
      const { data } = await transport.api('list_news_reviewers', {})
      return data || []
    },

    // Comment moderation (Phase 4). Hiding needs a reason, which the commenter is told; the server records who did it.
    async listNewsComments({ newsId, filter = 'visible', page = 1 } = {}) {
      const { comments, total, pageSize } = await transport.api('list_news_comments', { newsId: newsId || undefined, filter, page })
      return { items: comments || [], total: total || 0, pageSize: pageSize || 50 }
    },

    async moderateNewsComment(id, decision, reason) {
      const { result } = await transport.api('moderate_news_comment', { id, decision, reason: decision === 'hide' ? reason : undefined })
      return result
    },
  }
}

export const contentRepository = createContentRepository()
