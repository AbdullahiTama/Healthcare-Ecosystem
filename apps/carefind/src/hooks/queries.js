import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../config/supabaseClient'
import { healthcareRepository } from '../modules/healthcare-discovery/repositories'
import { attachOwnerProfiles } from '../modules/utils/sellerLookup'
import { fetchViewedStoryIds } from '../modules/social-feed/storyViews'
import { newsRepository } from '../modules/news-publishing/repositories'
import { FACILITY_PAGE_SIZE } from '../modules/healthcare-discovery/facilityTypes.js'
import { withNewsStories } from '../modules/news-publishing/newsReposts.js'

// ── Query Keys ───────────────────────────────────────────────────────────────
export const keys = {
  profile: (userId) => ['profile', userId],
  profilePosts: (userId) => ['profile', 'posts', userId],
  profileReviews: (subjectId) => ['profile', 'reviews', subjectId],
  profileStories: (userId) => ['profile', 'stories', userId],
  profilePlaylists: (ownerId) => ['profile', 'playlists', ownerId],
  followerCount: (userId) => ['profile', 'followers', userId],
  followingCount: (userId) => ['profile', 'following', userId],
  followStatus: (followerId, followingId) => ['follow', followerId, followingId],
  subscriptionAccess: (viewerId, creatorId) => ['subscription', viewerId, creatorId],
  consultationOffer: (professionalId) => ['consultation', 'offer', professionalId],
  consultationBooked: (viewerId, professionalId) => ['consultation', 'booked', viewerId, professionalId],
  myPosts: (userId) => ['myPosts', userId],
  savedPosts: (userId) => ['savedPosts', userId],
  myPlaylists: (userId) => ['myPlaylists', userId],
  myReviews: (userId) => ['myReviews', userId],
  myStories: (userId) => ['myStories', userId],
  myShows: (userId) => ['myShows', userId],
  walletBalance: (userId) => ['wallet', userId],
  walletData: (userId) => ['wallet', 'data', userId],
  transactions: (userId) => ['transactions', userId],
  banks: ['banks'],
  dashboardData: ['dashboard'],
  newsArticles: ['news', 'articles'],
  myPendingNews: (userId) => ['news', 'pending', userId],
  newsQueueInfo: (userId) => ['news', 'queue', userId],
  myNewsEngagement: (userId) => ['news', 'mine', userId],
  featured: ['featured'],
  searchResults: (params) => ['search', params],
  feedProfile: (userId) => ['feed', 'profile', userId],
  feedLatestNews: ['feed', 'latestNews'],
  feedUnreadNotifs: (userId) => ['feed', 'unreadNotifs', userId],
  feedLiveSessions: ['feed', 'liveSessions'],
  feedSeriesList: ['feed', 'seriesList'],
  feedPlatformLive: ['feed', 'platformLive'],
  postCount: (userId) => ['postCount', userId],
  ownedBusinesses: (userId) => ['businesses', 'owned', userId],
  approvedClaims: (userId) => ['claims', 'approved', userId],
  adminNews: ['admin', 'news'],
  adminOrders: ['admin', 'orders'],
}

// ── Profile Queries ──────────────────────────────────────────────────────────

export function useProfile(userId) {
  return useQuery({
    queryKey: keys.profile(userId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, full_name, display_name, is_verified, verification_label, location, website, avatar_url, cover_url, subscription_price, bio, show_followers, specialty, country')
        .eq('id', userId)
        .maybeSingle()
      if (error) throw error
      return data
    },
    enabled: !!userId,
    staleTime: 60_000,
  })
}

export function useProfilePosts(userId) {
  return useQuery({
    queryKey: keys.profilePosts(userId),
    queryFn: async () => {
      const { data: ownPosts } = await supabase
        .from('posts')
        .select('id, content, created_at, post_type, theme, image_url, image_urls, repost_of, user_id')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(60)

      const posts = await withNewsStories(ownPosts || [], newsRepository)
      const sourceIds = [...new Set(posts.filter(p => p.repost_of).map(p => p.repost_of))]
      if (sourceIds.length) {
        const { data: sources } = await supabase
          .from('posts')
          .select('id, content, created_at, post_type, theme, image_url, image_urls, user_id')
          .in('id', sourceIds)
        const byId = {}
        ;(sources || []).forEach(s => { byId[s.id] = s })
        return posts.map(p => p.repost_of ? { ...p, source: byId[p.repost_of] || null } : p)
      }
      return posts
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useProfileReviews(subjectId) {
  return useQuery({
    queryKey: keys.profileReviews(subjectId),
    queryFn: async () => {
      const { data } = await supabase
        .from('user_reviews')
        .select('id, rating, comment, created_at, user_id')
        .eq('subject_id', subjectId)
        .order('created_at', { ascending: false })

      const reviews = data || []
      const userIds = [...new Set(reviews.map(r => r.user_id).filter(Boolean))]
      const reviewers = {}
      if (userIds.length) {
        const { data: profs } = await supabase
          .from('profiles')
          .select('id, full_name, display_name, is_verified, specialty, verification_label')
          .in('id', userIds)
        ;(profs || []).forEach(pr => { reviewers[pr.id] = pr })
      }
      return { reviews, reviewers }
    },
    enabled: !!subjectId,
    staleTime: 30_000,
  })
}

export function useProfileStories(userId) {
  return useQuery({
    queryKey: keys.profileStories(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('stories')
        .select('id, title, body, image_url, bg_color, created_at, position, view_count')
        .eq('user_id', userId)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false })

      return (data || []).sort((a, b) => {
        const pa = a.position ?? Infinity
        const pb = b.position ?? Infinity
        if (pa !== pb) return pa - pb
        if ((b.view_count || 0) !== (a.view_count || 0)) return (b.view_count || 0) - (a.view_count || 0)
        return new Date(b.created_at) - new Date(a.created_at)
      })
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useProfilePlaylists(ownerId) {
  return useQuery({
    queryKey: keys.profilePlaylists(ownerId),
    queryFn: async () => {
      const { data } = await supabase
        .from('playlists')
        .select('id, title, description, created_at')
        .eq('owner_id', ownerId)
        .order('created_at', { ascending: false })
      return data || []
    },
    enabled: !!ownerId,
    staleTime: 60_000,
  })
}

export function useFollowerCount(userId) {
  return useQuery({
    queryKey: keys.followerCount(userId),
    queryFn: async () => {
      const { count } = await supabase
        .from('follows')
        .select('id', { count: 'exact', head: true })
        .eq('following_id', userId)
      return count || 0
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useFollowingCount(userId) {
  return useQuery({
    queryKey: keys.followingCount(userId),
    queryFn: async () => {
      const { count } = await supabase
        .from('follows')
        .select('id', { count: 'exact', head: true })
        .eq('follower_id', userId)
      return count || 0
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useFollowStatus(followerId, followingId) {
  return useQuery({
    queryKey: keys.followStatus(followerId, followingId),
    queryFn: async () => {
      const { data } = await supabase
        .from('follows')
        .select('id')
        .eq('follower_id', followerId)
        .eq('following_id', followingId)
        .maybeSingle()
      return !!data
    },
    enabled: !!followerId && !!followingId && followerId !== followingId,
    staleTime: 60_000,
  })
}

// ── Subscription Queries ─────────────────────────────────────────────────────

export function useSubscriptionAccess(viewerId, creatorId) {
  return useQuery({
    queryKey: keys.subscriptionAccess(viewerId, creatorId),
    queryFn: async () => {
      if (!viewerId || !creatorId || viewerId === creatorId) return { active: false, sub: null }
      const { checkAccess } = await import('../modules/subscriptions-monetization/subscriptions.js')
      const res = await checkAccess(viewerId, creatorId)
      return { active: !!res.active, sub: res.sub || null }
    },
    enabled: !!viewerId && !!creatorId && viewerId !== creatorId,
    staleTime: 60_000,
  })
}

export function useConsultationOffer(professionalId) {
  return useQuery({
    queryKey: keys.consultationOffer(professionalId),
    queryFn: async () => {
      const { fetchConsultationOffer } = await import('../modules/subscriptions-monetization/consultations.js')
      return fetchConsultationOffer(professionalId)
    },
    enabled: !!professionalId,
    staleTime: 300_000,
  })
}

export function useConsultationBooked(viewerId, professionalId) {
  return useQuery({
    queryKey: keys.consultationBooked(viewerId, professionalId),
    queryFn: async () => {
      if (!viewerId || !professionalId || viewerId === professionalId) return false
      const { hasBookedConsultation } = await import('../modules/subscriptions-monetization/consultations.js')
      return hasBookedConsultation(viewerId, professionalId)
    },
    enabled: !!viewerId && !!professionalId && viewerId !== professionalId,
    staleTime: 60_000,
  })
}

// ── Profile Queries (Own Profile) ────────────────────────────────────────────

export function useMyPosts(userId) {
  return useQuery({
    queryKey: keys.myPosts(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('posts')
        .select('id, content, created_at, post_type, image_url, image_urls, repost_of, user_id')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(60)

      const posts = await withNewsStories(data || [], newsRepository)
      const sourceIds = [...new Set(posts.filter(p => p.repost_of).map(p => p.repost_of))]
      const sourceAuthors = {}
      if (sourceIds.length) {
        const { data: sources } = await supabase
          .from('posts')
          .select('id, content, created_at, post_type, image_url, image_urls, user_id')
          .in('id', sourceIds)
        const byId = {}
        ;(sources || []).forEach(s => { byId[s.id] = s })

        const authorIds = [...new Set((sources || []).map(s => s.user_id).filter(Boolean))]
        if (authorIds.length) {
          const { data: authors } = await supabase
            .from('profiles')
            .select('id, display_name, full_name, is_verified')
            .in('id', authorIds)
          ;(authors || []).forEach(a => { sourceAuthors[a.id] = a })
        }

        return {
          posts: posts.map(p => p.repost_of ? { ...p, source: byId[p.repost_of] || null } : p),
          sourceAuthors,
        }
      }
      return { posts, sourceAuthors }
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useSavedPosts(userId) {
  return useQuery({
    queryKey: keys.savedPosts(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('saved_posts')
        .select('post_id, posts(id, content, created_at, post_type, image_url, image_urls, repost_of, user_id)')
        .eq('user_id', userId)
        .limit(60)

      const posts = (data || []).map(s => s.posts).filter(Boolean)
      const sourceIds = [...new Set(posts.filter(p => p.repost_of).map(p => p.repost_of))]
      const sourceAuthors = {}
      if (sourceIds.length) {
        const { data: sources } = await supabase
          .from('posts')
          .select('id, content, created_at, post_type, image_url, image_urls, user_id')
          .in('id', sourceIds)
        const byId = {}
        ;(sources || []).forEach(s => { byId[s.id] = s })

        const authorIds = [...new Set((sources || []).map(s => s.user_id).filter(Boolean))]
        if (authorIds.length) {
          const { data: authors } = await supabase
            .from('profiles')
            .select('id, display_name, full_name, is_verified')
            .in('id', authorIds)
          ;(authors || []).forEach(a => { sourceAuthors[a.id] = a })
        }

        return {
          posts: posts.map(p => p.repost_of ? { ...p, source: byId[p.repost_of] || null } : p),
          sourceAuthors,
        }
      }
      return { posts, sourceAuthors }
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useMyPlaylists(userId) {
  return useQuery({
    queryKey: keys.myPlaylists(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('playlists')
        .select('id, title, description, created_at')
        .eq('owner_id', userId)
        .order('created_at', { ascending: false })
      return data || []
    },
    enabled: !!userId,
    staleTime: 60_000,
  })
}

export function useMyReviews(userId) {
  return useQuery({
    queryKey: keys.myReviews(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('user_reviews')
        .select('id, rating, comment, created_at, user_id')
        .eq('subject_id', userId)
        .order('created_at', { ascending: false })

      const reviews = data || []
      const userIds = [...new Set(reviews.map(r => r.user_id).filter(Boolean))]
      const reviewers = {}
      if (userIds.length) {
        const { data: profs } = await supabase
          .from('profiles')
          .select('id, full_name, display_name, is_verified, specialty, verification_label')
          .in('id', userIds)
        ;(profs || []).forEach(pr => { reviewers[pr.id] = pr })
      }
      return { reviews, reviewers }
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useMyStories(userId) {
  return useQuery({
    queryKey: keys.myStories(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('stories')
        .select('id, title, body, image_url, bg_color, created_at, position, view_count')
        .eq('user_id', userId)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false })

      return (data || []).sort((a, b) => {
        const pa = a.position ?? Infinity
        const pb = b.position ?? Infinity
        if (pa !== pb) return pa - pb
        if ((b.view_count || 0) !== (a.view_count || 0)) return (b.view_count || 0) - (a.view_count || 0)
        return new Date(b.created_at) - new Date(a.created_at)
      })
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useMyShows(userId) {
  return useQuery({
    queryKey: keys.myShows(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('live_shows')
        .select('id, title, status, scheduled_at, trailer_url, host_id')
        .eq('host_id', userId)
        .in('status', ['live', 'scheduled', 'ended'])
        .order('scheduled_at', { ascending: true })
      return data || []
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useWalletBalance(userId) {
  return useQuery({
    queryKey: keys.walletBalance(userId),
    queryFn: async () => {
      const { data } = await supabase
        .from('wallets')
        .select('balance')
        .eq('user_id', userId)
        .maybeSingle()
      return data?.balance ?? 0
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useWalletData(userId) {
  return useQuery({
    queryKey: keys.walletData(userId),
    queryFn: async () => {
      let { data: wallet } = await supabase
        .from('wallets').select('*').eq('user_id', userId).maybeSingle()
      if (!wallet) {
        const { data: newWallet } = await supabase
          .from('wallets').insert({ user_id: userId, balance: 0 }).select().single()
        wallet = newWallet
      }
      return wallet
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useTransactions(userId) {
  return useQuery({
    queryKey: keys.transactions(userId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('transactions').select('*').eq('user_id', userId)
        .order('created_at', { ascending: false }).limit(20)
      if (error) throw error
      return data || []
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useBanks() {
  return useQuery({
    queryKey: keys.banks,
    queryFn: async () => {
      const res = await fetch('/api/banks')
      if (!res.ok) throw new Error('Failed to load banks')
      return res.json()
    },
    staleTime: 300_000,
  })
}

const BUSINESSES_COLUMNS = 'id,name,owner_name,owner_email,status,ecommerce_enabled,created_at,category,state,plan'
const AGENTS_COLUMNS = 'id,full_name,email,name,contact_email,status,created_at,tier,state'
const APPLICATIONS_COLUMNS = 'id,applicant_name,applicant_email,type,status,submitted_at,created_at,details'

function getData(res) {
  if (!res) return []
  if (Array.isArray(res.data)) return res.data
  if (Array.isArray(res)) return res
  return []
}

export function useDashboardData() {
  return useQuery({
    queryKey: keys.dashboardData,
    queryFn: async () => {
      const [bizRes, teamsRes, agentsRes, appsRes] = await Promise.all([
        supabase.from('businesses').select(BUSINESSES_COLUMNS).order('created_at', { ascending: false }).limit(100),
        supabase.from('admin_team_members').select('id').limit(1000),
        supabase.from('agents').select(AGENTS_COLUMNS).eq('status', 'pending').order('created_at', { ascending: false }).limit(5),
        supabase.from('applications').select(APPLICATIONS_COLUMNS).eq('type', 'agent').eq('status', 'pending').order('created_at', { ascending: false }).limit(5),
      ])
      if (bizRes.error) throw new Error(bizRes.error.message || 'Failed to load businesses')
      const bizData = getData(bizRes)
      const teamsCount = teamsRes && !teamsRes.error ? (typeof teamsRes.count === 'number' ? teamsRes.count : getData(teamsRes).length) : 0
      const agentsData = !agentsRes || agentsRes.error ? [] : getData(agentsRes).slice(0, 5)
      const appsData = !appsRes || appsRes.error ? [] : getData(appsRes).slice(0, 5)

      const total = bizRes.count != null ? bizRes.count : bizData.length
      const pending = bizData.filter(b => b.status === 'pending').length
      const active = bizData.filter(b => b.status === 'active').length
      const ecommerce = bizData.filter(b => b.ecommerce_enabled === true).length
      const pendingBusinesses = bizData.filter(b => b.status === 'pending').slice(0, 5)

      const seen = new Set()
      const pendingAgents = [
        ...agentsData.map(a => ({ id: a.id, name: a.full_name || a.name || a.email || a.contact_email || 'Agent', email: a.email || a.contact_email || '', source: 'agents', created_at: a.created_at })),
        ...appsData.map(a => ({ id: a.id, name: a.applicant_name || a.applicant_email || 'Applicant', email: a.applicant_email || '', source: 'applications', created_at: a.submitted_at || a.created_at })),
      ].filter(it => { if (seen.has(it.id)) return false; seen.add(it.id); return true }).slice(0, 5)

      return { stats: { total, pending, active, teams: teamsCount, ecommerce }, pendingBusinesses, pendingAgents }
    },
    staleTime: 30 * 1000,
  })
}

export function useOwnedBusinesses(userId) {
  return useQuery({
    queryKey: keys.ownedBusinesses(userId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('businesses')
        .select('id, name, business_type, cover_url, visible_on_carefind')
        .eq('owner_id', userId)
      if (error) throw error
      return data || []
    },
    enabled: !!userId,
    staleTime: 60_000,
  })
}

export function usePostCount(userId) {
  return useQuery({
    queryKey: keys.postCount(userId),
    queryFn: async () => {
      const { count } = await supabase
        .from('posts')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
      return count || 0
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useApprovedClaims(userId) {
  return useQuery({
    queryKey: keys.approvedClaims(userId),
    queryFn: async () => {
      const { data: claims } = await supabase
        .from('staff_claims')
        .select('id, staff_id, status, staff:staff_id(id, full_name, public_title, business_id)')
        .eq('user_id', userId)
        .eq('status', 'approved')

      const list = claims || []
      const bizIds = [...new Set(list.map(c => c.staff?.business_id).filter(Boolean))]
      const bizMap = {}
      if (bizIds.length) {
        const { data: bizzes } = await supabase
          .from('carefind_businesses')
          .select('id, name')
          .in('id', bizIds)
        ;(bizzes || []).forEach(b => { bizMap[b.id] = b.name })
      }

      return list.map(c => ({
        ...c,
        businessName: c.staff?.business_id ? (bizMap[c.staff.business_id] || 'Company') : 'Company',
      }))
    },
    enabled: !!userId,
    staleTime: 60_000,
  })
}

// ── Mutations ─────────────────────────────────────────────────────────────────

export function useToggleFollow() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ followerId, followingId, isFollowing }) => {
      if (isFollowing) {
        await supabase.from('follows').delete().eq('follower_id', followerId).eq('following_id', followingId)
      } else {
        await supabase.from('follows').insert({ follower_id: followerId, following_id: followingId })
      }
      return !isFollowing
    },
    onSuccess: (_, { followerId, followingId }) => {
      qc.invalidateQueries({ queryKey: keys.followStatus(followerId, followingId) })
      qc.invalidateQueries({ queryKey: keys.followerCount(followingId) })
    },
  })
}

export function usePostReview(subjectId) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ userId, rating, comment }) => {
      const { error } = await supabase.from('user_reviews').insert({
        subject_id: subjectId,
        user_id: userId,
        rating,
        comment: comment?.trim() || null,
      })
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.profileReviews(subjectId) })
    },
  })
}

// ── News Queries ─────────────────────────────────────────────────────────────

export function useNewsArticles() {
  return useQuery({
    queryKey: keys.newsArticles,
    queryFn: () => newsRepository.getApprovedNews(),
    staleTime: 2 * 60_000,
  })
}

// Published stories by id ({ [id]: story }), for news reposts in the feed and on profiles.
export function useNewsStories(ids) {
  const wanted = [...new Set((ids || []).filter(Boolean))].sort()
  return useQuery({
    queryKey: ['news', 'byIds', wanted.join(',')],
    queryFn: () => newsRepository.getStoriesByIds(wanted),
    enabled: wanted.length > 0,
    staleTime: 5 * 60_000,
  })
}

// The reader's saved articles (Saved page, Articles tab).
export function useSavedStories(userId) {
  return useQuery({
    queryKey: ['news', 'saved', userId],
    queryFn: () => newsRepository.getSavedStories(),
    enabled: !!userId,
    // Bookmarks change on other screens (the News list and article page): read again each time the list opens.
    staleTime: 0,
  })
}

// The reader's likes, bookmarks and reposts on the stories of the list, in one call ({ [newsId]: { liked, ... } }).
export function useMyNewsEngagement(userId, newsIds) {
  const ids = (newsIds || []).filter(Boolean)
  return useQuery({
    queryKey: [...keys.myNewsEngagement(userId), ids.join(',')],
    queryFn: () => newsRepository.getMyEngagement(ids),
    enabled: !!userId && ids.length > 0,
    staleTime: 2 * 60_000,
  })
}

export function useMyPendingNews(userId) {
  return useQuery({
    queryKey: keys.myPendingNews(userId),
    queryFn: () => newsRepository.getPendingNewsByAuthor(userId),
    enabled: !!userId,
    staleTime: 60_000,
  })
}

const BASE_REVIEW_TIME_MIN = 30
const REVIEW_TIME_PER_ITEM_MIN = 15

function formatEstimatedTime(minutes) {
  if (minutes < 60) return `~${minutes} minutes`
  const hours = Math.ceil(minutes / 60)
  if (hours < 24) return `~${hours} hour${hours > 1 ? 's' : ''}`
  const days = Math.ceil(hours / 24)
  return `~${days} day${days > 1 ? 's' : ''}`
}

// Queue positions come from news_queue_info, which counts every pending story (RLS would show the writer only their
// own, so counting them here gave each writer position 1 of their own submissions: CODE_AUDIT A73, B5).
export function useNewsQueueInfo(userId) {
  return useQuery({
    queryKey: keys.newsQueueInfo(userId),
    queryFn: async () => {
      const info = await newsRepository.getQueueInfo()
      const userSubmissions = (info?.mine || []).map(({ id, position }) => {
        const estimatedMinutes = BASE_REVIEW_TIME_MIN + (position * REVIEW_TIME_PER_ITEM_MIN)
        return { id, position, estimatedMinutes, estimatedHours: Math.ceil(estimatedMinutes / 60), estimatedText: formatEstimatedTime(estimatedMinutes) }
      })
      return { totalPending: info?.total_pending || 0, userSubmissions }
    },
    enabled: !!userId,
    staleTime: 60_000,
  })
}

// ── Marketplace / Search Queries ─────────────────────────────────────────────

export function useFeatured() {
  return useQuery({
    queryKey: keys.featured,
    queryFn: async () => {
      const promos = await healthcareRepository.getFeaturedPromotions()
      if (promos.length > 0) return { items: promos, type: 'promo' }
      const prods = await healthcareRepository.getFeaturedProducts()
      return { items: prods.filter(p => p.list_on_carefind !== false), type: 'product' }
    },
    staleTime: 300_000,
  })
}

// Facilities (tab 'businesses') take `facilityType` (facilityTypes.js key), `bookableOnly` and `facilityLimit`, the number of
// rows wanted so far ("Show more" raises it). One extra row is read to know whether more exist. A failed read throws, so
// the screen can say so instead of showing "nothing found".
export function useSearchResults({ searchQuery, tab, stateFilter, saleType, specialtyFilter, userId, userCoords, facilityType = '', bookableOnly = false, facilityLimit = FACILITY_PAGE_SIZE }) {
  // Products (CODE_AUDIT A51) and facilities (A148) are ranked nearest first. The location is rounded to about 100 m for
  // the cache key, so small GPS movements do not refetch; it is sent only for those two tabs.
  const near = (tab === 'products' || tab === 'businesses') && userCoords && Number.isFinite(Number(userCoords.lat)) && Number.isFinite(Number(userCoords.lng))
    ? { lat: Math.round(Number(userCoords.lat) * 1000) / 1000, lng: Math.round(Number(userCoords.lng) * 1000) / 1000 }
    : null
  return useQuery({
    queryKey: keys.searchResults({ searchQuery, tab, stateFilter, saleType, specialtyFilter, near, facilityType, bookableOnly, facilityLimit }),
    // Keep the rows on screen while "Show more" loads the next page instead of flashing the skeleton. Only when nothing
    // but the page size changed: another tab or filter must show its own loading state, not the previous answer.
    placeholderData: (previous, previousQuery) => {
      const { facilityLimit: _prevLimit, ...prevRest } = previousQuery?.queryKey?.[1] || {}
      const { facilityLimit: _limit, ...rest } = { searchQuery, tab, stateFilter, saleType, specialtyFilter, near, facilityType, bookableOnly, facilityLimit }
      return previous && JSON.stringify(prevRest) === JSON.stringify(rest) ? previous : undefined
    },
    queryFn: async () => {
      const q = (searchQuery || '').trim()
      let products = [], businesses = [], professionals = [], proStories = [], proViewed = new Set(), filterCategories = ['all']
      let hasMoreBusinesses = false

      if (tab === 'products') {
        const data = await healthcareRepository.searchProducts(q, saleType, near)
        let list = data.filter(p => p.list_on_carefind !== false)
        if (stateFilter) list = list.filter(p => (p.seller_location || p.businesses?.state || p.businesses?.city || '').toLowerCase().includes(stateFilter.toLowerCase()))
        list = await attachOwnerProfiles(list)
        products = list
        const cats = new Set(list.map(p => p.category).filter(Boolean))
        filterCategories = ['all', ...Array.from(cats)]
      } else if (tab === 'businesses') {
        // Ranked on the server, nearest first when located (A148). One page holds at most 100, so "Show more" past that
        // reads the rest in further pages; one row beyond facilityLimit says whether more exist.
        const wanted = facilityLimit + 1
        const rows = []
        while (rows.length < wanted) {
          const limit = Math.min(100, wanted - rows.length)
          const page = await healthcareRepository.searchBusinesses({ q, place: stateFilter, type: facilityType, bookableOnly, userCoords: near, limit, offset: rows.length })
          rows.push(...page)
          if (page.length < limit) break
        }
        hasMoreBusinesses = rows.length > facilityLimit
        businesses = rows.slice(0, facilityLimit)
      } else if (tab === 'professionals') {
        const data = await healthcareRepository.searchVerifiedProfiles(q, specialtyFilter, stateFilter)
        professionals = data
        const ids = data.map(p => p.id)
        if (ids.length) {
          const rows = await healthcareRepository.getActiveStoriesByUsers(ids)
          proStories = rows || []
          if (proStories.length && userId) {
            proViewed = await fetchViewedStoryIds(supabase, proStories.map(x => x.id))
          }
        }
      }

      // Log search (fire-and-forget)
      if (q || stateFilter || specialtyFilter || facilityType) {
        healthcareRepository.logSearch({ query: q || null, category: tab, user_id: userId || null, results_count: products.length || businesses.length || professionals.length, found: (products.length || businesses.length || professionals.length) > 0 }).catch(() => {})
      }

      return { products, businesses, hasMoreBusinesses, professionals, proStories, proViewed, filterCategories }
    },
    enabled: tab !== 'shop',
    staleTime: 30_000,
  })
}

// ── Feed Ancillary Queries ───────────────────────────────────────────────────

export function useFeedProfile(userId) {
  return useQuery({
    queryKey: keys.feedProfile(userId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('full_name, display_name, phone, is_verified, verification_label, avatar_url')
        .eq('id', userId)
        .maybeSingle()
      if (error) throw error
      return data
    },
    enabled: !!userId,
    staleTime: 2 * 60_000,
  })
}

export function useLatestNews() {
  return useQuery({
    queryKey: keys.feedLatestNews,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('news')
        .select('id, headline, hero_image_url, published_at')
        .eq('status', 'approved')
        .order('published_at', { ascending: false })
        .limit(6)
      if (error) throw error
      return data || []
    },
    staleTime: 2 * 60_000,
  })
}

export function useUnreadNotifs(userId) {
  return useQuery({
    queryKey: keys.feedUnreadNotifs(userId),
    queryFn: async () => {
      const { count, error } = await supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('recipient_id', userId)
        .eq('read', false)
      if (error) throw error
      return count || 0
    },
    enabled: !!userId,
    staleTime: 30_000,
  })
}

export function useLiveSessions() {
  return useQuery({
    queryKey: keys.feedLiveSessions,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('live_sessions')
        .select('*, profiles(full_name, display_name, specialty)')
        .eq('status', 'live')
        .order('started_at', { ascending: false })
        .limit(5)
      if (error) throw error
      return data || []
    },
    staleTime: 30_000,
  })
}

export function useSeriesList() {
  return useQuery({
    queryKey: keys.feedSeriesList,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('playlists')
        .select('id, title, description, owner_id, created_at')
        .order('created_at', { ascending: false })
        .limit(30)
      if (error) throw error
      return data || []
    },
    staleTime: 2 * 60_000,
  })
}

export function usePlatformLive() {
  return useQuery({
    queryKey: keys.feedPlatformLive,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('live_shows')
        .select('id, title')
        .eq('status', 'live')
        .eq('is_platform', true)
        .order('started_at', { ascending: false })
        .limit(1)
      if (error) throw error
      return data && data[0] ? data[0] : null
    },
    staleTime: 30_000,
  })
}

// ── Admin Queries ─────────────────────────────────────────────────────────────

// One page of the News review list: stories in one status (pending by default), a headline/summary search, and the
// count in every status. Session errors are rethrown so the panel can ask the admin to sign in again.
export function useAdminNews({ enabled = true, status = 'pending', search = '', page = 1, pageSize = 25 } = {}) {
  return useQuery({
    queryKey: [...keys.adminNews, 'list', { status, search, page, pageSize }],
    queryFn: async () => {
      const { contentRepository } = await import('../modules/admin/repositories/contentRepository')
      return contentRepository.listNews({ status, search, page, pageSize })
    },
    enabled,
    placeholderData: (prev) => prev,
    staleTime: 15_000,
  })
}

// One story with its contact details, author, verified phone and revision history.
// Comments for moderation: one story's (newsId) or the newest across stories; visible, hidden or all.
export function useAdminNewsComments({ newsId = null, filter = 'visible', page = 1, enabled = true } = {}) {
  return useQuery({
    queryKey: [...keys.adminNews, 'comments', { newsId, filter, page }],
    queryFn: async () => {
      const { contentRepository } = await import('../modules/admin/repositories/contentRepository')
      return contentRepository.listNewsComments({ newsId, filter, page })
    },
    enabled,
    placeholderData: (prev) => prev,
    staleTime: 15_000,
  })
}

export function useAdminNewsDetail(id, enabled = true) {
  return useQuery({
    queryKey: [...keys.adminNews, 'detail', id],
    queryFn: async () => {
      const { contentRepository } = await import('../modules/admin/repositories/contentRepository')
      return contentRepository.getNewsDetail(id)
    },
    enabled: enabled && Boolean(id),
    staleTime: 0,
  })
}

/**
 * CareFind shop orders for the admin console, read from `shop_orders` — the one canonical order table.
 *
 * This deliberately does NOT swallow errors. The previous admin hooks used `.catch(() => ({ data: [] }))`, which made
 * a broken query indistinguishable from "no orders yet"; an operator looking for a paid order that had disappeared was
 * shown a clean empty table. Here a failure reaches `error` and the screen says so.
 *
 * Filtering, searching and paging are done by the server: the admin has 50+ live orders and more arriving, and a
 * client-side filter over a truncated page silently hides rows.
 */
export function useAdminOrders({ enabled = true, ...filters } = {}) {
  const { search = '', status = '', paymentStatus = '', vendorId = '', dateFrom = '', dateTo = '', page = 1, pageSize = 25 } = filters
  return useQuery({
    queryKey: [...keys.adminOrders, { search, status, paymentStatus, vendorId, dateFrom, dateTo, page, pageSize }],
    queryFn: async () => {
      const { callAdminAuth } = await import('../modules/admin/adminApi')
      const res = await callAdminAuth('list_shop_orders_filtered', {
        search: search || undefined,
        status: status || undefined,
        paymentStatus: paymentStatus || undefined,
        vendorId: vendorId || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        limit: pageSize,
        offset: (Math.max(1, page) - 1) * pageSize,
      })
      return { orders: res.data || [], count: res.count || 0 }
    },
    // Authorisation is the Supabase session the request carries (adminApi). The old gate on a stored `admin_token`
    // never passed — nothing writes that key — so this query never ran and the Orders screen could not load.
    enabled,
    // Filters are typed into; refetching on every keystroke would hammer the API.
    placeholderData: (prev) => prev,
    staleTime: 15_000,
  })
}
