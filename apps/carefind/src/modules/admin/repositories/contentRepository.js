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
  }
}

export const contentRepository = createContentRepository()
