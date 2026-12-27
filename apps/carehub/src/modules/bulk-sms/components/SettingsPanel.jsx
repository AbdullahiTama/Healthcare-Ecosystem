import { useEffect, useState } from 'react'
import { DataTable, Empty, Input, Select, TealBtn, Textarea } from '../../../components/ui'
import { FormError, Section, useResource } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { optOutFooter } from '../services/compose'
import { formatWhen } from '../services/labels'
import { MessageText, Notice, Row, View } from './shared'

export default function SettingsPanel({ options, repo, businessId, caps, showToast, tz }) {
  return <View resource={options}>{(o) => <Form o={o} {...{ repo, businessId, caps, showToast, tz }} onSaved={options.reload} />}</View>
}

// What the current words are filed as, in terms that match what is stored.
function wordingHelp(s) {
  if (!s.consent_wording) return 'No wording saved yet. Permission recorded now will say so.'
  if (s.wording_origin === 'captured') return `Version ${s.consent_version}. It was already in use when CareHub began keeping versions, so who wrote it and when is not known.`
  return `Version ${s.consent_version}${s.wording_saved_at ? `, saved ${formatWhen(s.wording_saved_at)}${s.wording_saved_by ? ` by ${s.wording_saved_by}` : ''}` : ''}. Changing the words saves a new version and leaves earlier permissions as they are.`
}

function EarlierWording({ repo, businessId, current, tz }) {
  const res = useResource(() => repo.wordings(businessId), [repo, businessId, current])
  return (
    <Section title='Every version of the wording' description='Kept as it was saved. A version cannot be changed or deleted.'>
      <View resource={res} loadingText='Loading versions…'>
        {(rows) => <DataTable pageSize={25} rows={rows} empty={<Empty title='No wording saved yet' />} columns={[{ key: 'version', label: 'Version', render: (w) => `${w.version}${w.in_use ? ' (in use)' : ''}` }, { key: 'wording', label: 'Words', render: (w) => <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{w.wording}</span> },
          { key: 'created_at', label: 'Saved', render: (w) => (w.origin === 'captured' ? `In use before ${formatWhen(w.created_at, tz)}` : formatWhen(w.created_at, tz)) }, { key: 'created_by', label: 'By', render: (w) => w.created_by || 'Not known' }, { key: 'permissions', label: 'Permissions recorded' }]} />}
      </View>
    </Section>
  )
}

function Form({ o, repo, businessId, caps, showToast, tz, onSaved }) {
  const [f, setF] = useState(o.settings)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setF(o.settings) }, [o.settings])
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }))
  async function save() {
    setBusy(true); setError('')
    try { await repo.saveSettings(businessId, { opt_out_method: f.opt_out_method, opt_out_contact: f.opt_out_contact, consent_wording: f.consent_wording }); showToast('SMS settings saved'); onSaved() } catch (e) { setError(hrErrorMessage(e)) } finally { setBusy(false) }
  }
  return (
    <>
      <Section title='How customers opt out' description='Added to the end of every marketing message. Customers cannot reply to these messages, so do not ask them to reply STOP.'>
        <Row style={{ alignItems: 'flex-start' }}>
          <Select label='Opt out by' required value={f.opt_out_method} onChange={(v) => v && set('opt_out_method')(v)} options={[{ value: 'link', label: 'A link in the message' }, { value: 'contact', label: 'Calling or messaging us' }]} disabled={!caps.send} style={{ flex: '1 1 220px' }} />
          {f.opt_out_method === 'contact' && <Input label='Phone number to contact' type='tel' required value={f.opt_out_contact} onChange={set('opt_out_contact')} readOnly={!caps.send} style={{ flex: '1 1 220px' }} helperText='Record each request in Recipients, under Opted out.' />}
        </Row>
        <h3 style={{ fontSize: 13, margin: '14px 0 6px' }}>What is added</h3>
        <MessageText>{optOutFooter({ purpose: 'marketing', settings: f, token: 'abcdefghijkm', origin: window.location.origin }).trim()}</MessageText>
      </Section>
      <Section title='Permission wording' description={o.settings.wording_history ? 'The words your business uses when it asks customers to agree. Each permission you record keeps the version in use at that moment, so you can show what was asked.' : 'The words your business uses when it asks customers to agree. Only the latest words are kept for now, so save a copy yourself before you change them.'}>
        <Textarea label='Wording' rows={4} value={f.consent_wording} onChange={set('consent_wording')} maxLength={1000} readOnly={!caps.send} helperText={o.settings.wording_history ? wordingHelp(o.settings) : `Version ${o.settings.consent_version}. Changing the words starts a new version number.`} />
        <FormError message={error} />
        {caps.send && <Row style={{ marginTop: 12 }}><TealBtn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</TealBtn></Row>}
      </Section>
      {o.settings.wording_history && <EarlierWording repo={repo} businessId={businessId} current={o.settings.consent_version} tz={tz} />}
      <Section title='Do Not Disturb'>
        <Notice>Customers control Do Not Disturb with their network by texting 2442. CareHub cannot look up a number&apos;s setting in advance. The first marketing message that meets the block is charged, because the provider charges for it. When the provider skips the number, nothing is charged.</Notice>
        <p style={{ fontSize: 12.5, margin: 0 }}>Marketing messages go out between {o.promo_start} and {o.promo_end}, for up to {o.max_recipients.toLocaleString()} people in one campaign.</p>
      </Section>
    </>
  )
}
