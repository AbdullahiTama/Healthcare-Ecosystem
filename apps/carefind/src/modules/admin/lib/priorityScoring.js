import { CATEGORY_PRIORITY } from '../../../lib/healthContent.js'

const CONTENT_TYPE_WEIGHT = {
  text: 5,
  question: 10,
  review: 15,
  article: 20,
  visual: 25,
  premium: 30,
};

const PRIORITY_THRESHOLDS = { urgent: 100, high: 60, medium: 30, low: 0 };

export function calculatePriorityScore(item) {
  const reportCount = item.report_count || item.reports_count || 0;
  const ageHours = item.created_at
    ? Math.min((Date.now() - new Date(item.created_at).getTime()) / 3600000, 720)
    : 0;
  const contentType = item.post_type || item.type || 'text';
  const contentWeight = CONTENT_TYPE_WEIGHT[contentType] ?? 5;
  const authorViolations = item.author_violation_count || 0;
  // A report of dangerous or misleading health content is ranked above ordinary reports (lib/healthContent.js): the
  // most serious category among the item's reports counts once.
  const categoryWeight = Math.max(0, ...(item.categories || []).map((c) => CATEGORY_PRIORITY[c] || 0));

  return Math.min(Math.round(
    (reportCount * 30) +
    (ageHours * 0.5) +
    contentWeight +
    (authorViolations * 20) +
    categoryWeight
  ), 500);
}

export function getPriorityLevel(score) {
  if (score >= PRIORITY_THRESHOLDS.urgent) return 'urgent';
  if (score >= PRIORITY_THRESHOLDS.high) return 'high';
  if (score >= PRIORITY_THRESHOLDS.medium) return 'medium';
  return 'low';
}

// The moderation queue: pending reports grouped by the post they are about, and pending verification requests.
//
// Each item carries the ids its actions need. A post item lists every pending report about that post (`reportIds`), so
// "Keep post" closes exactly those reports and "Remove post" deletes the post (the server then closes its reports as
// content_removed). A report whose post no longer exists stands alone. Keys are namespaced (post:<id>, report:<id>,
// verification:<id>) so a report and a verification can never collide. The old version used the post id as the
// report's id, so resolving it sent a post id to resolve_report and failed.
//
// Reports about a news article (news_id, carefind_20270414) are grouped by article. A moderator dismisses them here; an
// article is taken down in News (reject keeps its history), so its item links there instead of deleting anything.
export function getModerationItems({ reports = [], verifications = [] }) {
  const items = []
  const byPost = new Map()
  const byNews = new Map()

  for (const r of reports) {
    if (r.status && r.status !== 'pending') continue
    if (r.news_id) {
      const group = byNews.get(r.news_id) || { reports: [], article: r.news || null }
      group.reports.push(r)
      if (!group.article && r.news) group.article = r.news
      byNews.set(r.news_id, group)
      continue
    }
    if (!r.post_id) {
      const score = calculatePriorityScore({ report_count: 1, created_at: r.created_at, categories: [r.category] })
      items.push({
        key: `report:${r.id}`, kind: 'orphan_report', reportIds: [r.id], postId: null,
        title: r.reason || 'Report', description: 'The reported post no longer exists.',
        reasons: [r.reason].filter(Boolean), created_at: r.created_at, score, priority: getPriorityLevel(score),
      })
      continue
    }
    const group = byPost.get(r.post_id) || { reports: [], post: r.posts || null }
    group.reports.push(r)
    if (!group.post && r.posts) group.post = r.posts
    byPost.set(r.post_id, group)
  }

  for (const [postId, { reports: group, post }] of byPost) {
    const oldest = group.reduce((a, r) => (new Date(r.created_at) < new Date(a) ? r.created_at : a), group[0].created_at)
    const score = calculatePriorityScore({ report_count: group.length, created_at: oldest, post_type: post?.post_type || 'text', categories: group.map((r) => r.category) })
    const reasons = [...new Set(group.map((r) => r.reason).filter(Boolean))]
    items.push({
      key: `post:${postId}`, kind: 'post', postId, reportIds: group.map((r) => r.id), authorId: post?.user_id || null,
      title: reasons[0] || 'Reported post', description: post?.content?.slice(0, 240) || '',
      postType: post?.post_type || null, reasons, created_at: oldest, score, priority: getPriorityLevel(score),
    })
  }

  for (const [newsId, { reports: group, article }] of byNews) {
    const oldest = group.reduce((a, r) => (new Date(r.created_at) < new Date(a) ? r.created_at : a), group[0].created_at)
    const score = calculatePriorityScore({ report_count: group.length, created_at: oldest, post_type: 'article', categories: group.map((r) => r.category) })
    const reasons = [...new Set(group.map((r) => r.reason).filter(Boolean))]
    items.push({
      key: `news:${newsId}`, kind: 'news', newsId, reportIds: group.map((r) => r.id),
      title: reasons[0] || 'Reported article', description: article?.headline || 'The reported article',
      articleStatus: article?.status || null, reasons, created_at: oldest, score, priority: getPriorityLevel(score),
    })
  }

  for (const v of verifications) {
    if (v.status !== 'pending') continue
    const score = calculatePriorityScore({ report_count: 0, created_at: v.created_at })
    items.push({
      key: `verification:${v.id}`, kind: 'verification', verificationId: v.id, userId: v.user_id,
      title: `Verification: ${v.full_name || 'Unnamed applicant'}`,
      description: [v.profession, v.workplace].filter(Boolean).join(' at ') || 'No profession given',
      reasons: [], created_at: v.created_at, score, priority: getPriorityLevel(score),
    })
  }

  items.sort((a, b) => b.score - a.score)
  return items
}
