// Who wrote a story, in byline order, and how to say it. One model for the composer preview, the News list, the
// article page, the admin review screen and the crawler page, so they always name the same people the same way.
//
// The lead writer is news.author_id (with its `profiles` row); co-authors are news_contributors rows, each with the
// name recorded when they were credited and, where readable, their current profile. A current profile name wins over
// the recorded one (people rename themselves); the recorded name is the fallback. CAREFIND_TECHNICAL_DECISIONS.md D11.

export const MAX_CONTRIBUTORS = 10
export const LEAD_FALLBACK_NAME = 'CareFind Contributor'

const clean = (s) => (typeof s === 'string' ? s.trim() : '')

// A member's public name: full name, else display name, else ''.
export function memberName(profile) {
  return clean(profile?.full_name) || clean(profile?.display_name)
}

// Only an https image is drawn: avatar_url is text the member typed or uploaded, and the page never loads anything
// else from it.
export function safeAvatarUrl(url) {
  return typeof url === 'string' && /^https:\/\/[^\s"'()<>\\]+$/i.test(url.trim()) ? url.trim() : null
}

// article: { author_id, profiles, news_contributors: [{ user_id, position, display_name, profiles }] }
// → [{ id, name, avatarUrl, profile, role: 'lead' | 'coauthor' }], lead first, co-authors by position.
export function articleAuthors(article) {
  if (!article) return []
  const lead = {
    id: article.author_id || null,
    name: memberName(article.profiles) || LEAD_FALLBACK_NAME,
    avatarUrl: safeAvatarUrl(article.profiles?.avatar_url),
    profile: article.profiles || null,
    role: 'lead',
  }
  const credits = Array.isArray(article.news_contributors) ? article.news_contributors : []
  const coauthors = [...credits]
    .filter((c) => c && c.user_id && c.user_id !== lead.id)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((c) => ({
      id: c.user_id,
      name: memberName(c.profiles) || clean(c.display_name) || 'CareFind member',
      avatarUrl: safeAvatarUrl(c.profiles?.avatar_url),
      profile: c.profiles || null,
      role: 'coauthor',
    }))
  return [lead, ...coauthors]
}

// ["Joseph"] → "Joseph"; two → "Joseph and Daniel"; three → "Joseph, Daniel and Mary";
// more than `max` → "Joseph, Daniel, Mary and 2 others".
export function bylineText(names, { max = 3 } = {}) {
  const list = (names || []).map(clean).filter(Boolean)
  if (list.length <= 1) return list[0] || ''
  if (list.length > max) {
    const rest = list.length - max
    return `${list.slice(0, max).join(', ')} and ${rest} ${rest === 1 ? 'other' : 'others'}`
  }
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

// The co-author ids to send, in order, from the picker's value.
export const contributorIds = (value) => (value || []).map((c) => c.id).filter(Boolean)

// Picker items from the rows the database returns (search_news_contributors, get_my_news_draft, admin get_news).
export function pickerItem(row) {
  return {
    id: row.id || row.user_id,
    name: memberName(row) || clean(row.name) || clean(row.display_name) || 'CareFind member',
    avatarUrl: safeAvatarUrl(row.avatar_url),
    isVerified: !!row.is_verified,
    label: clean(row.verification_label) || clean(row.specialty),
  }
}
