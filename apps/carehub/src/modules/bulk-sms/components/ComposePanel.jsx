// A new SMS: who, what, and what it costs, on one page. The cost shown while writing is an estimate; Send Now and Schedule Message ask the
// server for the exact messages and cost and show them for a last look.
import { useMemo, useRef, useState } from 'react'
import { Card, Empty, GhostBtn, Input, Select, TealBtn, Textarea } from '../../../components/ui'
import { Details, FormError, Section, useResource } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { newUuid } from '../../../lib/uuid'
import { SEGMENTS, audiencePurpose, canSendNow, formatKobo } from '../services/labels'
import { MAX_CHARACTERS, MAX_SEGMENTS, PLACEHOLDERS, isTooLong, optOutFooter, placeholdersFor, render, templateProblems } from '../services/compose'
import { measure } from '../services/segments'
import Audience, { Counts, personId } from './Audience'
import AudiencePicker from './AudiencePicker'
import ImportDialog from './ImportDialog'
import PermissionDialog from './PermissionDialog'
import ReviewDialog from './ReviewDialog'
import SavedMessages from './SavedMessages'
import { newSegment, segmentReady } from './SegmentFields'
import { MessageText, Notice, Row, SendingNotice, View } from './shared'

const start = (initial) => ({ title: '', purpose: 'marketing', body: '', sender_id: '', segment: newSegment('all'), ...initial, fallback_name: initial?.fallback_name || 'Customer' })
const LISTS = ['client_ids', 'contact_ids']
const n = (v) => Number(v || 0).toLocaleString()

export default function ComposePanel({ options, ...rest }) {
  return (
    <View resource={options} loadingText='Loading…'>
      {(o) => (canSendNow(o) ? <Composer options={o} reloadOptions={options.reload} {...rest} /> : <Card><Empty title='You cannot send SMS right now' description='Your earlier messages, contacts and credit are still here.' action='See history' onAction={() => rest.onTab('history')} /></Card>)}
    </View>
  )
}

function Composer({ options, reloadOptions, businessId, repo, caps, initial, tz, showToast, onTab, onDone, onBuy, unified, canFund }) {
  const [form, setForm] = useState(() => start(initial))
  const id = useRef(initial?.id || newUuid())
  const [people, setPeople] = useState(null)
  const [quote, setQuote] = useState(null) // { later, ...the server's answer }
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [shown, setShown] = useState(false)
  const [dialog, setDialog] = useState('') // upload | permission
  const [version, setVersion] = useState(0) // the audience is read again after permission or an upload
  const [onlyChosen, setOnlyChosen] = useState(() => LISTS.some((k) => initial?.segment?.[k]?.length)) // the people picker lists those chosen
  const box = useRef(null)
  const overview = useResource(() => repo.contacts(businessId), [businessId, repo, version])

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError('') }
  const setSegment = (segment) => { const purpose = audiencePurpose(segment.type); set({ segment, ...(purpose === form.purpose ? {} : { purpose, sender_id: '' }) }); setPeople(null) }
  const { purpose, segment } = form
  const route = purpose === 'marketing' ? 'promotional' : 'transactional'
  const senders = options.senders.filter((s) => s.route === route && s.usable)
  const sender = senders.find((s) => s.id === form.sender_id) || senders.find((s) => !s.shared) || senders[0] // their own name before the one CareHub shares
  const body = purpose === 'health' ? options.health_body : form.body
  const picking = segment.type === 'selected'
  const picked = useMemo(() => new Set(LISTS.flatMap((k) => segment[k] || [])), [segment])
  const ready = segmentReady(segment)
  const chosen = useResource(() => (picking && picked.size ? repo.audience(businessId, segment, purpose, null, 50, 0) : Promise.resolve(null)), [businessId, repo, picking && JSON.stringify(segment), purpose, version])

  const found = picking ? chosen.data : people
  const eligible = picking && !picked.size ? 0 : found?.counts.eligible
  const sample = found?.rows.find((r) => r.status === 'eligible')
  const preview = useMemo(() => {
    const { text, missing } = render(body, sample || { full_name: 'Customer', appointment_date: '2027-01-15', appointment_time: '10:00' }, { businessName: options.business_name, fallbackName: form.fallback_name })
    const full = text ? text + optOutFooter({ purpose, settings: options.settings, token: 'abcdefghijkm', origin: window.location.origin }) : ''
    return { full, missing, ...measure(full) }
  }, [body, sample, options, form.fallback_name, purpose])
  const price = options.prices[route]
  const cost = price && eligible > 0 && preview.segments > 0 ? price * eligible * preview.segments : null
  const after = cost == null ? null : options.available_kobo - cost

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
  // Everyone in the file, including people who were already customers.
  async function uploaded({ id: importId, phones }) {
    setVersion((v) => v + 1)
    if (!options.access) { setSegment({ type: 'imported', import_id: importId }); return } // before carehub_20270463: only the people who are new
    try { setSegment({ type: 'selected', ...(await repo.peopleByPhone(businessId, phones)) }); setOnlyChosen(true) } catch (e) { console.error('[sms] uploaded list not found', e); setSegment({ type: 'imported', import_id: importId }) }
  }

  const problems = [!ready && 'Choose who should get it.', picking && !picked.size && 'Choose at least one person.', ...templateProblems(body, { purpose, segmentType: segment.type })].filter(Boolean)
  // Anyone who may see Bulk SMS sees this name, so it is made from the audience and never from the message.
  const audienceName = (segment.type === 'group' && overview.data?.groups.find((g) => g.id === segment.group_id)?.name) || (picking ? `${n(picked.size)} chosen` : SEGMENTS[segment.type].label)
  const title = form.title.trim().length >= 2 ? form.title.trim() : `${audienceName}, ${new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: tz }).format(new Date())}`.slice(0, 100)
  const save = () => repo.saveDraft(businessId, id.current, { title, purpose, body, fallback_name: form.fallback_name, sender_id: sender?.id || null, segment })
  async function run(kind) {
    if (busy) return
    if (['now', 'later'].includes(kind)) { setShown(true); if (problems.length) return }
    setBusy(kind); setError('')
    try {
      await save()
      if (kind === 'save') showToast('Draft saved')
      else if (kind === 'buy') onBuy(id.current, after < 0 ? -after : 0)
      else setQuote({ ...(await repo.quote(id.current)), later: kind === 'later' })
    } catch (e) {
      console.error('[sms] compose failed', e)
      setError(hrErrorMessage(e))
    } finally { setBusy('') }
  }

  return (
    <>
      <SendingNotice options={options} />
      <Section title='1. Who should get it?'>
        <AudiencePicker segment={segment} onChange={setSegment} overview={overview.data} caps={caps} onUpload={() => setDialog('upload')} />
        {picking && <label style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: 1.5, marginTop: 12 }}><input type='checkbox' checked={purpose === 'service'} onChange={(e) => { set({ purpose: e.target.checked ? 'service' : 'marketing', sender_id: '' }) }} style={{ marginTop: 3 }} /> <span>This is about something they asked for, such as an order that is ready. It is not an offer.</span></label>}
        {picking && picked.size > 0 && <p role='status' style={{ fontSize: 13, fontWeight: 700 }}>{n(picked.size)} chosen <GhostBtn onClick={() => setOnlyChosen((v) => !v)}>{onlyChosen ? 'Show all customers' : 'Show only those chosen'}</GhostBtn> <GhostBtn onClick={() => { set({ segment: newSegment('selected') }); setOnlyChosen(false) }}>Clear</GhostBtn></p>}
        {picking && picked.size > 0 && chosen.data && <Counts counts={chosen.data.counts} />}
        {picking && chosen.status === 'error' && <FormError message={chosen.error} />}
        {segment.exclude_ids?.length > 0 && <p style={{ fontSize: 13 }}>{n(segment.exclude_ids.length)} left out by you <GhostBtn onClick={() => set({ segment: { ...segment, exclude_ids: [] } })}>Put back</GhostBtn></p>}
        {ready && <div style={{ marginTop: 12 }}>
          <Audience key={picking ? 'pick' : 'list'} folded={!picking} hideCounts businessId={businessId} repo={repo} purpose={purpose} segment={picking && !(onlyChosen && picked.size) ? { type: 'all', browse: true } : segment} onLoaded={setPeople} picked={picked} version={version}
            onPick={picking ? pick : undefined} onRemove={picking ? undefined : (r) => set({ segment: { ...segment, exclude_ids: [...(segment.exclude_ids || []), personId(r)] } })} />
        </div>}
        {found?.counts.no_consent > 0 && <div style={{ marginTop: 12 }}><Notice action={options.access && caps.contacts ? 'Record permission' : undefined} onAction={() => setDialog('permission')}>{n(found.counts.no_consent)} {found.counts.no_consent === 1 ? 'person is' : 'people are'} left out because no permission is on record. If they already agreed, you can record it.</Notice></div>}
      </Section>

      <Section title='2. Your message' description={sender ? `Customers will see it from ${sender.sender}.` : undefined}>
        {!sender && <Notice action='Sender name' onAction={() => onTab('settings')}>No approved sender name is ready for this type of message yet. You can save the message now and send it when one is.</Notice>}
        {senders.length > 1 && <Select label='Send as' value={sender.id} onChange={(sender_id) => set({ sender_id })} options={senders.map((s) => ({ value: s.id, label: s.shared ? `${s.sender} (CareHub)` : s.sender }))} style={{ maxWidth: 360, marginBottom: 12 }} />}
        {purpose === 'health'
          ? <Notice>The wording of refill reminders is fixed. A phone can be seen by other people, so the message never names a medicine or a condition.</Notice>
          : (
            <>
              {options.templates && <SavedMessages businessId={businessId} repo={repo} initial={options.templates} body={form.body} onUse={(b) => set({ body: b })} showToast={showToast} />}
              <div ref={box}>
                <Textarea label='Message' required rows={8} value={form.body} maxLength={MAX_CHARACTERS} onChange={(b) => set({ body: b })} helperText='Do not include medicines, conditions or test results.' error={shown ? templateProblems(body, { purpose, segmentType: segment.type })[0] : undefined} />
                <div role='group' aria-label='Insert a field' style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0 14px' }}>
                  {placeholdersFor(segment.type).map((k) => <GhostBtn key={k} onClick={() => insert(k)}>Add {PLACEHOLDERS[k].label.toLowerCase()}</GhostBtn>)}
                </div>
              </div>
            </>
          )}
        {/\{\{\s*customer_name/.test(body) && <Input label='Say this when a name is missing' value={form.fallback_name} onChange={(fallback_name) => set({ fallback_name })} maxLength={40} style={{ maxWidth: 360, marginBottom: 14 }} />}
        <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Preview{sample?.full_name ? ` for ${sample.full_name}` : ''}</h3>
        <MessageText>{preview.full || 'Your message appears here.'}</MessageText>
        <p role='status' style={{ fontSize: 12.5, lineHeight: 1.6 }}>
          {n(preview.characters)} characters, {preview.segments} SMS part{preview.segments === 1 ? '' : 's'}.{isTooLong(preview) ? ` That is too long to send. The most is ${MAX_SEGMENTS} parts or ${MAX_CHARACTERS.toLocaleString()} characters.` : ''}
          {preview.encoding === 'ucs2' && ` ${preview.unicodeCharacters.slice(0, 5).join(' ')} make${preview.unicodeCharacters.length === 1 ? 's' : ''} each part hold fewer characters, so it may cost more.`}
          {purpose === 'marketing' && preview.full ? ' The last line lets people stop these messages.' : ''}
        </p>
      </Section>

      <Section title='3. What it costs' description='An estimate. The exact cost is shown before anything is sent, because names change the length.'>
        <Details items={[
          ['Recipients', eligible == null ? 'Counting' : n(eligible)], ['SMS parts each', n(preview.segments)], ['Price of one part', price ? formatKobo(price) : 'Not set yet'], ['Estimated cost', cost == null ? 'Nothing yet' : formatKobo(cost)],
          [unified ? 'Business Wallet balance' : 'Your SMS balance', formatKobo(options.available_kobo)], after != null && ['Balance after', after < 0 ? `Short by ${formatKobo(-after)}` : formatKobo(after)],
        ]} />
        {after < 0 && <div style={{ marginTop: 12 }}><Notice tone='warning' action={canFund ? (unified ? 'Add Money' : 'Buy credit') : undefined} onAction={() => run('buy')}>Your balance is {formatKobo(-after)} short of this message. {canFund ? `Your message is saved while you ${unified ? 'add money' : 'buy credit'}.` : unified ? 'Ask the business owner to add money, or choose fewer people.' : 'Ask someone who can buy SMS credit, or choose fewer people.'}</Notice></div>}
        <details style={{ marginTop: 12 }}>
          <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>Name this message (optional)</summary>
          <Input label='Name' value={form.title} onChange={(t) => set({ title: t })} maxLength={100} placeholder={title} helperText='Only your team sees it, in History.' style={{ maxWidth: 360, marginTop: 10 }} />
        </details>
        {shown && problems.length > 0 && <FormError message={problems.join(' ')} />}
        <FormError message={error} />
        <Row style={{ marginTop: 14 }}>
          <TealBtn onClick={() => run('now')} disabled={!!busy}>{busy === 'now' ? 'Checking…' : 'Send Now'}</TealBtn>
          <GhostBtn size='md' onClick={() => run('later')} disabled={!!busy}>{busy === 'later' ? 'Checking…' : 'Schedule Message'}</GhostBtn>
          <GhostBtn size='md' onClick={() => run('save')} disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save draft'}</GhostBtn>
        </Row>
      </Section>
      {dialog === 'upload' && <ImportDialog businessId={businessId} repo={repo} settings={options.settings} onClose={() => setDialog('')} onDone={uploaded} />}
      {dialog === 'permission' && <PermissionDialog businessId={businessId} repo={repo} segment={segment} purpose={purpose} count={found?.counts.no_consent || 0} settings={options.settings} tz={tz} onClose={() => setDialog('')}
        onDone={(r) => { showToast(r.skipped ? `Recorded for ${r.recorded}. ${r.skipped} withdrew before and were left out.` : `Recorded for ${r.recorded}`); setVersion((v) => v + 1) }} />}
      {quote && <ReviewDialog quote={quote} later={quote.later} sender={sender?.sender} campaignId={id.current} repo={repo} tz={tz} promo={purpose === 'marketing' ? options : null} onClose={() => setQuote(null)} onRequote={async () => { const q = await repo.quote(id.current); setQuote((old) => ({ ...q, later: old.later })) }}
        unified={unified} onRecharge={canFund ? () => onBuy(id.current, Math.max(0, (quote.cost_kobo || 0) - quote.available_kobo)) : undefined} onPermission={options.access && caps.contacts ? () => { setQuote(null); setDialog('permission') } : undefined} onSent={(r) => { reloadOptions(); onDone(id.current, r) }} />}
    </>
  )
}
