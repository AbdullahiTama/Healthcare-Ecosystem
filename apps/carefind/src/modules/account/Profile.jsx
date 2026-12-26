import { useEffect, useState, useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../../config/supabaseClient'
import { profileRepository } from './repositories/profileRepository'
import { uploadMedia } from '../../lib/mediaUpload'
import { useAuth } from '../../providers/AuthContext'
import { useQueryClient } from '@tanstack/react-query'
import {
  Award, BadgeCheck, BookOpen, Bookmark, Building2, CalendarClock, Camera,
  Check, ChevronDown, ChevronRight, ChevronUp, ClipboardList, Coins, Film, Flag, HeartPulse, Link2, Lock, MapPin, Menu,
  MessageSquare, Newspaper, Package, Repeat2,
  Pencil, Plus, Radio, ShoppingCart, Star, Stethoscope, Trash2, Wallet as WalletIcon, X,
} from 'lucide-react'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { stripMarkers, previewText } from '../social-feed/richText.jsx'
import { renderMarkdown } from '../social-feed/markdown.jsx'
import ProductUpload from './ProductUpload.jsx'
import LanguagePicker from '../../i18n/LanguagePicker.jsx'
import { useT, useText } from '../../i18n/LanguageContext.jsx'
// Language: the Account page's interface comes from the i18n catalogue (src/i18n). The paid-subscription price
// block and report reasons stay in English (lang="en"); the story composer and live-show editor are writing tools and
// stay in English for now, like the post composer. Names, bios and titles people wrote are never translated.
import FollowersSheet from '../social-feed/FollowersSheet.jsx'
import { resizeImage } from '../../utils/imageResize.js'
import { MAX_PRICE_COINS, coinsToNaira } from '../subscriptions-monetization/subscriptions.js'
import { getActiveBusiness, setActiveBusiness, clearActiveBusiness, getActiveStaffIdentity, setActiveStaffIdentity, clearActiveStaffIdentity, getActiveIdentity } from '../../lib/activeIdentity'
import { Card, CardSkeleton, Empty, Modal, ConfirmDialog, Stars, Toast, useToast } from '../../components/ui'
import VerifiedBadge from '../../components/VerifiedBadge.jsx'
import { isRepost } from '../social-feed/postDisplay.jsx'
import PostCard from '../social-feed/PostCard.jsx'
import GiftPanel from '../subscriptions-monetization/GiftPanel.jsx'
import { usePostEngagement } from '../social-feed/usePostEngagement'
import { formatCount, REPORT_REASONS } from '../social-feed/postSelectors'
import StoryViewer from '../social-feed/components/StoryViewer.jsx'
import {
  useProfile, useMyPosts, useSavedPosts, useMyPlaylists, useMyReviews,
  useMyStories, useMyShows, useFollowerCount, useFollowingCount,
  useWalletBalance, useOwnedBusinesses, useApprovedClaims, usePostCount,
  keys,
} from '../../hooks/queries'

function Profile() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()
  const { isMobile } = useBreakpoint()
  const t = useT()
  const text = useText()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const qc = useQueryClient()

  // ── React Query data ──────────────────────────────────────────────────────
  const { data: profile, isLoading: profileLoading } = useProfile(user?.id)
  const ownedQuery = useOwnedBusinesses(user?.id)
  const ownedBusinesses = ownedQuery.data || []
  const { data: approvedClaims = [] } = useApprovedClaims(user?.id)
  const { data: postCount = 0 } = usePostCount(user?.id)
  const { data: followerCount = 0 } = useFollowerCount(user?.id)
  const { data: followingCount = 0 } = useFollowingCount(user?.id)
  const { data: walletBalance = 0 } = useWalletBalance(user?.id)
  const { data: myPostsData } = useMyPosts(user?.id)
  const myPosts = myPostsData?.posts || []
  const myPostsSourceAuthors = myPostsData?.sourceAuthors || {}
  const { data: savedPostsData } = useSavedPosts(user?.id)
  const savedPosts = savedPostsData?.posts || []
  const savedPostsSourceAuthors = savedPostsData?.sourceAuthors || {}
  const { data: myPlaylists = [] } = useMyPlaylists(user?.id)
  const { data: myReviewsData } = useMyReviews(user?.id)
  const myReviews = myReviewsData?.reviews || []
  const reviewers = myReviewsData?.reviewers || {}
  const { data: myStories = [] } = useMyStories(user?.id)
  const { data: myShows = [] } = useMyShows(user?.id)

  // ── Source authors (accumulated from posts queries) ────────────────────────
  const sourceAuthors = useMemo(() => ({
    ...myPostsSourceAuthors,
    ...savedPostsSourceAuthors,
  }), [myPostsSourceAuthors, savedPostsSourceAuthors])

  // ── Form / UI state ────────────────────────────────────────────────────────
  const [editing, setEditing] = useState(false)
  const [fullName, setFullName] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [location, setLocation] = useState('')
  const [bio, setBio] = useState('')
  const [website, setWebsite] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploadingCover, setUploadingCover] = useState(false)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  const [subPrice, setSubPrice] = useState(0)
  const [savingPrice, setSavingPrice] = useState(false)
  const [activeBiz, setActiveBiz] = useState(getActiveBusiness())
  const [activeStaff, setActiveStaff] = useState(getActiveStaffIdentity())
  const [activeTab, setActiveTab] = useState('posts')
  const [menuOpen, setMenuOpen] = useState(false)
  const [productUpload, setProductUpload] = useState(false)
  const [sheetKind, setSheetKind] = useState(null)
  const [viewerIndex, setViewerIndex] = useState(null)
  const [storyComposer, setStoryComposer] = useState(false)
  const [sTitle, setSTitle] = useState('')
  const [sBody, setSBody] = useState('')
  const [sBg, setSBg] = useState('#0E6F5A')
  const [sImage, setSImage] = useState(null)
  const [postingStory, setPostingStory] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [editingShow, setEditingShow] = useState(null)
  const [editTitle, setEditTitle] = useState('')
  const [editScheduledAt, setEditScheduledAt] = useState('')
  const [editTrailerFile, setEditTrailerFile] = useState(null)
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState('')
  const [cancelConfirmId, setCancelConfirmId] = useState(null)
  const [cancellingId, setCancellingId] = useState(null)
  const [giftingPost, setGiftingPost] = useState(null)
  const [sharingId, setSharingId] = useState(null)
  const [reportPostId, setReportPostId] = useState(null)
  const [reportingId, setReportingId] = useState(null)
  const [editingPost, setEditingPost] = useState(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState(null)
  const { msg: toastMsg, type: toastType, actionLabel: toastActionLabel, onAction: toastOnAction, show: showToast } = useToast()

  // ── Initialize form fields from profile data ───────────────────────────────
  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name || '')
      setDisplayName(profile.display_name || '')
      setLocation(profile.location || '')
      setBio(profile.bio || '')
      setWebsite(profile.website || '')
      setSubPrice(profile.subscription_price || 0)
    }
  }, [profile])

  // ── Redirect if not logged in ──────────────────────────────────────────────
  useEffect(() => {
    if (user === null) navigate('/login')
  }, [user])

  // ── Timer for countdown ────────────────────────────────────────────────────
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  // ── Post index + engagement ────────────────────────────────────────────────
  const postIndex = useMemo(() => {
    const idx = []
    const seen = new Set()
    for (const p of [...savedPosts, ...myPosts]) {
      if (p && !seen.has(p.id)) { seen.add(p.id); idx.push(p) }
      if (p?.source && !seen.has(p.source.id)) { seen.add(p.source.id); idx.push(p.source) }
    }
    return idx
  }, [myPosts, savedPosts])
  const postKey = postIndex.map((p) => p.id).join(',')

  const engagement = usePostEngagement({
    user,
    navigate,
    toast: { show: showToast },
    logEngagement: () => {},
    onSharingChange: setSharingId,
    onReportPost: setReportPostId,
    onEditingPostChange: setEditingPost,
    reloadFeed: () => {
      qc.invalidateQueries({ queryKey: keys.myPosts(user?.id) })
      qc.invalidateQueries({ queryKey: keys.savedPosts(user?.id) })
    },
    onPostDeleted: () => {
      qc.invalidateQueries({ queryKey: keys.myPosts(user?.id) })
      qc.invalidateQueries({ queryKey: keys.savedPosts(user?.id) })
    },
  })

  useEffect(() => {
    if (!postKey || !user) return undefined
    engagement.hydrate(postIndex).catch(() => {})
    return undefined
  }, [postKey])

  function authorName(post) {
    if (post.posted_as_type) return post.posted_as_name || 'Business'
    const profiles = { ...sourceAuthors, ...engagement.state.profiles }
    const p = profiles[post.user_id]
    return p?.full_name || p?.display_name || 'CareFind user'
  }

  const cardProps = {
    ...engagement.engagementProps,
    user,
    navigate,
    authorName,
    myUsername,
    myAvatar,
    sharingId,
    editingPost,
    setEditingPost,
    setConfirmDeleteId,
    onGift: (p) => setGiftingPost({ postId: p.id, authorId: p.user_id }),
    onOpenDetail: (p) => navigate(`/post/${p.id}`),
    resolveSource: (id) => postIndex.find((p) => p.id === id) || null,
  }

  async function submitReport(reason) {
    const postId = reportPostId
    if (!user || !postId) return
    setReportingId(postId)
    try {
      await profileRepository.reportPost(user.id, postId, reason)
    } catch (err) {
      setReportingId(null)
      setReportPostId(null)
      showToast(text('ui.feed.reportFailed', { error: err.message || text('ui.feed.unknownError') }), { type: 'error' })
      return
    }
    setReportingId(null)
    setReportPostId(null)
    showToast(text('ui.feed.reportThanks'), { type: 'success' })
  }

  function timeAgo(dateStr) {
    const diff = Math.floor((Date.now() - new Date(dateStr)) / 1000)
    if (diff < 60) return 'just now'
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
    return `${Math.floor(diff / 86400)}d ago`
  }

  function toLocalDatetimeValue(iso) {
    if (!iso) return ''
    const d = new Date(iso)
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  // ── Story viewer ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (viewerIndex === null) return
    const st = myStories[viewerIndex]
    if (st) profileRepository.incrementStoryView(st.id)
  }, [viewerIndex])

  function closeStoryViewer() {
    setViewerIndex(null)
  }
  function navigateMyStory(next) {
    setViewerIndex(next === null || next < 0 || next >= myStories.length ? null : next)
  }

  // ── Live shows derived data ────────────────────────────────────────────────
  const nowDate = new Date(now)
  const liveShows = myShows.filter((s) => s.status === 'live')
  const upcomingShows = myShows.filter((s) => s.status === 'scheduled' && s.scheduled_at && new Date(s.scheduled_at) > nowDate)
  const pastShows = myShows.filter((s) => s.status === 'ended' || (s.status === 'scheduled' && s.scheduled_at && new Date(s.scheduled_at) <= nowDate))

  // ── Mutations ──────────────────────────────────────────────────────────────
  async function saveProfile() {
    setSaving(true)
    await profileRepository.updateProfile(user.id, {
      full_name: fullName.trim(),
      display_name: displayName.trim(),
      location: location.trim() || null,
      website: website.trim() || null,
      bio: bio.trim() || null,
    })
    setEditing(false)
    setSaving(false)
    qc.invalidateQueries({ queryKey: keys.profile(user.id) })
  }

  async function handleCoverUpload(e) {
    const file = e.target.files[0]
    if (!file) return
    setUploadingCover(true)
    const resized = await resizeImage(file, 1400, 0.82)
    const path = `cover-${user.id}-${Date.now()}.jpg`
    const { error: upErr } = await supabase.storage
      .from('covers')
      .upload(path, resized, { contentType: 'image/jpeg' })
    if (!upErr) {
      const { data: urlData } = supabase.storage.from('covers').getPublicUrl(path)
      await profileRepository.updateProfile(user.id, { cover_url: urlData.publicUrl })
      qc.invalidateQueries({ queryKey: keys.profile(user.id) })
    } else {
      showToast(text('ui.account.coverFailed', { error: upErr.message }), { type: 'error' })
    }
    setUploadingCover(false)
  }

  async function savePrice() {
    const price = Math.max(0, Math.min(MAX_PRICE_COINS, Number(subPrice) || 0))
    setSavingPrice(true)
    try {
      await profileRepository.updateProfile(user.id, { subscription_price: price })
    } catch (error) {
      setSavingPrice(false)
      showToast('Could not save price: ' + error.message, { type: 'error' })
      return
    }
    setSavingPrice(false)
    qc.invalidateQueries({ queryKey: keys.profile(user.id) })
    showToast(price > 0
      ? `Subscriptions on at ${price} CareCoin${price === 1 ? '' : 's'} (₦${coinsToNaira(price).toLocaleString()}) per month.`
      : 'Subscriptions turned off.', { type: 'success' })
  }

  async function handleAvatarUpload(e) {
    const file = e.target.files[0]
    if (!file) return
    setUploadingAvatar(true)
    const resized = await resizeImage(file, 600, 0.85)
    const path = `avatar-${user.id}-${Date.now()}.jpg`
    const { error: upErr } = await supabase.storage
      .from('avatars')
      .upload(path, resized, { contentType: 'image/jpeg' })
    if (!upErr) {
      const { data: urlData } = supabase.storage.from('avatars').getPublicUrl(path)
      await profileRepository.updateProfile(user.id, { avatar_url: urlData.publicUrl })
      qc.invalidateQueries({ queryKey: keys.profile(user.id) })
    } else {
      showToast(text('ui.account.photoFailed', { error: upErr.message }), { type: 'error' })
    }
    setUploadingAvatar(false)
  }

  function switchToBusiness(biz) {
    setActiveBusiness(biz)
    setActiveBiz({ id: biz.id, name: biz.name })
    setActiveStaff(null)
  }

  function switchToStaff(claim) {
    const identity = {
      staffId: claim.staff_id,
      fullName: claim.staff?.full_name,
      publicTitle: claim.staff?.public_title,
      businessId: claim.staff?.business_id,
      businessName: claim.businessName,
    }
    setActiveStaffIdentity(identity)
    setActiveStaff(identity)
    setActiveBiz(null)
  }

  function switchToPersonal() {
    clearActiveBusiness()
    clearActiveStaffIdentity()
    setActiveBiz(null)
    setActiveStaff(null)
  }

  async function handleSignOut() {
    clearActiveBusiness()
    clearActiveStaffIdentity()
    await signOut()
    navigate('/login')
  }

  async function postStory() {
    if (!sTitle.trim() && !sBody.trim() && !sImage) return
    setPostingStory(true)
    // A photo that cannot be uploaded stops the post: the story is not published without it, and the composer keeps
    // what the member wrote so they can choose another photo or remove it (CODE_AUDIT A98).
    let imageUrl = null
    if (sImage) {
      try {
        imageUrl = await uploadMedia('story-images', sImage, 'storyImage', `user-${user.id}`)
      } catch (error) {
        setPostingStory(false)
        showToast('Your story was not posted. ' + error.message, { type: 'error' })
        return
      }
    }
    const expiresAt = new Date(Date.now() + 24 * 3600000).toISOString()
    try {
      await profileRepository.createStory({
        title: sTitle.trim() || null, body: sBody.trim() || null,
        image_url: imageUrl, bg_color: sBg, is_platform: false,
        user_id: user.id, expires_at: expiresAt,
      })
    } catch (error) {
      setPostingStory(false)
      showToast('Could not post story: ' + error.message, { type: 'error' })
      return
    }
    setPostingStory(false)
    setSTitle(''); setSBody(''); setSBg('#0E6F5A'); setSImage(null); setStoryComposer(false)
    qc.invalidateQueries({ queryKey: keys.myStories(user.id) })
  }

  function openEditShow(s) {
    setEditError('')
    setEditTitle(s.title || '')
    setEditScheduledAt(toLocalDatetimeValue(s.scheduled_at))
    setEditTrailerFile(null)
    setEditingShow(s)
  }

  async function uploadEditTrailer() {
    if (!editTrailerFile) return null
    const ext = editTrailerFile.name.split('.').pop() || 'mp4'
    const path = `trailer-${Date.now()}.${ext}`
    const { error: upErr } = await supabase.storage.from('live-media').upload(path, editTrailerFile, { contentType: editTrailerFile.type || 'video/mp4' })
    if (upErr) return null
    const { data: urlData } = supabase.storage.from('live-media').getPublicUrl(path)
    return urlData.publicUrl
  }

  async function saveEditedShow() {
    if (!editingShow) return
    if (!editTitle.trim()) { setEditError('Give your show a title.'); return }
    if (!editScheduledAt) { setEditError('Pick a date & time.'); return }
    const newDate = new Date(editScheduledAt)
    if (isNaN(newDate.getTime())) { setEditError('Invalid date.'); return }
    if (newDate.getTime() <= Date.now() + 5 * 60 * 1000) { setEditError('Pick a time at least 5 minutes in the future.'); return }
    if (editingShow.status !== 'scheduled') { setEditError('Only scheduled shows can be edited.'); return }
    setEditSaving(true); setEditError('')
    let trailerUrl = editingShow.trailer_url || null
    if (editTrailerFile) {
      const uploaded = await uploadEditTrailer()
      if (uploaded) trailerUrl = uploaded
    }
    const patch = { title: editTitle.trim(), scheduled_at: newDate.toISOString() }
    if (trailerUrl !== editingShow.trailer_url) patch.trailer_url = trailerUrl
    try {
      await profileRepository.updateLiveShow(editingShow.id, user.id, patch)
    } catch (error) {
      setEditSaving(false)
      setEditError(error.message || 'Could not save.')
      return
    }
    setEditSaving(false)
    setEditingShow(null)
    showToast('Show updated.', { type: 'success' })
    qc.invalidateQueries({ queryKey: keys.myShows(user.id) })
  }

  async function confirmCancelShow() {
    if (!cancelConfirmId) return
    setCancellingId(cancelConfirmId)
    const targetId = cancelConfirmId
    try {
      await profileRepository.cancelLiveShow(targetId, user.id)
    } catch (delErr) {
      try {
        await profileRepository.cancelLiveShowFallback(targetId, user.id)
      } catch (updErr) {
        showToast('Could not cancel: ' + (updErr.message || delErr.message), { type: 'error' })
        setCancellingId(null)
        return
      }
    }
    setCancelConfirmId(null)
    setCancellingId(null)
    showToast('Scheduled show cancelled.', { type: 'success' })
    qc.invalidateQueries({ queryKey: keys.myShows(user.id) })
  }

  if (profileLoading) {
    const loadingContent = (
      <div role="status" aria-live="polite" style={{ maxWidth: isMobile ? 480 : 640, margin: '0 auto', padding: isMobile ? '20px 16px 90px' : 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{t('ui.account.loading')}</span>
        <CardSkeleton />
        <CardSkeleton />
      </div>
    )
    if (isMobile) return loadingContent
    return (
      <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
        {loadingContent}
      </AppShell>
    )
  }

  const displayLabel = profile?.full_name || profile?.display_name || text('ui.account.defaultName')
  const hasAnyIdentity = ownedBusinesses.length > 0 || approvedClaims.length > 0
  const avgMyRating = myReviews.length
    ? myReviews.reduce((sum, r) => sum + (r.rating || 0), 0) / myReviews.length
    : 0

  const bodyContent = (
    <div style={isMobile
      ? { fontFamily: theme.fontFamily, maxWidth: 480, margin: '0 auto', paddingBottom: 'calc(90px + env(safe-area-inset-bottom))' }
      : { fontFamily: theme.fontFamily, maxWidth: 640, margin: '0 auto' }}>
      {/* Posting-as banner */}
      {(activeBiz || activeStaff) && (
        <div style={{ background: theme.navy, color: '#fff', padding: '10px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
          {activeStaff ? <Award size={17} aria-hidden="true" /> : <Building2 size={17} aria-hidden="true" />}
          <div style={{ flex: 1 }}>
            <p style={{ margin: 0, fontSize: 12.5, fontWeight: 800 }}>
              {t('ui.account.postingAs', { name: activeStaff ? (activeStaff.publicTitle || text('ui.account.rep')) + ' · ' + activeStaff.businessName : activeBiz.name })}
            </p>
            <p style={{ margin: 0, fontSize: 10.5, color: 'rgba(255,255,255,0.6)' }}>{t('ui.account.identityNote')}</p>
          </div>
          <button onClick={switchToPersonal} style={{ background: 'rgba(255,255,255,0.15)', color: '#fff', border: 'none', borderRadius: 16, padding: '6px 12px', fontSize: 11, fontWeight: 800 }}>
            {t('ui.account.switchBack')}
          </button>
        </div>
      )}

      {/* Cover */}
      <div style={{ position: 'relative', marginBottom: 55 }}>
        <div style={{ height: 120, background: profile?.cover_url ? `url(${profile.cover_url})` : theme.navy, backgroundSize: 'cover', backgroundPosition: 'center', position: 'relative' }}>
          <label style={{ position: 'absolute', top: 14, right: 14, background: 'rgba(0,0,0,0.4)', color: '#fff', borderRadius: 16, padding: '6px 12px', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
            {uploadingCover ? t('ui.account.uploading') : <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Camera size={13} aria-hidden="true" /> {t('ui.account.cover')}</span>}
            <input type="file" accept="image/*" onChange={handleCoverUpload} style={{ display: 'none' }} />
          </label>
        </div>
        <div style={{ position: 'absolute', bottom: -46, left: 16 }}>
          <div style={{ position: 'relative', width: 88, height: 88 }}>
            {myStories.length > 0 ? (
              <button
                type="button"
                onClick={() => setViewerIndex(0)}
                aria-label={text('ui.account.viewStory')}
                style={{
                  width: 88, height: 88, borderRadius: '50%', padding: 3,
                  background: theme.tealDeep, border: 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', boxSizing: 'border-box',
                  boxShadow: '0 2px 10px rgba(0,0,0,0.15)',
                }}
              >
                <div style={{
                  width: 82, height: 82, borderRadius: '50%',
                  background: profile?.avatar_url ? `url(${profile.avatar_url}) center/cover` : theme.tealDeep,
                  border: '3px solid #fff', boxSizing: 'border-box',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: '#fff', fontSize: 30, fontWeight: 800,
                }}>
                  {!profile?.avatar_url && (displayLabel[0]?.toUpperCase() || '?')}
                </div>
              </button>
            ) : (
              <div style={{
                width: 88, height: 88, borderRadius: '50%',
                background: profile?.avatar_url ? `url(${profile.avatar_url}) center/cover` : theme.tealDeep,
                border: '4px solid #fff', boxShadow: '0 2px 10px rgba(0,0,0,0.15)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: '#fff', fontSize: 30, fontWeight: 800,
              }}>
                {!profile?.avatar_url && (displayLabel[0]?.toUpperCase() || '?')}
              </div>
            )}

            {/* Change photo */}
            <label style={{
              position: 'absolute', bottom: 0, right: 0,
              width: 30, height: 30, borderRadius: '50%',
              background: theme.navy, border: '2px solid #fff',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 13, cursor: 'pointer', boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
            }}>
              {uploadingAvatar ? '…' : <Camera size={14} color="#fff" aria-hidden="true" />}
              <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{t('ui.account.changePhoto')}</span>
              <input type="file" accept="image/*" onChange={handleAvatarUpload} style={{ display: 'none' }} />
            </label>
          </div>
          {myStories.length > 0 && (
            <span style={{ display: 'block', textAlign: 'center', fontSize: 10, fontWeight: 800, color: theme.tealDeep, marginTop: 2 }}>
              {t('ui.account.tapStory')}
            </span>
          )}
        </div>
      </div>

      <div style={{ padding: '0 16px' }}>
        {/* Name + edit */}
        {editing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder={text('ui.booking.fullName')} aria-label={text('ui.booking.fullName')} style={{ padding: 11, fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10 }} />
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={text('ui.account.username')} aria-label={text('ui.account.username')} style={{ padding: 11, fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10 }} />
            <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder={text('ui.account.location')} aria-label={text('ui.account.location')} style={{ padding: 11, fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10 }} />
            <textarea
              value={bio}
              onChange={(e) => setBio(e.target.value.slice(0, 160))}
              placeholder={text('ui.account.bio')}
              aria-label={text('ui.account.bioLabel')}
              rows={3}
              style={{ padding: 11, fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10, fontFamily: 'inherit', resize: 'none' }}
            />
            <p style={{ margin: '-4px 0 0 0', fontSize: 10.5, color: theme.textLight, textAlign: 'right' }}>{bio.length}/160</p>
            <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder={text('ui.account.website')} aria-label={text('ui.account.website')} style={{ padding: 11, fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10 }} />
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={saveProfile} disabled={saving} style={{ flex: 1, padding: 11, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 13 }}>{saving ? t('ui.account.saving') : t('ui.account.save')}</button>
              <button onClick={() => setEditing(false)} style={{ flex: 1, padding: 11, background: theme.bg, color: theme.textMid, border: `1px solid ${theme.border}`, borderRadius: 10, fontWeight: 700, fontSize: 13 }}>{t('ui.common.cancel')}</button>
            </div>
          </div>
        ) : (
          <div style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <h1 style={{ fontSize: 20, fontWeight: 900, color: theme.navy, margin: '0 0 2px 0' }}>{displayLabel}</h1>
                {profile?.display_name && <p style={{ margin: '0 0 4px 0', fontSize: 13, color: theme.textLight }}>@{profile.display_name}</p>}
                {profile?.is_verified && (
                  <span style={{
                    display: 'inline-flex', alignItems: 'center', gap: 5,
                    fontSize: 11, fontWeight: 800, color: theme.tealDeep,
                    background: theme.tealMist, padding: '3px 10px', borderRadius: theme.radius.full,
                  }}>
                    <BadgeCheck size={13} aria-hidden="true" /> {profile.verification_label || profile.specialty || t('ui.common.verified')}
                  </span>
                )}
              </div>
              <button onClick={() => setEditing(true)} style={{ border: `1px solid ${theme.border}`, background: '#fff', color: theme.navy, borderRadius: 20, padding: '6px 16px', fontSize: 13, fontWeight: 700 }}>{t('ui.account.edit')}</button>
            </div>
            {profile?.bio && (
              <p style={{ margin: '10px 0 0 0', fontSize: 13.5, color: theme.textMid, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                {profile.bio}
              </p>
            )}
            <div style={{ display: 'flex', gap: 14, marginTop: 10, flexWrap: 'wrap' }}>
              {profile?.location && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, color: theme.gray500 }}>
                  <MapPin size={13} aria-hidden="true" /> {profile.location}
                </span>
              )}
              {profile?.website && (
                <a href={profile.website} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, color: theme.tealDeep, textDecoration: 'none' }}>
                  <Link2 size={13} aria-hidden="true" /> {profile.website}
                </a>
              )}
            </div>
          </div>
        )}

        {/* Live & Upcoming row */}
        {(liveShows.length > 0 || upcomingShows.length > 0) ? (
        <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 6, marginBottom: 12 }}>
          <button onClick={() => setStoryComposer(true)} aria-label="Add to story" style={{ flexShrink: 0, width: 62, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, background: 'none', border: 'none', cursor: 'pointer' }}>
            <div style={{ width: 58, height: 58, borderRadius: '50%', background: theme.bg, border: `2px dashed ${theme.tealDeep}`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: theme.tealDeep }}><Plus size={24} aria-hidden="true" /></div>
            <span style={{ fontSize: 10, fontWeight: 700, color: theme.textMid }}>{t('ui.account.addStory')}</span>
          </button>

          {liveShows.map((s) => (
            <Link key={s.id} to={`/live-show/${s.id}`} style={{ flexShrink: 0, width: 62, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, textDecoration: 'none' }}>
              <div style={{ width: 58, height: 58, borderRadius: '50%', padding: 2, background: '#dc2626' }}>
                <div style={{ width: '100%', height: '100%', borderRadius: '50%', background: theme.navy, border: '2px solid #fff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}><Radio size={20} aria-hidden="true" /></div>
              </div>
              <span style={{ fontSize: 10, fontWeight: 800, color: '#dc2626' }}>● {t('ui.account.live')}</span>
            </Link>
          ))}

          {upcomingShows.map((s) => {
            const diff = s.scheduled_at ? new Date(s.scheduled_at) - now : 0
            const d = Math.max(0, Math.floor(diff / 86400000))
            const h = Math.max(0, Math.floor((diff % 86400000) / 3600000))
            const m = Math.max(0, Math.floor((diff % 3600000) / 60000))
            const label = diff <= 0 ? 'soon' : d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`
            return (
              <Link key={s.id} to={`/live-show/${s.id}`} style={{ flexShrink: 0, width: 62, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, textDecoration: 'none' }}>
                <div style={{ width: 58, height: 58, borderRadius: '50%', padding: 2, background: theme.navy, position: 'relative' }}>
                  <div style={{ width: '100%', height: '100%', borderRadius: '50%', background: theme.tealDeep, border: '2px solid #fff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}><CalendarClock size={20} aria-hidden="true" /></div>
                  <span style={{ position: 'absolute', bottom: -3, left: '50%', transform: 'translateX(-50%)', background: theme.navy, color: '#fff', fontSize: 8, fontWeight: 900, padding: '1px 5px', borderRadius: 8, whiteSpace: 'nowrap' }}>{label}</span>
                </div>
                <span style={{ fontSize: 10, fontWeight: 800, color: theme.navy }}>{t('ui.appt.upcoming')}</span>
              </Link>
            )
          })}
        </div>
        ) : myShows.length === 0 ? (
          <div style={{ display: 'flex', gap: 10, paddingBottom: 6, marginBottom: 12 }}>
            <button onClick={() => setStoryComposer(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: theme.bg, border: `1px solid ${theme.border}`, borderRadius: 20, padding: '8px 14px', fontSize: 12.5, fontWeight: 700, color: theme.tealDeep, cursor: 'pointer' }}>
              <Plus size={16} aria-hidden="true" /> Add to story
            </button>
            {myStories.length > 0 && (
              <span style={{ fontSize: 11, color: theme.textLight, alignSelf: 'center' }}>Tap your photo to view {myStories.length} stor{myStories.length === 1 ? 'y' : 'ies'}</span>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 10, paddingBottom: 6, marginBottom: 12, alignItems: 'center' }}>
            <button onClick={() => setStoryComposer(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: theme.bg, border: `1px solid ${theme.border}`, borderRadius: 20, padding: '8px 14px', fontSize: 12.5, fontWeight: 700, color: theme.tealDeep, cursor: 'pointer' }}>
              <Plus size={16} aria-hidden="true" /> Add to story
            </button>
            <span style={{ fontSize: 11, color: theme.textLight }}>{t('ui.account.noUpcomingLives')}</span>
          </div>
        )}

        {/* Manage upcoming scheduled shows */}
        {upcomingShows.length > 0 && (
          <div style={{ border: `1px solid ${theme.border}`, borderRadius: 12, padding: 12, marginBottom: 12, background: theme.cardBg }}>
            <p style={{ margin: '0 0 10px 0', fontSize: 11, fontWeight: 800, color: theme.navy, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('ui.account.manageLives')}</p>
            {upcomingShows.map((s) => {
              const target = s.scheduled_at ? new Date(s.scheduled_at) : null
              const when = target ? target.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', weekday: 'short' }) : ''
              return (
                <div key={s.id} data-testid={`upcoming-manage-${s.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 0', borderBottom: `1px solid ${theme.border}` }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 800, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title || t('ui.account.untitledLive')}</p>
                    <p style={{ margin: '2px 0 0 0', fontSize: 11.5, color: theme.textLight }}>{when}</p>
                  </div>
                  <Link to={`/live-dashboard/${s.id}`} style={{ fontSize: 12, fontWeight: 700, color: theme.tealDeep, textDecoration: 'none' }}>{t('ui.account.view')}</Link>
                  <button onClick={() => openEditShow(s)} aria-label={text('ui.account.editShow', { title: s.title || text('ui.account.show') })} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', border: `1px solid ${theme.border}`, background: '#fff', borderRadius: 20, fontSize: 12, fontWeight: 700, color: theme.navy, cursor: 'pointer' }}><Pencil size={12} aria-hidden="true" /> {t('ui.account.edit')}</button>
                  <button onClick={() => setCancelConfirmId(s.id)} aria-label={text('ui.account.cancelShow', { title: s.title || text('ui.account.show') })} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '6px 10px', background: theme.dangerBg || '#fef2f2', color: theme.alert || '#dc2626', border: `1px solid ${theme.alert || '#dc2626'}`, borderRadius: 20, fontSize: 12, fontWeight: 800, cursor: 'pointer' }}><Trash2 size={12} aria-hidden="true" /> {t('ui.common.cancel')}</button>
                </div>
              )
            })}
          </div>
        )}

        {/* Past / Ended */}
        {pastShows.length > 0 && (
          <div data-testid="past-shows-section" style={{ border: `1px solid ${theme.border}`, borderRadius: 12, padding: 12, marginBottom: 12, background: theme.bg }}>
            <p style={{ margin: '0 0 8px 0', fontSize: 11, fontWeight: 800, color: theme.textLight, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t('ui.account.pastLives')}</p>
            {pastShows.map((s) => {
              const when = s.scheduled_at ? new Date(s.scheduled_at).toLocaleDateString() : ''
              const label = s.status === 'ended' ? text('ui.account.ended') : (s.scheduled_at && new Date(s.scheduled_at) <= nowDate ? text('ui.account.expired') : s.status)
              return (
                <div key={s.id} data-testid={`past-show-${s.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: `1px solid ${theme.border}` }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: theme.gray300 || '#ccc', flexShrink: 0, display: 'inline-block' }} />
                  <span style={{ flex: 1, fontSize: 12.5, color: theme.textMid, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title || text('ui.account.untitled')} · {when} · {label}</span>
                </div>
              )
            })}
          </div>
        )}

        {/* Stats */}
        <div style={{ display: 'flex', gap: 20, borderTop: `1px solid ${theme.border}`, borderBottom: `1px solid ${theme.border}`, padding: '12px 0', marginBottom: 16 }}>
          <div><p style={{ margin: 0, fontWeight: 900, fontSize: 16, color: theme.navy }}>{postCount}</p><p style={{ margin: 0, fontSize: 11, color: theme.textLight, fontWeight: 600 }}>{t('ui.account.posts')}</p></div>
          <button onClick={() => setSheetKind('followers')} aria-label={text('ui.account.followersList', { count: followerCount })} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer' }}>
            <p style={{ margin: 0, fontWeight: 900, fontSize: 16, color: theme.navy }}>{followerCount}</p><p style={{ margin: 0, fontSize: 11, color: theme.textLight, fontWeight: 600 }}>{t('ui.account.followers')}</p>
          </button>
          <button onClick={() => setSheetKind('following')} aria-label={text('ui.account.followingList', { count: followingCount })} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer' }}>
            <p style={{ margin: 0, fontWeight: 900, fontSize: 16, color: theme.navy }}>{followingCount}</p><p style={{ margin: 0, fontSize: 11, color: theme.textLight, fontWeight: 600 }}>{t('ui.feed.tab.following')}</p>
          </button>
          <button onClick={() => setActiveTab('reviews')} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer' }}>
            <p style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 900, fontSize: 16, color: theme.navy }}>
              {avgMyRating ? avgMyRating.toFixed(1) : ': '}
              <Star size={13} color={theme.warning} fill={theme.warning} aria-hidden="true" />
            </p>
            <p style={{ margin: 0, fontSize: 11, color: theme.textLight, fontWeight: 600 }}>{t(myReviews.length === 1 ? 'ui.account.reviewOne' : 'ui.account.reviewMany', { count: myReviews.length })}</p>
          </button>
        </div>

        {/* Your care: the patient's own care pages, always in reach on the phone (the sidebar has them on desktop). */}
        <nav aria-label={text('ui.nav.yourCare')} style={{ marginBottom: 14 }}>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {[
              { to: '/care', labelKey: 'ui.nav.findServiceShort', Icon: HeartPulse },
              { to: '/care/saved', labelKey: 'ui.nav.savedPlaces', Icon: MapPin },
              { to: '/care/referrals', labelKey: 'ui.nav.referrals', Icon: ClipboardList },
            ].map(({ to, labelKey, Icon }) => (
              <li key={to} style={{ minWidth: 0 }}>
                <Link to={to} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 64, padding: '10px 6px', borderRadius: 12, border: `1px solid ${theme.border}`, background: theme.bg, color: theme.navy, textDecoration: 'none', fontSize: 12.5, fontWeight: 800, textAlign: 'center', boxSizing: 'border-box' }}>
                  <Icon size={18} color={theme.tealDeep} aria-hidden="true" />
                  {t(labelKey)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        {/* Language: the same choice as the desktop sidebar and Emergency help (one LanguageProvider). */}
        <LanguagePicker compact style={{ marginBottom: 14 }} />

        {/* Account menu toggle */}
        <button onClick={() => setMenuOpen(m => !m)} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', background: theme.bg, border: `1px solid ${theme.border}`, borderRadius: 12, marginBottom: 14, cursor: 'pointer' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 800, color: theme.navy }}>
            <Menu size={16} aria-hidden="true" /> {t('ui.account.menu')}
          </span>
          {menuOpen
            ? <ChevronUp size={16} color={theme.gray400} aria-hidden="true" />
            : <ChevronDown size={16} color={theme.gray400} aria-hidden="true" />}
        </button>

        {menuOpen && (<>
        {/* Wallet */}
        <Link to="/wallet" style={{ textDecoration: 'none' }}>
          <div style={{ background: theme.navy, borderRadius: 16, padding: 16, marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <p style={{ margin: '0 0 2px 0', fontSize: 12, color: 'rgba(255,255,255,0.7)', fontWeight: 600 }}>{t('ui.account.balance')}</p>
              <p style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 22, fontWeight: 900, color: '#fff' }}>
                <Coins size={20} aria-hidden="true" /> {walletBalance}
              </p>
            </div>
            <ChevronRight size={20} color="#fff" aria-hidden="true" />
          </div>
        </Link>

        {/* Paid subscriptions (verified only) */}
        {profile?.is_verified && (
          <div lang="en" style={{ border: `1px solid ${theme.border}`, borderRadius: 14, padding: 14, marginBottom: 16 }}>
            <p style={{ margin: '0 0 4px 0', display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 800, color: theme.navy }}>
              <Lock size={14} aria-hidden="true" /> Paid subscriptions
            </p>
            <p style={{ margin: '0 0 10px 0', fontSize: 11.5, color: theme.textLight }}>
              Set a monthly price and people can subscribe to see posts that are for subscribers only. Set the price to 0 to turn this off.
            </p>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
              {[0, 1, 2, 3, 5, 8, 12].map((c) => (
                <button
                  key={c}
                  onClick={() => setSubPrice(c)}
                  style={{
                    padding: '7px 11px', borderRadius: 10, border: 'none', fontSize: 12, fontWeight: 800,
                    background: subPrice === c ? theme.tealDeep : theme.bg,
                    color: subPrice === c ? '#fff' : theme.textMid,
                  }}
                >
                  {c === 0 ? 'Off' : <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Coins size={12} aria-hidden="true" /> {c}</span>}
                </button>
              ))}
            </div>
            <p style={{ margin: '0 0 10px 0', fontSize: 12, fontWeight: 700, color: theme.tealDeep }}>
              {subPrice > 0
                ? `Subscribers pay ${subPrice} CareCoin${subPrice === 1 ? '' : 's'} (₦${coinsToNaira(subPrice).toLocaleString()}) per month`
                : 'Subscriptions are off'}
            </p>
            <button
              onClick={savePrice}
              disabled={savingPrice}
              style={{ width: '100%', padding: 11, background: theme.navy, color: '#fff', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 13 }}
            >
              {savingPrice ? 'Saving…' : 'Save subscription price'}
            </button>
          </div>
        )}

        {/* Sell on MedMarket */}
        {(profile?.is_verified || approvedClaims.length > 0 || ownedBusinesses.length > 0) ? (
          <button onClick={() => setProductUpload(true)} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '13px 14px', background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 12, marginBottom: 16, cursor: 'pointer' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 800 }}>
              <ShoppingCart size={16} aria-hidden="true" /> {t('ui.account.addProduct')}
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        ) : (
          <div style={{ border: `1px dashed ${theme.border}`, borderRadius: 12, padding: 14, marginBottom: 16, background: theme.bg }}>
            <p style={{ margin: '0 0 4px 0', fontSize: 13, fontWeight: 800, color: theme.navy }}>{t('ui.account.sellTitle')}</p>
            <p style={{ margin: '0 0 8px 0', fontSize: 11.5, color: theme.textLight, lineHeight: 1.5 }}>
              {t('ui.account.sellBody')}
            </p>
            <Link to="/verify" style={{ fontSize: 12, color: theme.tealDeep, fontWeight: 700, textDecoration: 'none' }}>{t('ui.account.getVerified')} →</Link>
          </div>
        )}

        {/* My Businesses + Post-as switcher */}
        <div style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <p style={{ fontSize: 12, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: 0 }}>{t('ui.account.businesses')}</p>
            <Link to="/business-dashboard" style={{ fontSize: 12, color: theme.tealDeep, fontWeight: 700, textDecoration: 'none' }}>{t('ui.account.manage')} →</Link>
          </div>

          {ownedQuery.isError && (
            <div role="alert" style={{ border: `1px solid ${theme.border}`, borderRadius: 14, padding: 12, marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 12.5, color: theme.textMid }}>{t('ui.account.businessesFailed')}</p>
              <button type="button" onClick={() => ownedQuery.refetch()} style={{ minHeight: 36, background: 'none', border: `1px solid ${theme.tealDeep}`, color: theme.tealDeep, borderRadius: 16, padding: '6px 12px', fontSize: 12, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>
                {t('ui.common.tryAgain')}
              </button>
            </div>
          )}

          {ownedQuery.isLoading && !hasAnyIdentity && (
            <p role="status" style={{ margin: '0 0 8px 0', fontSize: 12.5, color: theme.textLight }}>{t('ui.account.businessesLoading')}</p>
          )}

          {!hasAnyIdentity && !ownedQuery.isLoading && !ownedQuery.isError && (
            <div style={{ border: `1px dashed ${theme.border}`, borderRadius: 14, padding: 16, textAlign: 'center' }}>
              <p style={{ margin: '0 0 8px 0', fontSize: 13, color: theme.textLight }}>{t('ui.account.businessesNone')}</p>
              <Link to="/claim-business" style={{ fontSize: 12.5, color: theme.tealDeep, fontWeight: 700, textDecoration: 'none', display: 'block', marginBottom: 6 }}>{t('ui.account.claimBusiness')} →</Link>
              <Link to="/claim-staff-position" style={{ fontSize: 12.5, color: theme.tealDeep, fontWeight: 700, textDecoration: 'none', display: 'block' }}>{t('ui.account.claimPosition')} →</Link>
            </div>
          )}

          {/* Personal identity option */}
          {hasAnyIdentity && (
            <div
              onClick={switchToPersonal}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, border: `1px solid ${!activeBiz && !activeStaff ? theme.tealDeep : theme.border}`, background: !activeBiz && !activeStaff ? theme.tealMist : theme.cardBg, marginBottom: 8, cursor: 'pointer' }}
            >
              <div style={{ width: 40, height: 40, borderRadius: '50%', background: theme.tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 800, fontSize: 15 }}>
                {displayLabel[0]?.toUpperCase()}
              </div>
              <div style={{ flex: 1 }}>
                <p style={{ margin: 0, fontSize: 13.5, fontWeight: 800, color: theme.navy }}>{displayLabel} <span style={{ fontSize: 11, color: theme.textLight, fontWeight: 600 }}>({t('ui.account.you')})</span></p>
                <p style={{ margin: 0, fontSize: 11, color: theme.textLight }}>{t('ui.account.personal')}</p>
              </div>
              {!activeBiz && !activeStaff && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 800, color: theme.tealDeep }}><Check size={13} strokeWidth={3} aria-hidden="true" /> {t('ui.account.active')}</span>}
            </div>
          )}

          {/* Business identity options */}
          {ownedBusinesses.map((b) => {
            const isActive = activeBiz?.id === b.id
            return (
              <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, border: `1px solid ${isActive ? theme.tealDeep : theme.border}`, background: isActive ? theme.tealMist : theme.cardBg, marginBottom: 8 }}>
                <div style={{ width: 40, height: 40, borderRadius: 10, background: b.cover_url ? `url(${b.cover_url})` : theme.navy, backgroundSize: 'cover', backgroundPosition: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 800, fontSize: 15, flexShrink: 0 }}>
                  {!b.cover_url && (b.name?.[0]?.toUpperCase() || <Building2 size={18} aria-hidden="true" />)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: 13.5, fontWeight: 800, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</p>
                  <p style={{ margin: 0, fontSize: 11, color: theme.textLight }}>
                    <span style={{ textTransform: 'capitalize' }}>{b.business_type}</span>
                    {b.visible_on_carefind === false && <> · {t('ui.account.hidden')}</>}
                  </p>
                </div>
                {isActive ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 800, color: theme.tealDeep }}><Check size={13} strokeWidth={3} aria-hidden="true" /> {t('ui.account.active')}</span>
                ) : (
                  <button onClick={() => switchToBusiness(b)} style={{ background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 16, padding: '6px 12px', fontSize: 11, fontWeight: 800 }}>
                    {t('ui.account.postAs')}
                  </button>
                )}
              </div>
            )
          })}

          {/* Approved staff position options */}
          {approvedClaims.map((c) => {
            const isActive = activeStaff?.staffId === c.staff_id
            const title = c.staff?.public_title || text('ui.account.teamMember')
            return (
              <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, border: `1px solid ${isActive ? theme.tealDeep : theme.border}`, background: isActive ? theme.tealMist : theme.cardBg, marginBottom: 8 }}>
                <div style={{ width: 40, height: 40, borderRadius: theme.radius.md, background: theme.navy, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', flexShrink: 0 }}>
                  <Award size={19} aria-hidden="true" />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: 13.5, fontWeight: 800, color: theme.navy, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</p>
                  <p style={{ margin: 0, fontSize: 11, color: theme.textLight }}>{c.businessName}</p>
                </div>
                {isActive ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 800, color: theme.tealDeep }}><Check size={13} strokeWidth={3} aria-hidden="true" /> {t('ui.account.active')}</span>
                ) : (
                  <button onClick={() => switchToStaff(c)} style={{ background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 16, padding: '6px 12px', fontSize: 11, fontWeight: 800 }}>
                    {t('ui.account.postAs')}
                  </button>
                )}
              </div>
            )
          })}
        </div>
        </>)}

        {/* Content tabs */}
        <div role="group" aria-label={text('ui.account.sections')} className="cf-hscroll" style={{ display: 'flex', borderBottom: `1px solid ${theme.gray200}`, marginBottom: 14, WebkitOverflowScrolling: 'touch' }}>
          {[
            ['posts', MessageSquare],
            ['reposts', Repeat2],
            ['saved', Bookmark],
            ['playlists', Film],
            ['reviews', Star],
          ].map(([key, Icon]) => (
            <button
              key={key}
              onClick={() => setActiveTab(key)}
              aria-pressed={activeTab === key}
              style={{
                flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 6,
                whiteSpace: 'nowrap', minHeight: 44, padding: '10px 14px',
                background: 'none', border: 'none', fontFamily: theme.fontFamily,
                borderBottom: activeTab === key ? `2.5px solid ${theme.tealDeep}` : '2.5px solid transparent',
                color: activeTab === key ? theme.tealDeep : theme.gray500,
                fontWeight: activeTab === key ? 800 : 600, fontSize: 13, cursor: 'pointer',
              }}
            >
              <Icon size={15} aria-hidden="true" /> {t(`ui.account.tab.${key}`)}
            </button>
          ))}
        </div>

        {/* Playlists tab */}
        {activeTab === 'playlists' && (
          <div style={{ marginBottom: 16 }}>
            {profile?.is_verified && (
              <Link to="/playlist/create" style={{ display: 'block', textAlign: 'center', padding: 12, background: theme.tealDeep, color: '#fff', borderRadius: 12, fontWeight: 800, fontSize: 13, textDecoration: 'none', marginBottom: 12 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}><Film size={15} aria-hidden="true" /> {t('ui.account.createPlaylist')}</span>
              </Link>
            )}
            {myPlaylists.length === 0 ? (
              <p style={{ textAlign: 'center', fontSize: 13, color: theme.textLight, padding: '20px 0' }}>{profile?.is_verified ? t('ui.account.noPlaylistsVerified') : t('ui.account.noPlaylists')}</p>
            ) : (
              myPlaylists.map(pl => (
                <Link key={pl.id} to={`/playlist/${pl.id}`} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', background: theme.cardBg, border: `1px solid ${theme.border}`, borderRadius: 12, marginBottom: 8, textDecoration: 'none' }}>
                  <div style={{ width: 44, height: 44, borderRadius: theme.radius.md, background: theme.tealMist, color: theme.tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Film size={21} aria-hidden="true" /></div>
                  <div style={{ flex: 1, overflow: 'hidden' }}>
                    <p style={{ margin: 0, fontSize: 14, fontWeight: 800, color: theme.navy }}>{pl.title}</p>
                    {pl.description && <p style={{ margin: '2px 0 0 0', fontSize: 11.5, color: theme.textLight, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pl.description}</p>}
                  </div>
                  <ChevronRight size={18} color={theme.gray400} aria-hidden="true" />
                </Link>
              ))
            )}
          </div>
        )}

        {/* Reviews tab */}
        {activeTab === 'reviews' && (() => {
          const total = myReviews.length
          const avg = avgMyRating
          const breakdown = [5, 4, 3, 2, 1].map((n) => ({
            star: n,
            count: myReviews.filter((r) => r.rating === n).length,
            pct: total ? Math.round((myReviews.filter((r) => r.rating === n).length / total) * 100) : 0,
          }))
          return (
            <div style={{ marginBottom: 16 }}>
              {total > 0 && (
                <div style={{ border: `1px solid ${theme.border}`, borderRadius: 16, padding: 14, background: theme.cardBg, marginBottom: 14 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                    <span style={{ fontSize: 28, fontWeight: 900, color: theme.navy }}>{avg.toFixed(1)}</span>
                    <div>
                      <Stars value={avg} size={15} />
                      <p style={{ margin: 0, fontSize: 11.5, color: theme.textLight }}>{total} review{total !== 1 ? 's' : ''} about you</p>
                    </div>
                  </div>
                  {breakdown.map((b) => (
                    <div key={b.star} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11.5, color: theme.textMid, width: 26 }}>
                        {b.star}<Star size={11} color={theme.warning} fill={theme.warning} aria-hidden="true" />
                      </span>
                      <div style={{ flex: 1, height: 6, background: theme.bg, borderRadius: 4, overflow: 'hidden' }}>
                        <div style={{ width: `${b.pct}%`, height: '100%', background: b.star >= 4 ? theme.success : b.star === 3 ? theme.warning : theme.alert, borderRadius: 4 }} />
                      </div>
                      <span style={{ fontSize: 11, color: theme.textLight, width: 24 }}>{b.count}</span>
                    </div>
                  ))}
                </div>
              )}

              {total === 0 && <p style={{ textAlign: 'center', fontSize: 13, color: theme.textLight, padding: '24px 0' }}>{t('ui.account.noReviews')}</p>}

              {myReviews.map((r) => {
                const who = reviewers[r.user_id]
                const whoName = who?.full_name || who?.display_name || text('ui.account.defaultName')
                return (
                  <div key={r.id} style={{ border: `1px solid ${theme.border}`, borderRadius: 14, padding: 13, background: theme.cardBg, marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <Link to={`/u/${r.user_id}`} style={{ fontSize: 13, fontWeight: 800, color: theme.navy, textDecoration: 'none' }}>
                        {whoName}
                        {<VerifiedBadge profile={who} size={14} style={{ marginLeft: 4 }} />}
                      </Link>
                      <Stars value={r.rating || 0} size={13} />
                    </div>
                    {r.comment && <p style={{ margin: 0, fontSize: 13.5, color: theme.textMid, lineHeight: 1.5 }}>{r.comment}</p>}
                    <p style={{ margin: '4px 0 0 0', fontSize: 10.5, color: theme.textLight }}>{new Date(r.created_at).toLocaleDateString()}</p>
                  </div>
                )
              })}
            </div>
          )
        })()}

        {/* Content grid */}
        {activeTab !== 'playlists' && activeTab !== 'reviews' && (() => {
          const list = activeTab === 'saved'
            ? savedPosts
            : activeTab === 'reposts'
              ? myPosts.filter(isRepost)
              : myPosts.filter((p) => !isRepost(p))

          if (list.length === 0) {
            const emptyCopy = {
              saved: text('ui.account.emptySaved'),
              reposts: text('ui.account.emptyReposts'),
              posts: text('ui.account.emptyPosts'),
            }[activeTab] || text('ui.account.emptyOther')
            return (
              <Empty
                icon={activeTab === 'saved'
                  ? <Bookmark size={40} color={theme.gray300} strokeWidth={1.5} />
                  : activeTab === 'reposts'
                    ? <Repeat2 size={40} color={theme.gray300} strokeWidth={1.5} />
                    : <MessageSquare size={40} color={theme.gray300} strokeWidth={1.5} />}
                message={emptyCopy}
              />
            )
          }

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
              {list.map((p) => (
                <PostCard key={p.id} post={p} preview {...cardProps} />
              ))}
            </div>
          )
        })()}

        {menuOpen && (<>
        {/* Links */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 16 }}>
          <Link to="/saved" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '13px 4px', textDecoration: 'none', color: theme.navy, borderBottom: `1px solid ${theme.border}` }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 600 }}>
              <Bookmark size={17} color={theme.gray500} aria-hidden="true" /> {t('ui.account.savedPosts')}
            </span>
            <ChevronRight size={17} color={theme.gray400} aria-hidden="true" />
          </Link>
          <Link to="/saved?tab=articles" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '13px 4px', textDecoration: 'none', color: theme.navy, borderBottom: `1px solid ${theme.border}` }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 600 }}>
              <Newspaper size={17} color={theme.gray500} aria-hidden="true" /> {t('ui.account.savedArticles')}
            </span>
            <ChevronRight size={17} color={theme.gray400} aria-hidden="true" />
          </Link>
          <Link to="/account/addresses" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '13px 4px', textDecoration: 'none', color: theme.navy, borderBottom: `1px solid ${theme.border}` }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 600 }}>
              <MapPin size={17} color={theme.gray500} aria-hidden="true" /> {t('ui.account.savedAddresses')}
            </span>
            <ChevronRight size={17} color={theme.gray400} aria-hidden="true" />
          </Link>
          <Link to="/orders" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '13px 4px', textDecoration: 'none', color: theme.navy, borderBottom: `1px solid ${theme.border}` }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 600 }}>
              <Package size={17} color={theme.gray500} aria-hidden="true" /> {t('ui.account.orders')}
            </span>
            <ChevronRight size={17} color={theme.gray400} aria-hidden="true" />
          </Link>
          {!profile?.is_verified && (
            <Link to="/verify" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '13px 4px', textDecoration: 'none', color: theme.navy, borderBottom: `1px solid ${theme.border}` }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 600 }}>
                <Stethoscope size={17} color={theme.gray500} aria-hidden="true" /> {t('ui.account.getVerified')}
              </span>
              <ChevronRight size={17} color={theme.gray400} aria-hidden="true" />
            </Link>
          )}
          <Link to="/earn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '13px 4px', textDecoration: 'none', color: theme.navy, borderBottom: `1px solid ${theme.border}` }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 600 }}>
              <WalletIcon size={17} color={theme.gray500} aria-hidden="true" /> {t('ui.account.earn')}
            </span>
            <ChevronRight size={17} color={theme.gray400} aria-hidden="true" />
          </Link>
        </div>
        </>)}

        <button onClick={handleSignOut} style={{ width: '100%', padding: 13, background: theme.dangerBg, color: theme.alert, border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 14, marginBottom: 8 }}>
          {t('ui.header.signOut')}
        </button>
      </div>

      {giftingPost && (
        <GiftPanel
          postId={giftingPost.postId}
          recipientId={giftingPost.authorId}
          onClose={() => {
            const { postId } = giftingPost
            setGiftingPost(null)
            supabase
              .rpc('post_gift_stats', { p_post_id: postId })
              .then(({ data }) => {
                if (data?.gift_count != null) {
                  engagement.state.setGiftStats((prev) => ({ ...prev, [postId]: { gift_count: data.gift_count, total_coins: data.total_coins } }))
                }
              })
              .catch(() => {})
          }}
        />
      )}

      <ConfirmDialog
        show={!!confirmDeleteId}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={() => { engagement.engagementProps.handleDeletePost(confirmDeleteId); setConfirmDeleteId(null) }}
        title={text('ui.feed.deleteTitle')}
        consequence={text('ui.feed.deleteBody')}
        confirmLabel={text('ui.comments.delete')}
        cancelLabel={text('ui.common.cancel')}
      />

      {/* Report reasons */}
      <Modal show={!!reportPostId} onClose={() => setReportPostId(null)} title={text('ui.feed.reportPost')} sheet={isMobile}>
        <p style={{ margin: '0 0 14px 0', fontSize: 13, color: theme.gray600, lineHeight: 1.6 }}>
          {t('ui.feed.reportIntro')}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {REPORT_REASONS.map((reason) => (
            <button
              key={reason}
              type="button"
              lang="en"
              onClick={() => submitReport(reason)}
              disabled={!!reportingId}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, width: '100%', minHeight: 44,
                padding: '11px 14px', borderRadius: theme.radius.md,
                border: `1px solid ${theme.gray200}`, background: '#fff',
                fontSize: 13, fontWeight: 700, color: theme.navy, fontFamily: theme.fontFamily,
                cursor: reportingId ? 'wait' : 'pointer', textAlign: 'left',
              }}
            >
              <Flag size={16} color={theme.gray400} aria-hidden="true" />
              {reason}
            </button>
          ))}
        </div>
      </Modal>

      {/* Story composer */}
      {storyComposer && (
        <div onClick={() => setStoryComposer(false)} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: '20px 20px 0 0', width: '100%', maxWidth: 480, padding: 20, boxSizing: 'border-box' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: theme.navy }}>Add to your story</h3>
              <button onClick={() => setStoryComposer(false)} aria-label="Close" style={{ width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', color: theme.gray400, cursor: 'pointer' }}><X size={20} aria-hidden="true" /></button>
            </div>
            <div style={{ background: sBg, borderRadius: 14, padding: 20, marginBottom: 12, minHeight: 90 }}>
              <input value={sTitle} onChange={(e) => setSTitle(e.target.value)} placeholder="Story title…" style={{ width: '100%', background: 'none', border: 'none', color: '#fff', fontSize: 17, fontWeight: 800, outline: 'none', marginBottom: 6, boxSizing: 'border-box' }} />
              <textarea value={sBody} onChange={(e) => setSBody(e.target.value)} placeholder="Say something…" rows={2} style={{ width: '100%', background: 'none', border: 'none', color: '#fff', fontSize: 14, outline: 'none', resize: 'none', boxSizing: 'border-box' }} />
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              {['#0E6F5A', '#155A4B', '#be185d', '#0369a1', '#166534', '#b45309'].map(c => (
                <button key={c} onClick={() => setSBg(c)} style={{ width: 30, height: 30, borderRadius: '50%', background: c, border: sBg === c ? '3px solid #333' : 'none' }} />
              ))}
            </div>
            <label style={{ display: 'block', fontSize: 12.5, color: theme.tealDeep, fontWeight: 700, cursor: 'pointer', marginBottom: 12 }}>
              <Camera size={15} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 7 }} />{sImage ? sImage.name.slice(0, 24) : 'Add a photo (optional)'}
              <input type="file" accept="image/*" onChange={(e) => setSImage(e.target.files[0] || null)} style={{ display: 'none' }} />
            </label>
            <button onClick={postStory} disabled={postingStory} style={{ width: '100%', padding: 13, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 12, fontWeight: 800, fontSize: 14 }}>
              {postingStory ? 'Posting…' : 'Post story'}
            </button>
          </div>
        </div>
      )}

      {/* Story viewer */}
      {viewerIndex !== null && myStories[viewerIndex] && (
        <StoryViewer
          stories={myStories}
          index={viewerIndex}
          onNavigate={navigateMyStory}
          onClose={closeStoryViewer}
          renderHeader={(s) => (
            <>
              <div style={{ width: 34, height: 34, borderRadius: '50%', background: theme.tealDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 900, fontSize: 14 }}>
                {(s.title?.[0] || (displayLabel?.[0] ?? '?')).toUpperCase()}
              </div>
              <div style={{ flex: 1 }}>
                <p style={{ margin: 0, color: '#fff', fontSize: 13, fontWeight: 800 }}>{displayLabel}</p>
                <p style={{ margin: 0, color: 'rgba(255,255,255,0.6)', fontSize: 11 }}>{timeAgo(s.created_at)}</p>
              </div>
            </>
          )}
        />
      )}

      {productUpload && (
        <ProductUpload
          businesses={ownedBusinesses}
          claimBusinesses={approvedClaims.map((c) => ({ id: c.staff?.business_id, name: c.businessName })).filter((b) => b.id)}
          onClose={() => setProductUpload(false)}
          onAdded={() => { qc.invalidateQueries({ queryKey: keys.profile(user.id) }) }}
        />
      )}

      {sheetKind && (
        <FollowersSheet
          profileId={user.id}
          kind={sheetKind}
          count={sheetKind === 'followers' ? followerCount : followingCount}
          onClose={() => setSheetKind(null)}
          onCountChange={(delta) => {
            if (sheetKind === 'followers') qc.invalidateQueries({ queryKey: keys.followerCount(user.id) })
            else qc.invalidateQueries({ queryKey: keys.followingCount(user.id) })
          }}
        />
      )}

      {/* Edit scheduled live modal */}
      {editingShow && (
        <div onClick={() => setEditingShow(null)} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: '20px 20px 0 0', width: '100%', maxWidth: 480, padding: 20, boxSizing: 'border-box', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: theme.navy }}>Edit scheduled live</h3>
              <button onClick={() => setEditingShow(null)} aria-label="Close" style={{ width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', color: theme.gray400, cursor: 'pointer' }}><X size={20} aria-hidden="true" /></button>
            </div>
            {editError && <p role="alert" style={{ margin: '0 0 10px 0', fontSize: 12.5, color: theme.alert, fontWeight: 600 }}>{editError}</p>}
            <label style={{ display: 'block', fontSize: 11, fontWeight: 800, color: theme.textMid, marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Title</label>
            <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="Show title" style={{ width: '100%', padding: '11px 12px', fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10, boxSizing: 'border-box', marginBottom: 12, fontFamily: 'inherit' }} />
            <label style={{ display: 'block', fontSize: 11, fontWeight: 800, color: theme.textMid, marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Date & time</label>
            <input type="datetime-local" value={editScheduledAt} onChange={(e) => setEditScheduledAt(e.target.value)} style={{ width: '100%', padding: '11px 12px', fontSize: 14, border: `1px solid ${theme.border}`, borderRadius: 10, boxSizing: 'border-box', marginBottom: 12, fontFamily: 'inherit' }} />
            <p style={{ margin: '-8px 0 12px 0', fontSize: 10.5, color: theme.textLight }}>Must be at least 5 minutes in the future.</p>
            <label style={{ display: 'block', fontSize: 12.5, color: theme.tealDeep, fontWeight: 700, cursor: 'pointer', marginBottom: 16 }}>
              🎬 {editTrailerFile ? editTrailerFile.name.slice(0, 26) : (editingShow.trailer_url ? 'Change trailer video' : 'Add trailer video (optional)')}
              <input type="file" accept="video/*" onChange={(e) => setEditTrailerFile(e.target.files[0] || null)} style={{ display: 'none' }} />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={saveEditedShow} disabled={editSaving} style={{ flex: 1, padding: 12, background: theme.tealDeep, color: '#fff', border: 'none', borderRadius: 10, fontWeight: 800, fontSize: 14 }}>{editSaving ? 'Saving…' : 'Save changes'}</button>
              <button onClick={() => setEditingShow(null)} style={{ flex: 1, padding: 12, background: theme.bg, color: theme.textMid, border: `1px solid ${theme.border}`, borderRadius: 10, fontWeight: 700, fontSize: 14 }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        show={!!cancelConfirmId}
        onClose={() => setCancelConfirmId(null)}
        onConfirm={confirmCancelShow}
        title="Cancel this scheduled live?"
        consequence="It will disappear from Upcoming immediately and be moved to Past/Ended. This cannot be undone."
        confirmLabel={cancellingId ? 'Cancelling…' : 'Cancel show'}
      />

      <Toast msg={toastMsg} type={toastType} actionLabel={toastActionLabel} onAction={toastOnAction} />

      {isMobile && <BottomNav />}
    </div>
  )

  if (isMobile) return bodyContent

  return (
    <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
      {bodyContent}
    </AppShell>
  )
}

export default Profile
