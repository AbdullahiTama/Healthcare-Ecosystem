// Writing a campaign. What is shown while writing is an estimate; the review step asks the server for the exact messages and cost.
import { useMemo, useRef, useState } from 'react'
import { GhostBtn, Input, Select, TealBtn, Textarea } from '../../../components/ui'
import { FormError, Section, useResource } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { newUuid } from '../../../lib/uuid'
import { PURPOSES, formatKobo, purposesFor } from '../services/labels'
import { MAX_CHARACTERS, MAX_SEGMENTS, PLACEHOLDERS, isTooLong, optOutFooter, placeholdersFor, render, templateProblems } from '../services/compose'
import { measure } from '../services/segments'
import Audience, { personId } from './Audience'
import SegmentFields, { newSegment, segmentReady } from './SegmentFields'
import ReviewDialog from './ReviewDialog'
import { MessageText, Notice, Row, SendingNotice, View } from './shared'

const start = (initial) => ({ title: '', purpose: 'marketing', body: '', fallback_name: '', sender_id: '', segment: newSegment('all'), ...initial })
const LISTS = ['client_ids', 'contact_ids']

export default function ComposePanel({ options, ...rest }) {
  return <View resource={options} loadingText='Loading…'>{(o) => <Composer options={o} reloadOptions={options.reload} {...rest} />}</View>
}

function Composer({ options, reloadOptions, businessId, repo, caps, initial, tz, showToast, onTab, onDone }) {
  const [form, setForm] = useState(() => start(initial))
  const id = useRef(initial?.id || newUuid())
  const [people, setPeople] = useState(null)
  const [quote, setQuote] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [shown, setShown] = useState(false)
  const [onlyChosen, setOnlyChosen] = useState(() => LISTS.some((k) => initial?.segment?.[k]?.length)) // the people picker lists those chosen
  const box = useRef(null)
  const overview = useResource(() => repo.contacts(businessId), [businessId, repo])

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError('') }
  const setSegment = (segment) => { set({ segment }); setPeople(null) }
  const { purpose, segment } = form
  const route = purpose === 'marketing' ? 'promotional' : 'transactional'
  const senders = options.senders.filter((s) => s.route === route && s.usable)
  const body = purpose === 'health' ? options.health_body : form.body
  const picking = segment.type === 'selected'
  const picked = useMemo(() => new Set(LISTS.flatMap((k) => segment[k] || [])), [segment])
  const ready = segmentReady(segment)

  const sample = people?.rows.find((r) => r.status === 'eligible' && (!picking || picked.has(personId(r))))
  const preview = useMemo(() => {
    const { text, missing } = render(body, sample || { full_name: 'Customer', appointment_date: '2027-01-15', appointment_time: '10:00' }, { businessName: options.business_name, fallbackName: form.fallback_name })
    const full = text ? text + optOutFooter({ purpose, settings: options.settings, token: 'abcdefghijkm', origin: window.location.origin }) : ''
    return { full, missing, ...measure(full) }
  }, [body, sample, options, form.fallback_name, purpose])
  const price = options.prices[route]
  const eligible = picking ? picked.size : people?.counts.eligible

  function insert(key) {
    const el = box.current?.querySelector('textarea'), token = `{{${key}}}`
    const at = el?.selectionStart ?? form.body.length, end = el?.selectionEnd ?? at
    set({ body: form.body.slice(0, at) + token + form.body.slice(end) })
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + token.length, at + token.length) })
  }
  function pick(rows, on) {
    const next = { ...segment }
    for (const k of LISTS) {
      const ids = rows.map((r) => (k === 'client_ids' ? r.client_id : r.client_id ? null : r.contact_id)).filter(Boolean)
      next[k] = on ? [...new Set([...(segment[k] || []), ...ids])] : (segment[k] || []).filter((x) => !ids.includes(x))
    }
    set({ segment: next })
  }

  const problems = [
    form.title.trim().length < 2 && 'Give the campaign a name.', !ready && 'Choose who should receive it.', picking && !picked.size && 'Choose at least one person.',
    ...templateProblems(body, { purpose, segmentType: segment.type }),
  ].filter(Boolean)

  const save = () => repo.saveDraft(businessId, id.current, { title: form.title, purpose, body, fallback_name: form.fallback_name, sender_id: form.sender_id || null, segment })
  async function run(kind) {
    if (busy) return
    if (kind === 'review') { setShown(true); if (problems.length) return }
    if (form.title.trim().length < 2) { setShown(true); return }
    setBusy(kind); setError('')
    try {
      await save()
      if (kind === 'review') setQuote(await repo.quote(id.current))
      else showToast('Draft saved')
    } catch (e) {
      console.error('[sms] compose failed', e)
      setError(hrErrorMessage(e))
    } finally { setBusy('') }
  }

  return (
    <>
      <SendingNotice options={options} />
      <Section title='Message type' description={PURPOSES[purpose].help}>
        <Row style={{ alignItems: 'flex-start' }}>
          <Select label='Type of message' required value={purpose} style={{ flex: '1 1 220px' }} options={purposesFor(caps).map((p) => ({ value: p, label: PURPOSES[p].label }))}
            onChange={(p) => { if (p) { set({ purpose: p, sender_id: '', segment: newSegment(PURPOSES[p].segments[0]) }); setPeople(null) } }} />
          <Input label='Campaign name' required value={form.title} onChange={(title) => set({ title })} maxLength={100} helperText='Only your team sees this.' error={shown && form.title.trim().length < 2 ? 'Give the campaign a name.' : undefined} style={{ flex: '2 1 260px' }} />
        </Row>
      </Section>

      <Section title='Recipients' description='Only people with a valid number and recorded permission for this type of message can receive it.'>
        <SegmentFields types={PURPOSES[purpose].segments} value={segment} onChange={setSegment} overview={overview.data} />
        {picking && <p role='status' style={{ fontSize: 13, fontWeight: 700 }}>{picked.size} chosen {picked.size > 0 && <><GhostBtn onClick={() => setOnlyChosen((v) => !v)}>{onlyChosen ? 'Show all customers' : 'Show only those chosen'}</GhostBtn> <GhostBtn onClick={() => { set({ segment: newSegment('selected') }); setOnlyChosen(false) }}>Clear</GhostBtn></>}</p>}
        {segment.exclude_ids?.length > 0 && <p style={{ fontSize: 13 }}>{segment.exclude_ids.length} removed by you <GhostBtn onClick={() => set({ segment: { ...segment, exclude_ids: [] } })}>Put back</GhostBtn></p>}
        {ready && <div style={{ marginTop: 12 }}>
          <Audience businessId={businessId} repo={repo} purpose={purpose} segment={picking && !(onlyChosen && picked.size) ? { type: 'all', browse: true } : segment} onLoaded={setPeople} picked={picked}
            onPick={picking ? pick : undefined} onRemove={picking ? undefined : (r) => set({ segment: { ...segment, exclude_ids: [...(segment.exclude_ids || []), personId(r)] } })} />
        </div>}
      </Section>

      <Section title='Message'>
        <Row style={{ alignItems: 'flex-start', marginBottom: 12 }}>
          <Select label='Sender ID' value={form.sender_id} onChange={(sender_id) => set({ sender_id })} placeholder='Choose a sender ID' options={senders.map((s) => ({ value: s.id, label: s.shared ? `${s.sender} (CareHub)` : s.sender }))}
            helperText={senders.length ? 'The name customers see.' : 'No approved sender ID for this type of message yet.'} style={{ flex: '1 1 220px' }} />
          <Input label='Name to use when a customer has none' value={form.fallback_name} onChange={(fallback_name) => set({ fallback_name })} maxLength={40} placeholder='Customer' style={{ flex: '1 1 220px' }} />
        </Row>
        {!senders.length && <Notice action='Sender IDs' onAction={() => onTab('senders')}>You can save this campaign now and send it once a sender ID is approved.</Notice>}
        {purpose === 'health'
          ? <Notice>The wording of refill reminders is fixed. A phone can be seen by other people, so the message never names a medicine or a condition.</Notice>
          : (
            <div ref={box}>
              <Textarea label='Message' required rows={5} value={form.body} maxLength={MAX_CHARACTERS} onChange={(b) => set({ body: b })} helperText='Do not include medicines, conditions or test results.' error={shown ? templateProblems(body, { purpose, segmentType: segment.type })[0] : undefined} />
              <div role='group' aria-label='Insert a field' style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0 14px' }}>
                {placeholdersFor(segment.type).map((k) => <GhostBtn key={k} onClick={() => insert(k)}>Add {PLACEHOLDERS[k].label.toLowerCase()}</GhostBtn>)}
              </div>
            </div>
          )}
        <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Preview{sample?.full_name ? ` for ${sample.full_name}` : ''}</h3>
        <MessageText>{preview.full || 'Your message appears here.'}</MessageText>
        <p role='status' style={{ fontSize: 12.5, lineHeight: 1.6 }}>
          {preview.characters} characters, {preview.segments} SMS part{preview.segments === 1 ? '' : 's'} for this person.{isTooLong(preview) ? ` That is too long to send. The most is ${MAX_SEGMENTS} parts or ${MAX_CHARACTERS.toLocaleString()} characters.` : ''}
          {preview.encoding === 'ucs2' && ` ${preview.unicodeCharacters.slice(0, 5).join(' ')} make${preview.unicodeCharacters.length === 1 ? 's' : ''} this a Unicode message, so each part holds fewer characters.`}
          {price && eligible > 0 && preview.segments > 0 ? ` About ${formatKobo(price * eligible * preview.segments)} for ${eligible.toLocaleString()} people. Names change the length, so the exact cost is worked out when you review.` : ''}
          {!price && ' SMS prices have not been set yet.'}
        </p>
        {shown && problems.length > 0 && <FormError message={problems.join(' ')} />}
        <FormError message={error} />
        <Row style={{ marginTop: 14 }}>
          <TealBtn onClick={() => run('review')} disabled={!!busy}>{busy === 'review' ? 'Working out the cost…' : 'Review and send'}</TealBtn>
          <GhostBtn onClick={() => run('save')} disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save draft'}</GhostBtn>
        </Row>
      </Section>
      {quote && <ReviewDialog quote={quote} campaignId={id.current} repo={repo} tz={tz} promo={purpose === 'marketing' ? options : null} onClose={() => setQuote(null)} onRequote={async () => setQuote(await repo.quote(id.current))}
        onRecharge={caps.wallet ? () => onTab('wallet') : undefined} onSent={(r) => { reloadOptions(); onDone(id.current, r) }} />}
    </>
  )
}
