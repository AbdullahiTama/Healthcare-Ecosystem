// What kind of health content an article is (lib/healthContent.js): official public health information, a clinician
// review (who and when), or sponsored. Ordinary news shows nothing. The reviewer's name comes from their public
// profile; while it loads the notice still says that a clinician reviewed the article.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { BadgeCheck, Landmark, Megaphone } from 'lucide-react'
import { theme } from '../../styles/theme'
import { contentLabelNotice } from '../../lib/healthContent.js'
import { professionalPath } from '../../lib/seo/slugs.js'
import { newsRepository } from './repositories'

const STYLE = {
  official: { Icon: Landmark, bg: theme.tealMist, fg: theme.tealDeep },
  reviewed: { Icon: BadgeCheck, bg: theme.tealMist, fg: theme.tealDeep },
  sponsored: { Icon: Megaphone, bg: theme.amberBg, fg: theme.amberText },
}

export default function ContentLabel({ article }) {
  const reviewerId = article?.content_label === 'clinician_reviewed' ? article.clinical_reviewer_id : null
  // undefined while loading (or when it could not be read), null when the profile does not exist.
  const [reviewer, setReviewer] = useState(undefined)

  useEffect(() => {
    let cancelled = false
    setReviewer(undefined)
    if (!reviewerId) return undefined
    newsRepository.getReviewer(reviewerId)
      .then((p) => { if (!cancelled) setReviewer(p) })
      // A failed read is not "no longer available": the notice keeps the general wording.
      .catch((e) => { console.warn('[news] reviewer profile could not be loaded:', e?.message) })
    return () => { cancelled = true }
  }, [reviewerId])

  const notice = contentLabelNotice(article, reviewer)
  if (!notice) return null
  const { Icon, bg, fg } = STYLE[notice.kind]
  return (
    <aside aria-label={notice.title} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', margin: '0 0 18px', padding: '10px 12px', borderRadius: 10, background: bg, color: fg, fontFamily: theme.fontFamily }}>
      <Icon size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
      <div style={{ fontSize: 13, lineHeight: 1.5 }}>
        <strong style={{ display: 'block', fontSize: 12.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{notice.title}</strong>
        <span>{notice.text}</span>
        {notice.reviewerId && reviewer && (
          <> <Link to={professionalPath({ id: reviewer.id, full_name: reviewer.full_name || reviewer.display_name, verification_label: reviewer.verification_label })} style={{ color: fg, fontWeight: 700 }}>View the reviewer’s profile</Link></>
        )}
        {notice.link && (
          <> <a href={notice.link.href} target="_blank" rel="noopener noreferrer" style={{ color: fg, fontWeight: 700 }}>{notice.link.label}</a></>
        )}
      </div>
    </aside>
  )
}
