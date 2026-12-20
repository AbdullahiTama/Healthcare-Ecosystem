// Health content governance (CareFind healthcare access, Phase 11.3; carefind_20270414_referrals_and_health_content).
//
// One vocabulary for:
//   * what kind of content a news article is (its label, set by a News editor), and what the reader is told about it;
//   * why someone reports a post or an article, with the category the moderation queue ranks by;
//   * filing a report, before and after the migration.
//
// Rules the wording keeps:
//   * A clinician review names the reviewer and the date, and says what it covers (this text, on that date). It is not
//     an endorsement of a product, a provider or the author.
//   * Sponsored content and promotions say so before the reader reaches the text, and say they are not medical advice.
//   * Ordinary news and community posts are not presented as reviewed.

export const CONTENT_LABELS = ['news', 'official_public_health', 'clinician_reviewed', 'sponsored']

const dateText = (value) => {
  const d = value ? new Date(value) : null
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    : null
}

// What the article page shows about an article's label. `reviewer` is the reviewer's public profile
// ({ id, display_name, full_name, verification_label }) when the label is clinician_reviewed; undefined while it
// loads; null when it could not be found.
// Returns null for ordinary news (nothing extra is said) and for an unknown label.
export function contentLabelNotice(article, reviewer) {
  const label = article?.content_label || 'news'
  if (label === 'official_public_health' && article.label_source_name) {
    return {
      kind: 'official',
      title: 'Official public health information',
      text: `From ${article.label_source_name}. Check the official source for the latest advice.`,
      link: article.label_source_url ? { href: article.label_source_url, label: `Open ${article.label_source_name}` } : null,
    }
  }
  if (label === 'clinician_reviewed' && article.clinical_reviewed_at) {
    const name = reviewer ? (reviewer.display_name || reviewer.full_name || null) : null
    const role = reviewer?.verification_label ? ` (${reviewer.verification_label})` : ''
    const when = dateText(article.clinical_reviewed_at)
    return {
      kind: 'reviewed',
      title: 'Reviewed by a clinician',
      text: `${name ? `Reviewed by ${name}${role}` : reviewer === undefined ? 'Reviewed by a verified professional'
        : 'Reviewed by a verified professional whose profile is no longer available'}`
        + `${when ? ` on ${when}` : ''}. The review covers this article as it was then. It is not personal medical advice.`,
      reviewerId: reviewer?.id || null,
      link: null,
    }
  }
  if (label === 'sponsored' && article.sponsor_name) {
    return {
      kind: 'sponsored',
      title: 'Sponsored',
      text: `Paid for by ${article.sponsor_name}. This is advertising, not medical advice or a recommendation from CareFind.`,
      link: null,
    }
  }
  return null
}

// Why a reader reports something. The first three are the health categories the moderation queue ranks first.
export const REPORT_OPTIONS = [
  { reason: 'Dangerous health advice', category: 'dangerous_health_advice', hint: 'Could lead someone to harm themselves or delay urgent care' },
  { reason: 'Misleading health claim', category: 'misleading_health_claim', hint: 'A cure, test or treatment claim that is false or unsupported' },
  { reason: 'Hidden advertising', category: 'undisclosed_promotion', hint: 'Promotes a product or business without saying so' },
  { reason: 'Spam', category: 'spam' },
  { reason: 'Harassment', category: 'harassment' },
  { reason: 'Inappropriate content', category: 'inappropriate' },
]

// The category for a reason, including the reason older screens sent ("False medical information").
export function reportCategory(reason) {
  const found = REPORT_OPTIONS.find((o) => o.reason === reason)
  if (found) return found.category
  if (reason === 'False medical information') return 'misleading_health_claim'
  return 'other'
}

// How much a report's category adds to the moderation priority score (lib/priorityScoring.js). Dangerous health
// advice reaches "urgent" with one report.
export const CATEGORY_PRIORITY = {
  dangerous_health_advice: 90,
  misleading_health_claim: 45,
  undisclosed_promotion: 25,
}

export const CATEGORY_LABEL = {
  dangerous_health_advice: 'Dangerous health advice',
  misleading_health_claim: 'Misleading health claim',
  undisclosed_promotion: 'Hidden advertising',
  spam: 'Spam',
  harassment: 'Harassment',
  inappropriate: 'Inappropriate content',
  other: 'Other',
}

const missingColumn = (e) => ['42703', 'PGRST204'].includes(String(e?.code ?? ''))
  || /column .* (does not exist|of '.*' in the schema cache)|could not find the '.*' column/i.test(String(e?.message ?? ''))

// Files a report about one post ({ postId }) or one news article ({ newsId }).
// Returns 'sent', 'already' (this person's report about this article is still open) or 'unavailable' (reporting
// articles needs the migration). Throws on any other failure.
// Before the migration a post report is sent without its category, as it always was.
export async function fileReport(client, { userId, postId = null, newsId = null, reason }) {
  if (!userId) throw new Error('Sign in to report.')
  if (!postId === !newsId) throw new Error('A report is about one post or one article.')
  const base = { reporter_id: userId, reason }
  const row = { ...base, category: reportCategory(reason), ...(postId ? { post_id: postId } : { news_id: newsId }) }
  const { error } = await client.from('reports').insert(row)
  if (!error) return 'sent'
  if (String(error.code) === '23505') return 'already'
  if (missingColumn(error)) {
    if (newsId) return 'unavailable'
    const retry = await client.from('reports').insert({ ...base, post_id: postId })
    if (retry.error) throw retry.error
    return 'sent'
  }
  throw error
}
