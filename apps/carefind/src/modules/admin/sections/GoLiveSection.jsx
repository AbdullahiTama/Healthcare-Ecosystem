// Platform live shows: start one now or schedule it, run its control room, and end it.
//
// Each live show has its own control room (get_live_control with that show's id), so items, comments and statistics
// never mix between shows. A statistic the server could not read arrives as null and is shown as unavailable, not 0.
// Media is uploaded first and nothing is posted if the upload fails. Guest invitations that could not be recorded are
// listed by the server (failedGuests) and shown, not reported as sent.
import { useState } from 'react'
import { Eye, Gift, Heart, RefreshCw, Share2 } from 'lucide-react'
import { Button, Card, Empty, ErrorState, Input, Loading, Pill, Textarea } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminPageHeader, timeAgo } from '../ui'
import { useAdmin } from '../AdminContext.jsx'
import { describeQueryError, useAdminMutation, useAdminQuery } from '../hooks/useAdminQuery.js'
import { useDebouncedValue } from '../hooks/useDebouncedValue.js'
import { uploadMedia } from '../lib/adminUpload.js'
import MediaPicker from '../components/MediaPicker.jsx'
import VoiceRecorder from '../../../components/VoiceRecorder.jsx'
import SlideUploader from '../../../components/SlideUploader.jsx'
import VideoUploader from '../../../components/VideoUploader.jsx'
import VideoRecorder from '../../../components/VideoRecorder.jsx'

const INVALIDATE = ['list_live_shows', 'get_dashboard_summary']
const MAX_GUESTS = 20
const nameOf = (u) => u?.full_name || u?.display_name || 'Unnamed member'

// The earliest time a show can be scheduled for, as a datetime-local value in the admin's own time zone.
function localNow(offsetMinutes = 5) {
  const d = new Date(Date.now() + offsetMinutes * 60000)
  d.setSeconds(0, 0)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function Stat({ icon: Icon, label, value }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: theme.textDark }}>
      <Icon size={15} aria-hidden="true" color={theme.textMid} />
      <span>{label}: <strong>{value == null ? 'Unavailable' : value.toLocaleString()}</strong></span>
    </div>
  )
}

function ItemPreview({ item }) {
  if (item.kind === 'text') return <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.content}</span>
  if (item.kind === 'image') return <img src={item.content} alt="Image posted to the show" style={{ maxWidth: 160, borderRadius: 6, display: 'block' }} />
  if (item.kind === 'slide') {
    const [url, n, total] = (item.content || '').split('|||')
    return <span><span style={{ fontSize: 11.5, fontWeight: 700 }}>Slide {n}{total ? ` of ${total}` : ''}</span><img src={url} alt={`Slide ${n}`} style={{ maxWidth: 160, borderRadius: 6, display: 'block', marginTop: 2 }} /></span>
  }
  if (item.kind === 'voice') return <audio controls src={item.content} style={{ maxWidth: 240 }} aria-label="Voice note posted to the show" />
  if (item.kind === 'video') return <video controls src={item.content} style={{ maxWidth: 240, borderRadius: 6 }} aria-label="Video posted to the show" />
  return <span>{item.kind}</span>
}

function ControlRoom({ show }) {
  const { canDo, confirm, notify } = useAdmin()
  const { run, pending } = useAdminMutation()
  const control = useAdminQuery('get_live_control', { showId: show.id }, { refetchInterval: 10_000, staleTime: 5_000 })
  const [text, setText] = useState('')
  const [image, setImage] = useState(null)
  const [posting, setPosting] = useState(false)
  const [postError, setPostError] = useState('')
  const canPost = canDo('post_live_item')
  const invalidate = ['get_live_control']

  async function post(kind, content) {
    const result = await run('post_live_item', { showId: show.id, kind, content }, { invalidate })
    return result !== null
  }

  async function send(e) {
    e.preventDefault()
    if (!text.trim() && !image) return
    setPosting(true)
    setPostError('')
    try {
      if (image) {
        const url = await uploadMedia('live-media', image, 'image', `live-${show.id}`)
        if (!(await post('image', url))) return
        setImage(null)
      }
      if (text.trim()) {
        if (!(await post('text', text.trim()))) return
        setText('')
      }
      notify('Posted to the show.', 'success')
    } catch (err) {
      setPostError(err.message)
    } finally {
      setPosting(false)
    }
  }

  async function hide(c) {
    const ok = await confirm({ title: 'Hide this comment?', consequence: `“${(c.content || '').slice(0, 100)}” is hidden from viewers of this show.`, confirmLabel: 'Hide comment' })
    if (ok) await run('hide_live_comment', { id: c.id }, { success: 'Comment hidden.', invalidate })
  }

  const data = control.data
  return (
    <div style={{ marginTop: 14, borderTop: `1px solid ${theme.border}`, paddingTop: 14 }}>
      {control.isLoading && <Loading text="Loading the control room…" />}
      {control.error && (() => { const e = describeQueryError(control.error); return <ErrorState message={`The control room could not be loaded: ${e.message}`} onRetry={e.retryable ? () => control.refetch() : undefined} /> })()}
      {data && (
        <>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginBottom: 14 }} aria-label="Show statistics" role="group">
            <Stat icon={Eye} label="Views" value={data.stats.views} />
            <Stat icon={Heart} label="Likes" value={data.stats.likes} />
            <Stat icon={Share2} label="Shares" value={data.stats.shares} />
            <Stat icon={Gift} label="Gift coins" value={data.stats.gifts} />
          </div>

          {canPost && (
            <form onSubmit={send} style={{ display: 'grid', gap: 10, marginBottom: 14 }} aria-label={`Post to ${show.title}`}>
              <Textarea label="Message" value={text} onChange={setText} rows={2} maxLength={2000} />
              <MediaPicker label="Image" kind="image" file={image} onChange={setImage} />
              {postError && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.danger }}>{postError}</p>}
              <div><Button type="submit" variant="primary" disabled={posting || (!text.trim() && !image)} loading={posting}>{posting ? 'Posting…' : 'Post'}</Button></div>
            </form>
          )}
          {canPost && (
            // Outside the form: these shared recorders render their own buttons, which must not submit it.
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))', marginBottom: 14 }}>
              <VoiceRecorder showId={show.id} onRecorded={(url) => post('voice', url)} />
              <SlideUploader showId={show.id} onPostSlide={(url, n, total) => post('slide', `${url}|||${n}|||${total}`)} />
              <VideoRecorder showId={show.id} onRecorded={(url) => post('video', url)} />
              <VideoUploader showId={show.id} onUploaded={(url) => post('video', url)} />
            </div>
          )}

          <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))' }}>
            <section aria-labelledby={`items-${show.id}`}>
              <h3 id={`items-${show.id}`} style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 800 }}>Posted ({data.items.length})</h3>
              {data.items.length === 0 && <p style={{ fontSize: 12.5, color: theme.textLight, margin: 0 }}>Nothing posted yet.</p>}
              <div style={{ maxHeight: 360, overflowY: 'auto', display: 'grid', gap: 8 }}>
                {data.items.map((it) => (
                  <div key={it.id} style={{ fontSize: 12.5, color: theme.textMid, borderBottom: `1px solid ${theme.border}`, paddingBottom: 6 }}>
                    <span style={{ display: 'block', fontSize: 11, color: theme.textLight }}>{it.kind} · {timeAgo(it.created_at)}</span>
                    <ItemPreview item={it} />
                  </div>
                ))}
              </div>
            </section>
            <section aria-labelledby={`comments-${show.id}`}>
              <h3 id={`comments-${show.id}`} style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 800 }}>Comments ({data.comments.length})</h3>
              {data.comments.length === 0 && <p style={{ fontSize: 12.5, color: theme.textLight, margin: 0 }}>No comments yet.</p>}
              <div style={{ maxHeight: 360, overflowY: 'auto', display: 'grid', gap: 6 }}>
                {data.comments.map((c) => (
                  <div key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', justifyContent: 'space-between', fontSize: 12.5, borderBottom: `1px solid ${theme.border}`, paddingBottom: 6, opacity: c.hidden ? 0.6 : 1 }}>
                    <span style={{ minWidth: 0 }}>
                      <strong>{c.author_name || 'Member'}</strong> <span style={{ color: theme.textLight }}>{timeAgo(c.created_at)}</span>
                      <span style={{ display: 'block', overflowWrap: 'anywhere', color: theme.textMid }}>{c.content}</span>
                    </span>
                    {c.hidden ? <Pill label="Hidden" type="gray" /> : canDo('hide_live_comment') && <Button variant="ghost" disabled={Boolean(pending)} onClick={() => hide(c)}>Hide</Button>}
                  </div>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  )
}

function GuestPicker({ guests, onChange }) {
  const [search, setSearch] = useState('')
  const term = useDebouncedValue(search.trim())
  const results = useAdminQuery('list_user_profiles', { search: term, pageSize: 8 }, { enabled: term.length >= 2 })
  const chosen = new Set(guests.map((g) => g.id))
  const toggle = (u) => onChange(chosen.has(u.id) ? guests.filter((g) => g.id !== u.id) : guests.length >= MAX_GUESTS ? guests : [...guests, { id: u.id, name: nameOf(u) }])

  return (
    <div>
      <Input label={`Invite co-hosts (optional, up to ${MAX_GUESTS})`} value={search} onChange={setSearch} placeholder="Type at least 2 letters of a name" />
      {guests.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '8px 0' }} aria-label="Invited co-hosts">
          {guests.map((g) => (
            <button key={g.id} type="button" onClick={() => onChange(guests.filter((x) => x.id !== g.id))} aria-label={`Remove ${g.name}`} style={{ minHeight: 36, padding: '4px 10px', borderRadius: 999, border: `1px solid ${theme.border}`, background: theme.tealMist || 'white', cursor: 'pointer', fontSize: 12.5 }}>
              {g.name} ×
            </button>
          ))}
        </div>
      )}
      {term.length >= 2 && (
        <div style={{ marginTop: 6 }}>
          {results.isLoading && <span style={{ fontSize: 12.5, color: theme.textLight }}>Searching…</span>}
          {results.error && <span role="alert" style={{ fontSize: 12.5, color: theme.danger }}>Search failed: {results.error.message}</span>}
          {results.data && results.data.data.length === 0 && <span style={{ fontSize: 12.5, color: theme.textLight }}>No members found.</span>}
          {results.data?.data.map((u) => (
            <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" checked={chosen.has(u.id)} disabled={!chosen.has(u.id) && guests.length >= MAX_GUESTS} onChange={() => toggle(u)} />
              {nameOf(u)}{u.is_verified ? <Pill label="Verified" type="green" /> : null}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

function NewShowForm() {
  const { canDo, notify } = useAdmin()
  const { run } = useAdminMutation()
  const canStart = canDo('start_live_show')
  const canSchedule = canDo('schedule_show')
  const [mode, setMode] = useState(canStart ? 'now' : 'later')
  const [title, setTitle] = useState('')
  const [when, setWhen] = useState('')
  const [trailer, setTrailer] = useState(null)
  const [guests, setGuests] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const future = when && new Date(when).getTime() > Date.now()
  const valid = title.trim() && (mode === 'now' || future)

  async function submit(e) {
    e.preventDefault()
    if (!valid) return
    setSaving(true); setError(''); setWarning('')
    try {
      const guestIds = guests.map((g) => g.id)
      let result
      if (mode === 'now') {
        result = await run('start_live_show', { title: title.trim(), guestIds }, { invalidate: INVALIDATE })
      } else {
        const trailerUrl = trailer ? await uploadMedia('live-media', trailer, 'video', 'trailer') : null
        result = await run('schedule_show', { title: title.trim(), scheduledAt: new Date(when).toISOString(), trailerUrl, guestIds }, { invalidate: INVALIDATE })
      }
      if (!result) return
      const failed = result.failedGuests || []
      const names = failed.map((id) => guests.find((g) => g.id === id)?.name || 'a member')
      if (failed.length) setWarning(`The show was ${mode === 'now' ? 'started' : 'scheduled'}, but ${failed.length === 1 ? 'the invitation' : `${failed.length} invitations`} could not be sent: ${names.join(', ')}.`)
      notify(mode === 'now' ? 'You are live.' : 'Show scheduled.', 'success')
      setTitle(''); setWhen(''); setTrailer(null); setGuests([])
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (!canStart && !canSchedule) return null
  return (
    <Card style={{ padding: 18, marginBottom: 18 }}>
      <form onSubmit={submit} aria-labelledby="new-show-title" style={{ display: 'grid', gap: 12 }}>
        <h2 id="new-show-title" style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.textDark }}>New live show</h2>
        {canStart && canSchedule && (
          <fieldset style={{ border: 'none', padding: 0, margin: 0, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>When</legend>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 44, fontSize: 13 }}><input type="radio" name="show-mode" checked={mode === 'now'} onChange={() => setMode('now')} /> Go live now</label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 44, fontSize: 13 }}><input type="radio" name="show-mode" checked={mode === 'later'} onChange={() => setMode('later')} /> Schedule for later</label>
          </fieldset>
        )}
        <Input label="Title" value={title} onChange={setTitle} required maxLength={140} />
        {mode === 'later' && (
          <>
            <Input label="Starts at" type="datetime-local" value={when} onChange={setWhen} min={localNow(1)} required error={when && !future ? 'Choose a time in the future.' : undefined} />
            <MediaPicker label="Trailer video" kind="video" file={trailer} onChange={setTrailer} />
          </>
        )}
        <GuestPicker guests={guests} onChange={setGuests} />
        {error && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.danger }}>{error}</p>}
        {warning && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: theme.warning }}>{warning}</p>}
        <div><Button type="submit" variant="primary" disabled={!valid || saving} loading={saving}>{saving ? 'Working…' : mode === 'now' ? 'Go live' : 'Schedule show'}</Button></div>
      </form>
    </Card>
  )
}

export default function GoLiveSection() {
  const { canDo, confirm } = useAdmin()
  const { run, pending } = useAdminMutation()
  const [openRoom, setOpenRoom] = useState(null)
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_live_shows', {}, { refetchInterval: 30_000 })
  const active = data?.active || []
  const scheduled = data?.scheduled || []

  async function endShow(s) {
    const ok = await confirm({ title: `End “${s.title}”?`, consequence: 'The show stops for every viewer and cannot be restarted.', confirmLabel: 'End show' })
    if (ok && await run('end_live_show', { showId: s.id }, { success: 'Show ended.', invalidate: INVALIDATE })) setOpenRoom(null)
  }
  async function startScheduled(s) {
    const ok = await confirm({ title: `Start “${s.title}” now?`, consequence: 'The show goes live straight away, before its scheduled time if that has not come yet.', confirmLabel: 'Go live', danger: false })
    if (ok) await run('start_scheduled_show', { showId: s.id }, { success: 'You are live.', invalidate: INVALIDATE })
  }
  async function cancel(s) {
    const ok = await confirm({ title: `Cancel “${s.title}”?`, consequence: 'The scheduled show is cancelled and disappears from the schedule.', confirmLabel: 'Cancel show' })
    if (ok) await run('cancel_scheduled_show', { showId: s.id }, { success: 'Show cancelled.', invalidate: INVALIDATE })
  }

  return (
    <div>
      <AdminPageHeader title="Live broadcasts" subtitle="Start, schedule and run platform live shows.">
        <Button variant="ghost" leftIcon={<RefreshCw size={14} />} disabled={isFetching} onClick={() => refetch()}>{isFetching ? 'Refreshing…' : 'Refresh'}</Button>
      </AdminPageHeader>
      <NewShowForm />

      {isLoading && <Loading text="Loading shows…" />}
      {!isLoading && error && (() => { const e = describeQueryError(error); return <ErrorState message={`Shows could not be loaded: ${e.message}`} onRetry={e.retryable ? () => refetch() : undefined} /> })()}
      {!isLoading && !error && (
        <>
          <section aria-labelledby="live-now" style={{ marginBottom: 22 }}>
            <h2 id="live-now" style={{ margin: '0 0 10px', fontSize: 15, fontWeight: 800 }}>Live now ({active.length})</h2>
            {active.length === 0 && <Card><Empty message="No show is live." /></Card>}
            <div style={{ display: 'grid', gap: 10 }}>
              {active.map((s) => (
                <Card key={s.id} style={{ padding: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Pill label="Live" type="red" />
                        {!s.is_platform && <Pill label="Member show" type="gray" />}
                        <strong style={{ fontSize: 14, overflowWrap: 'anywhere' }}>{s.title}</strong>
                      </div>
                      <span style={{ fontSize: 12, color: theme.textLight }}>Started {timeAgo(s.started_at)}</span>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {canDo('get_live_control') && (
                        <Button variant="outline" aria-expanded={openRoom === s.id} onClick={() => setOpenRoom(openRoom === s.id ? null : s.id)}>{openRoom === s.id ? 'Close control room' : 'Open control room'}</Button>
                      )}
                      {canDo('end_live_show') && <Button variant="danger" disabled={Boolean(pending)} onClick={() => endShow(s)}>End show</Button>}
                    </div>
                  </div>
                  {openRoom === s.id && <ControlRoom show={s} />}
                </Card>
              ))}
            </div>
          </section>

          <section aria-labelledby="scheduled">
            <h2 id="scheduled" style={{ margin: '0 0 10px', fontSize: 15, fontWeight: 800 }}>Scheduled ({scheduled.length})</h2>
            {scheduled.length === 0 && <Card><Empty message="No shows are scheduled." /></Card>}
            <div style={{ display: 'grid', gap: 10 }}>
              {scheduled.map((s) => (
                <Card key={s.id} style={{ padding: 16, display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: 14, overflowWrap: 'anywhere' }}>{s.title}</strong>
                    <span style={{ display: 'block', fontSize: 12, color: theme.textLight }}>
                      {s.scheduled_at ? new Date(s.scheduled_at).toLocaleString() : 'No time set'}
                      {s.trailer_url ? ' · has a trailer' : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {canDo('start_scheduled_show') && <Button variant="primary" disabled={Boolean(pending)} onClick={() => startScheduled(s)}>Start now</Button>}
                    {canDo('cancel_scheduled_show') && <Button variant="danger" disabled={Boolean(pending)} onClick={() => cancel(s)}>Cancel</Button>}
                  </div>
                </Card>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
