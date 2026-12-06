// A News story reposted into the community feed is a `posts` row with post_type 'news_repost' and repost_of_news set,
// written only by news_engage (carefind_20270305_news_engagement.sql), with the repost marker as its content. Every
// surface that lists posts (the feed, profile grids) must recognise it before treating it as an ordinary repost.
export const isNewsRepost = (post) => !!post?.repost_of_news || post?.post_type === 'news_repost'

// The story ids a page of posts needs, for one lookup.
export const newsRepostIds = (posts) => [...new Set((posts || []).filter(isNewsRepost).map((p) => p.repost_of_news).filter(Boolean))]

// A profile's posts with each news repost's story attached as `news_story`. A news repost whose story is not (or no
// longer) published is left out: an unpublished story must not be advertised. Any failure leaves the news reposts
// out and keeps the rest of the profile working.
export async function withNewsStories(posts, repo) {
  const list = posts || []
  const rows = list.filter(isNewsRepost)
  if (rows.length === 0) return list
  try {
    const known = Object.fromEntries(rows.filter((p) => p.repost_of_news).map((p) => [p.id, p.repost_of_news]))
    const missing = rows.filter((p) => !p.repost_of_news).map((p) => p.id)
    const targets = { ...known, ...(missing.length ? await repo.getNewsRepostTargets(missing) : {}) }
    const stories = await repo.getStoriesByIds(Object.values(targets))
    return list.flatMap((p) => {
      if (!isNewsRepost(p)) return [p]
      const story = stories[targets[p.id]]
      return story ? [{ ...p, repost_of_news: targets[p.id], news_story: story }] : []
    })
  } catch (err) {
    console.error('[news] could not load reposted stories for the profile:', err)
    return list.filter((p) => !isNewsRepost(p))
  }
}
