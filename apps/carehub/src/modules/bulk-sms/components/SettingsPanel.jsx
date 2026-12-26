import { useEffect, useState } from 'react'
import { Input, Select, TealBtn, Textarea } from '../../../components/ui'
import { FormError, Section } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { optOutFooter } from '../services/compose'
import { MessageText, Notice, Row, View } from './shared'

export default function SettingsPanel({ options, repo, businessId, caps, showToast }) {
  return <View resource={options}>{(o) => <Form o={o} {...{ repo, businessId, caps, showToast }} onSaved={options.reload} />}</View>
}

function Form({ o, repo, businessId, caps, showToast, onSaved }) {
  const [f, setF] = useState(o.settings)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setF(o.settings) }, [o.settings])
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }))
  async function save() {
    setBusy(true); setError('')
    try { await repo.saveSettings(businessId, f); showToast('SMS settings saved'); onSaved() } catch (e) { setError(hrErrorMessage(e)) } finally { setBusy(false) }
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
      <Section title='Permission wording' description='The words your business uses when it asks customers to agree. Kept with each permission you record, so you can show what was asked.'>
        <Textarea label='Wording' rows={4} value={f.consent_wording} onChange={set('consent_wording')} maxLength={1000} readOnly={!caps.send} helperText={`Version ${o.settings.consent_version}. Changing the words starts a new version.`} />
        <FormError message={error} />
        {caps.send && <Row style={{ marginTop: 12 }}><TealBtn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</TealBtn></Row>}
      </Section>
      <Section title='Do Not Disturb'>
        <Notice>Customers control Do Not Disturb with their network by texting 2442. CareHub cannot look up a number&apos;s setting in advance. If the network refuses a marketing message for this reason, it is shown as skipped and is not charged.</Notice>
        <p style={{ fontSize: 12.5, margin: 0 }}>Marketing messages go out between {o.promo_start} and {o.promo_end}, for up to {o.max_recipients.toLocaleString()} people in one campaign.</p>
      </Section>
    </>
  )
}
