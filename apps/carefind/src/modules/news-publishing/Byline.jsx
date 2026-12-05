// The byline of a story: "By Joseph, Daniel and Mary", linked to each member's CareFind profile, with their photos.
// Compact on purpose: at most three names and three photos in the header ("… and 2 others"); everyone, with who is
// the lead writer and who is a co-author, is one tap away in the "All authors" list. A single author looks as the
// byline always did.
//
// Props: authors (from articleAuthors), date (already formatted, optional), linkProfiles (default true; false where
// the byline sits inside another link or in a preview).
import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { theme } from '../../styles/theme'
import VerifiedBadge from '../../components/VerifiedBadge.jsx'
import { professionalPath } from '../../lib/seo/slugs.js'

const MAX_SHOWN = 3

export function AuthorAvatar({ author, size = 38, ring = false, style }) {
  const base = {
    width: size, height: size, borderRadius: '50%', flexShrink: 0, boxSizing: 'border-box',
    border: ring ? '2px solid #fff' : 'none', boxShadow: ring ? `0 0 0 1px ${theme.border}` : 'none', ...style,
  }
  if (author?.avatarUrl) {
    return <img src={author.avatarUrl} alt="" loading="lazy" style={{ ...base, objectFit: 'cover', background: theme.bg }} />
  }
  return (
    <span aria-hidden="true" style={{ ...base, background: theme.tealDeep, color: '#fff', fontWeight: 900, fontSize: Math.round(size * 0.4), display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
      {(author?.name || 'C').charAt(0).toUpperCase()}
    </span>
  )
}

function AuthorName({ author, linkProfiles, strong }) {
  const style = { color: theme.navy, fontWeight: strong ? 800 : 700, textDecoration: 'none' }
  if (!linkProfiles || !author.id) return <span style={style}>{author.name}</span>
  const path = professionalPath({ id: author.id, full_name: author.name, specialty: author.profile?.specialty, verification_label: author.profile?.verification_label })
  return <Link to={path} style={{ ...style, textDecoration: 'underline', textDecorationColor: theme.border, textUnderlineOffset: 3 }}>{author.name}</Link>
}

export default function Byline({ authors = [], date, linkProfiles = true }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  if (!authors.length) return null
  const [lead] = authors
  const several = authors.length > 1
  const shown = authors.slice(0, MAX_SHOWN)
  const hidden = authors.length - shown.length

  return (
    <div style={{ padding: '12px 0', borderTop: `1px solid ${theme.border}`, borderBottom: `1px solid ${theme.border}`, marginBottom: 18, fontFamily: theme.fontFamily }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>
          {shown.map((a, i) => (
            <AuthorAvatar key={a.id || i} author={a} size={several ? 34 : 38} ring={several} style={i ? { marginLeft: -10 } : undefined} />
          ))}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <p style={{ margin: 0, fontSize: 13, color: theme.textMid, lineHeight: 1.45 }}>
            By{' '}
            {shown.map((a, i) => (
              <span key={a.id || i}>
                {i > 0 && (i === shown.length - 1 && !hidden ? ' and ' : ', ')}
                <AuthorName author={a} linkProfiles={linkProfiles} strong={i === 0} />
                {!several && <VerifiedBadge profile={a.profile} size={14} style={{ marginLeft: 4 }} />}
              </span>
            ))}
            {hidden > 0 && ` and ${hidden} ${hidden === 1 ? 'other' : 'others'}`}
          </p>
          {date && <p style={{ margin: 0, fontSize: 12, color: theme.textLight }}>{date}</p>}
        </div>
        {several && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls={listId}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 36, padding: '0 10px', borderRadius: 18, border: `1px solid ${theme.border}`, background: '#fff', color: theme.tealDeep, fontSize: 12, fontWeight: 800, cursor: 'pointer', flexShrink: 0, fontFamily: 'inherit' }}
          >
            All authors ({authors.length})
            {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          </button>
        )}
      </div>

      {several && (
        <ul id={listId} hidden={!open} aria-label="Authors of this story" style={{ listStyle: 'none', margin: '12px 0 0', padding: 0, display: open ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}>
          {authors.map((a, i) => (
            <li key={a.id || i} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <AuthorAvatar author={a} size={32} />
              <div style={{ minWidth: 0, fontSize: 13, lineHeight: 1.35 }}>
                <AuthorName author={a} linkProfiles={linkProfiles} strong={a === lead} />
                <VerifiedBadge profile={a.profile} size={12} style={{ marginLeft: 6 }} />
                <div style={{ fontSize: 11.5, color: a.role === 'lead' ? theme.tealDeep : theme.textLight, fontWeight: a.role === 'lead' ? 800 : 600 }}>
                  {a.role === 'lead' ? 'Lead writer' : 'Co-author'}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
