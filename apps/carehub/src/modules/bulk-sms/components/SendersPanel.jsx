import { useState } from 'react'
import { DataTable, Empty, GhostBtn, Input, Select, Textarea } from '../../../components/ui'
import { FormDialog, Muted, Section, StatusPill, useResource } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { ROUTES, SENDER_STATUS, formatWhen } from '../services/labels'
import { View } from './shared'

export default function SendersPanel({ businessId, repo, caps, tz, showToast, onChanged }) {
  const res = useResource(() => repo.senders(businessId), [businessId, repo])
  const [f, setF] = useState(null)
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }))
  const done = (m) => { showToast(m); res.reload(); onChanged() }
  return (
    <Section title='Sender name' description='The name customers see instead of a number. CareHub chooses it for you when you send. Having your own is optional: you ask once, and the networks decide.'
      actions={caps.send && <GhostBtn onClick={() => setF({ route: 'promotional', submit: 'yes' })}>Request your own name</GhostBtn>}>
      <View resource={res}>
        {(rows) => (
          <DataTable rows={rows} empty={<Empty title='No sender name yet' description='Request one. The networks decide, and it can take days.' />} columns={[
            { key: 'sender', label: 'Sender ID', render: (s) => <span><strong>{s.sender}</strong>{s.shared && <><br /><Muted>Shared by CareHub</Muted></>}</span> }, { key: 'route', label: 'For', render: (s) => ROUTES[s.route] },
            { key: 'status', label: 'Status', render: (s) => <span><StatusPill map={SENDER_STATUS} value={s.status} />{s.admin_note && <><br /><small>{s.admin_note}</small></>}</span> },
            { key: 'networks', label: 'Networks', render: (s) => (s.networks?.length ? s.networks.join(', ') : 'Not confirmed') }, { key: 'expires_at', label: 'Expires', render: (s) => (s.expires_at ? formatWhen(s.expires_at, tz) : 'No date set') },
          ]} actions={caps.send ? (s) => (s.status === 'draft' ? <GhostBtn aria-label={`Submit ${s.sender}`} onClick={async () => { try { await repo.submitSender(businessId, s.id); done('Submitted to CareHub') } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) } }}>Submit</GhostBtn> : null) : undefined} />
        )}
      </View>
      <FormDialog show={!!f} title='Request your own sender name' submitLabel={f?.submit === 'yes' ? 'Submit request' : 'Save draft'} onClose={() => setF(null)} onSubmit={async () => {
        await repo.requestSender(businessId, { sender: f.sender || '', route: f.route, useCase: f.useCase || '', submit: f.submit === 'yes' }); done(f.submit === 'yes' ? 'Submitted to CareHub' : 'Draft saved')
      }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Input label='Sender ID' required value={f?.sender} onChange={set('sender')} maxLength={11} helperText='3 to 11 letters and numbers. Use your own registered business or brand name.' />
          <Select label='For' required value={f?.route} onChange={set('route')} options={Object.entries(ROUTES).map(([value, label]) => ({ value, label }))} />
          <Textarea label='What you will send with it' required value={f?.useCase} onChange={set('useCase')} maxLength={500} helperText='The networks ask for this.' />
          <Select label='Then' required value={f?.submit} onChange={set('submit')} options={[{ value: 'yes', label: 'Submit it to CareHub now' }, { value: 'no', label: 'Keep it as a draft' }]} />
        </div>
      </FormDialog>
    </Section>
  )
}
