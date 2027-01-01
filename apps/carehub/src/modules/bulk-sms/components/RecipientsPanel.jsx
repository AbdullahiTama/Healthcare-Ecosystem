import { useMemo, useState } from 'react'
import { ConfirmDialog, DataTable, Empty, GhostBtn, Input, Select, TealBtn } from '../../../components/ui'
import { FormDialog, Section, useResource } from '../../hr/components/common'
import { hrErrorMessage, todayIn } from '../../hr/services/hrService'
import { CONSENT_METHODS, CONSENT_PURPOSES, PURPOSES, SEGMENTS, audiencePurpose, canSendNow, formatWhen } from '../services/labels'
import Audience, { personId } from './Audience'
import SegmentFields, { newSegment, segmentReady } from './SegmentFields'
import ImportDialog from './ImportDialog'
import ConsentRecords from './ConsentRecords'
import PermissionDialog from './PermissionDialog'
import { Notice, Row, View, WordingNotice } from './shared'

const options = (o) => Object.entries(o).map(([value, label]) => ({ value, label }))

export default function RecipientsPanel({ businessId, repo, caps, showToast, onCompose, tz, options: setup }) {
  const [segment, setSegment] = useState(newSegment('all'))
  const [picked, setPicked] = useState(new Map())
  const [version, setVersion] = useState(0)
  const [dialog, setDialog] = useState(null)
  const [f, setF] = useState({})
  const [waiting, setWaiting] = useState(0) // people shown with no answer on record
  const overview = useResource(() => repo.contacts(businessId), [businessId, repo])
  const types = Object.keys(SEGMENTS).filter((t) => t !== 'selected' && (t !== 'refill_due' || caps.health) && (t !== 'outstanding_balance' || caps.balances))
  const clientIds = useMemo(() => [...picked.values()].filter((r) => r.client_id).map((r) => r.client_id), [picked])
  const contactIds = useMemo(() => [...picked.values()].filter((r) => !r.client_id && r.contact_id).map((r) => r.contact_id), [picked])

  const pick = (rows, on) => setPicked((m) => { const n = new Map(m); rows.forEach((r) => (on ? n.set(personId(r), r) : n.delete(personId(r)))); return n })
  const open = (name, values = {}) => { setF(values); setDialog(name) }
  const close = () => setDialog(null)
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }))
  const changed = (message, clear = true) => { showToast(message); if (clear) setPicked(new Map()); setVersion((v) => v + 1); overview.reload() }
  const need = (value, message) => { if (!value) throw new Error(message) }

  return (
    <>
      <Section title='People' description='Choose people to record their permission, put them in a group or message them.'
        actions={caps.contacts && <TealBtn onClick={() => setDialog('import')}>Upload contacts</TealBtn>}>
        <SegmentFields types={types} value={segment} onChange={(s) => { setSegment(s); setPicked(new Map()) }} overview={overview.data} label='Show' />
        <p style={{ fontSize: 12.5 }}>Can receive is shown for: {PURPOSES[audiencePurpose(segment.type)].label.toLowerCase()}.</p>
        {caps.contacts && setup?.data?.access && waiting > 0 && !picked.size && <p><GhostBtn onClick={() => setDialog('permission')}>Record permission for all {waiting.toLocaleString()} without it</GhostBtn></p>}
        {picked.size > 0 && (
          <Row style={{ margin: '12px 0', alignItems: 'center' }}>
            <strong role='status'>{picked.size} chosen</strong>
            {caps.send && canSendNow(setup?.data) && <TealBtn onClick={() => onCompose({ client_ids: clientIds, contact_ids: contactIds })}>Message them</TealBtn>}
            {caps.contacts && <GhostBtn onClick={() => open('consent', { status: 'granted', purpose: 'marketing' })}>Record permission</GhostBtn>}
            {caps.contacts && clientIds.length > 0 && <GhostBtn onClick={() => open('group')}>Add to a group</GhostBtn>}
            {caps.contacts && segment.type === 'group' && <GhostBtn onClick={async () => { try { await repo.setGroupMembers(businessId, segment.group_id, clientIds, false); changed('Removed from the group') } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) } }}>Remove from this group</GhostBtn>}
            {caps.health && clientIds.length > 0 && <GhostBtn onClick={() => open('refill')}>Set refill date</GhostBtn>}
            {caps.contacts && contactIds.length > 0 && <GhostBtn onClick={() => open('remove')}>Remove uploaded contacts</GhostBtn>}
            <GhostBtn onClick={() => setPicked(new Map())}>Clear</GhostBtn>
          </Row>
        )}
        {segmentReady(segment) && <div style={{ marginTop: 12 }}><Audience businessId={businessId} repo={repo} segment={{ ...segment, browse: true }} purpose={audiencePurpose(segment.type)} picked={picked} onPick={pick} onLoaded={(d) => setWaiting(d.counts.no_consent)} version={version} /></div>}
      </Section>

      <View resource={overview}>
        {(o) => (
          <>
            <Section title='Customer groups' actions={caps.contacts && <GhostBtn onClick={() => open('newgroup')}>New group</GhostBtn>}>
              <DataTable rows={o.groups} columns={[{ key: 'name', label: 'Group' }, { key: 'members', label: 'Customers' }]} empty={<Empty title='No groups yet' description='Group customers you often message together.' />}
                actions={caps.contacts ? (g) => <><GhostBtn aria-label={`Rename ${g.name}`} onClick={() => open('newgroup', { id: g.id, name: g.name })}>Rename</GhostBtn> <GhostBtn aria-label={`Delete ${g.name}`} onClick={() => open('delgroup', g)}>Delete</GhostBtn></> : undefined} />
            </Section>
            {caps.contacts && (
              <Section title='Opted out' description='These numbers are left out of every message even if they are uploaded again.' actions={<GhostBtn onClick={() => open('suppress', { scope: 'all' })}>Add a number</GhostBtn>}>
                <DataTable pageSize={25} rows={o.suppressions} empty={<Empty title='Nobody has opted out' />} columns={[
                  { key: 'phone', label: 'Phone' }, { key: 'scope', label: 'Stops', render: (s) => (s.scope === 'all' ? 'All messages' : 'Marketing only') },
                  { key: 'source', label: 'How', render: (s) => (s.source === 'staff' ? `Added by ${s.created_by || 'your team'}` : 'The customer opted out') }, { key: 'created_at', label: 'Since', render: (s) => formatWhen(s.created_at, tz) },
                ]} actions={(s) => <GhostBtn aria-label={`Allow messages to ${s.phone}`} onClick={() => open('lift', s)}>Allow again</GhostBtn>} />
              </Section>
            )}
            <Section title='Uploads'>
              <DataTable pageSize={25} rows={o.imports} empty={<Empty title='No uploads yet' />} columns={[
                { key: 'file_name', label: 'File' }, { key: 'source_declaration', label: 'Source' }, { key: 'rows_added', label: 'Added' }, { key: 'rows_invalid', label: 'Not valid' }, { key: 'consents_recorded', label: 'With permission' }, { key: 'imported_by', label: 'By' }, { key: 'created_at', label: 'When', render: (i) => formatWhen(i.created_at, tz) },
              ]} />
            </Section>
          </>
        )}
      </View>

      {caps.contacts && <ConsentRecords businessId={businessId} repo={repo} tz={tz} version={version} />}

      {dialog === 'import' && <ImportDialog businessId={businessId} repo={repo} settings={setup?.data?.settings} onClose={close} onDone={() => changed('Contacts uploaded', false)} />}
      {dialog === 'permission' && <PermissionDialog businessId={businessId} repo={repo} segment={segment} purpose={audiencePurpose(segment.type)} count={waiting} settings={setup?.data?.settings} tz={tz} onClose={close} onDone={(r) => changed(r.skipped ? `Recorded for ${r.recorded}. ${r.skipped} withdrew before and were left out.` : `Recorded for ${r.recorded}`)} />}
      <FormDialog show={dialog === 'consent'} title={`Record permission for ${picked.size}`} onClose={close} onSubmit={async () => {
        need(f.method, 'Say how the customer told you.'); need((f.source || '').trim().length >= 5, 'Say where the record is kept.')
        const r = await repo.recordConsent(businessId, { clientIds, contactIds, purpose: f.purpose, status: f.status, method: f.method, source: f.source, obtainedOn: f.date || todayIn(tz) }); changed(`Recorded for ${r.recorded}`)
      }}>
        <Notice>Record only what each person really told you. A purchase or a phone number on file is not permission.</Notice>
        {f.status !== 'withdrawn' && <WordingNotice settings={setup?.data?.settings} />}
        <div style={{ display: 'grid', gap: 12 }}>
          <Select label='They' required value={f.status} onChange={set('status')} options={[{ value: 'granted', label: 'Agreed to receive' }, { value: 'withdrawn', label: 'No longer want to receive' }]} />
          <Select label='Type of message' required value={f.purpose} onChange={set('purpose')} options={options(CONSENT_PURPOSES).filter((o) => o.value !== 'health' || caps.health)} />
          <Select label='How they told you' required value={f.method} onChange={set('method')} options={options(CONSENT_METHODS)} />
          <Input label='Where is the record kept?' required value={f.source} onChange={set('source')} placeholder='Registration form, front desk file' maxLength={300} />
          <Input label='When' type='date' value={f.date} onChange={set('date')} helperText='Leave empty for today.' />
        </div>
      </FormDialog>
      <FormDialog show={dialog === 'group'} title='Add to a group' submitLabel='Add' onClose={close} onSubmit={async () => { need(f.group, 'Choose a group.'); await repo.setGroupMembers(businessId, f.group, clientIds, true); changed('Added to the group') }}>
        <Select label='Group' required value={f.group} onChange={set('group')} options={(overview.data?.groups || []).map((g) => ({ value: g.id, label: g.name }))} helperText={contactIds.length ? 'Groups hold customers only. Uploaded contacts are left out.' : undefined} />
      </FormDialog>
      <FormDialog show={dialog === 'newgroup'} title={f.id ? 'Rename group' : 'New group'} onClose={close} onSubmit={async () => { need(f.name?.trim(), 'Enter a name.'); await repo.saveGroup(businessId, f.id || null, f.name); changed('Group saved', false) }}>
        <Input label='Group name' required value={f.name} onChange={set('name')} maxLength={80} helperText='Do not name a group after an illness or a medicine.' />
      </FormDialog>
      <FormDialog show={dialog === 'refill'} title='Set refill date' onClose={close} onSubmit={async () => { await repo.setRefillDate(businessId, clientIds, f.due || null); changed(f.due ? 'Refill date saved' : 'Refill date removed') }}>
        <Input label='Refill due on' type='date' value={f.due} onChange={set('due')} helperText='Only the date is kept, never the medicine. Leave empty to remove it.' />
      </FormDialog>
      <FormDialog show={dialog === 'suppress'} title='Stop messages to a number' onClose={close} onSubmit={async () => { need(f.phone, 'Enter the phone number.'); await repo.suppress(businessId, f.phone, f.scope, f.reason || ''); changed('Number added', false) }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <Input label='Phone number' type='tel' required value={f.phone} onChange={set('phone')} />
          <Select label='Stop' required value={f.scope} onChange={set('scope')} options={[{ value: 'all', label: 'All messages' }, { value: 'marketing', label: 'Marketing only' }]} />
          <Input label='Note' value={f.reason} onChange={set('reason')} maxLength={200} />
        </div>
      </FormDialog>
      <FormDialog show={dialog === 'lift'} title={`Allow messages to ${f.phone}`} submitLabel='Allow again' onClose={close} onSubmit={async () => { await repo.liftSuppression(businessId, f.id, f.why || ''); changed('Number allowed again', false) }}>
        <Input label='How did the customer ask for this?' required value={f.why} onChange={set('why')} maxLength={300} helperText='Their marketing permission must also be recorded again.' />
      </FormDialog>
      <FormDialog show={dialog === 'remove'} danger submitLabel='Remove' title={`Remove ${contactIds.length} uploaded contacts?`} onClose={close} onSubmit={async () => { await repo.removeContacts(businessId, contactIds); changed('Contacts removed') }}>
        <p style={{ fontSize: 13 }}>They no longer appear in Bulk SMS. Their opt outs are kept.</p>
      </FormDialog>
      <ConfirmDialog show={dialog === 'delgroup'} title={`Delete ${f.name}?`} consequence='The group is removed. The customers in it are not changed.' onClose={close}
        onConfirm={async () => { try { await repo.deleteGroup(businessId, f.id); close(); if (segment.group_id === f.id) setSegment(newSegment('all')); changed('Group deleted', false) } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) } }} />
    </>
  )
}
