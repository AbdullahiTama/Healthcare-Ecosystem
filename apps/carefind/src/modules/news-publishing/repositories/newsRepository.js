import { supabase } from '../../../config/supabaseClient'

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
        .select('id, headline, subtitle, hero_image_url, published_at, created_at, status, author_id, profiles!news_author_id_fkey(full_name, display_name)')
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
    async updateMyArticle({ id, expectedVersion, headline, subtitle, body, heroImageUrl, contactPhone, contactEmail }) {
      const { data, error } = await client.rpc('update_my_news', {
        p_id: id,
        p_expected_version: expectedVersion,
        p_headline: headline,
        p_subtitle: subtitle,
        p_body: body,
        p_hero_image_url: heroImageUrl,
        p_contact_phone: contactPhone,
        p_contact_email: contactEmail,
      })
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
      const { data, error } = await client
        .from('news')
        .select('id, headline, subtitle, body, hero_image_url, published_at, created_at, status, author_id, view_count, profiles!news_author_id_fkey(full_name, display_name, verification_label, is_verified)')
        .eq('id', id)
        .maybeSingle()
      if (error) throw error
      return data || null
    },

    async getMoreApprovedNews(excludeId) {
      const { data, error } = await client
        .from('news')
        .select('id, headline, hero_image_url, published_at, created_at')
        .eq('status', 'approved')
        .neq('id', excludeId)
        .order('published_at', { ascending: false })
        .limit(4)
      if (error) throw error
      return data || []
    },

    async insertArticle(article) {
      const { error } = await client.from('news').insert(article)
      if (error) throw error
    },

    async getReactionsByNewsId(newsId) {
      const { data, error } = await client
        .from('news_reactions')
        .select('id, user_id')
        .eq('news_id', newsId)
      if (error) throw error
      return data || []
    },

    async getReactionForUser(newsId, userId) {
      const { data, error } = await client
        .from('news_reactions')
        .select('id')
        .eq('news_id', newsId)
        .eq('user_id', userId)
        .maybeSingle()
      if (error) throw error
      return data || null
    },

    async addReaction(newsId, userId) {
      const { error } = await client
        .from('news_reactions')
        .insert({ news_id: newsId, user_id: userId })
      if (error) throw error
    },

    async removeReaction(newsId, userId) {
      const { error } = await client
        .from('news_reactions')
        .delete()
        .eq('news_id', newsId)
        .eq('user_id', userId)
      if (error) throw error
    },

    async getCommentsByNewsId(newsId) {
      const { data, error } = await client
        .from('news_comments')
        .select('id, content, created_at, user_id, profiles(full_name, display_name, is_verified, specialty, verification_label)')
        .eq('news_id', newsId)
        .order('created_at', { ascending: true })
      if (error) throw error
      return data || []
    },

    async addComment(newsId, userId, content) {
      const { error } = await client
        .from('news_comments')
        .insert({ news_id: newsId, user_id: userId, content })
      if (error) throw error
    },

    async deleteComment(commentId, userId) {
      const { error } = await client
        .from('news_comments')
        .delete()
        .eq('id', commentId)
        .eq('user_id', userId)
      if (error) throw error
    },

    async getRepostsByNewsId(newsId) {
      const { data, error } = await client
        .from('news_reposts')
        .select('id, user_id')
        .eq('news_id', newsId)
      if (error) throw error
      return data || []
    },

    async addRepost(newsId, userId) {
      const { data, error } = await client
        .from('news_reposts')
        .insert({ news_id: newsId, user_id: userId })
        .select()
        .maybeSingle()
      if (error) throw error
      return data || null
    },

    async removeRepost(repostId) {
      const { error } = await client
        .from('news_reposts')
        .delete()
        .eq('id', repostId)
      if (error) throw error
    },

    async getSavedNewsForUser(newsId, userId) {
      const { data, error } = await client
        .from('saved_news')
        .select('id')
        .eq('news_id', newsId)
        .eq('user_id', userId)
        .maybeSingle()
      if (error) throw error
      return data || null
    },

    async addSavedNews(newsId, userId) {
      const { error } = await client
        .from('saved_news')
        .insert({ news_id: newsId, user_id: userId })
      if (error) throw error
    },

    async removeSavedNews(newsId, userId) {
      const { error } = await client
        .from('saved_news')
        .delete()
        .eq('news_id', newsId)
        .eq('user_id', userId)
      if (error) throw error
    },

  }
}

export const newsRepository = createNewsRepository()
