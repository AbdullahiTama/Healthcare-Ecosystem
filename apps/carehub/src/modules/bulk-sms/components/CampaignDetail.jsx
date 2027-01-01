import { useEffect, useState } from 'react'
import { CheckCircle2, Clock, Layers, Send, Wallet, AlertTriangle } from 'lucide-react'
import { ConfirmDialog, DataTable, DetailHeader, Empty, GhostBtn, MetricGrid, Select, StatCard, TealBtn } from '../../../components/ui'
import ExportFormatModal from '../../../components/ExportFormatModal'
import { Details, Section, StatusPill, useResource } from '../../hr/components/common'
import { hrErrorMessage } from '../../hr/services/hrService'
import { exportRows } from '../../business-directory/services/exportService'
import { PURPOSES, RECIPIENT_STATUS, SEGMENTS, formatKobo, formatWhen, canEditCampaign, reasonText } from '../services/labels'
import { CampaignStatus, MessageText, Notice, Pages, Row, View } from './shared'

const LIMIT = 50
const n = (v) => Number(v || 0).toLocaleString()
const CONFIRM = {
  cancel: ['Cancel this message?', 'Anything not yet handed to the SMS provider is stopped and its cost returns to your balance. What was already handed over cannot be recalled.', 'Cancel sending'],
  edit: ['Return to draft?', 'It will not be sent until you confirm it again. The held amount returns to your balance.', 'Return to draft'],
  delete: ['Delete this draft?', 'It is removed for good.', 'Delete draft'],
}
export const EXPORT_COLUMNS = [
  { key: 'name', header: 'Name', width: 26 }, { key: 'phone', header: 'Phone', width: 18 }, { key: 'status', header: 'Status', width: 26 }, { key: 'reason', header: 'Reason', width: 40 }, { key: 'segments', header: 'SMS parts' },
  { key: 'charged', header: 'Charged (NGN)', numFmt: '#,##0.00' }, { key: 'refunded', header: 'Refunded (NGN)', numFmt: '#,##0.00' }, { key: 'accepted', header: 'Accepted at', width: 22 }, { key: 'delivered', header: 'Delivered at', width: 22 },
]
export const toExport = (rows, tz) => rows.map((r) => ({ name: r.name || '', phone: r.phone, status: RECIPIENT_STATUS[r.status]?.[0] || r.status, reason: reasonText(r.reason), segments: r.segments, charged: r.charged_kobo / 100, refunded: r.refunded_kobo / 100, accepted: formatWhen(r.accepted_at, tz), delivered: formatWhen(r.delivered_at, tz) }))

export default function CampaignDetail({ id, businessId, repo, caps, tz, showToast, onBack, onEdit, onCopy }) {
  const [status, setStatus] = useState('')
  const [offset, setOffset] = useState(0)
  const [ask, setAsk] = useState('')
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const res = useResource(() => repo.campaign(businessId, id, status || null, LIMIT, offset), [businessId, id, repo, status, offset])
  const { reload } = res
  const active = ['queued', 'sending'].includes(res.data?.campaign.status)
  useEffect(() => { if (!active) return undefined; const t = setInterval(reload, 10_000); return () => clearInterval(t) }, [active, reload])

  async function act(action) {
    setBusy(true)
    try {
      if (action === 'delete') { await repo.deleteDraft(businessId, id); onBack('Draft deleted'); return }
      const r = await repo.campaignAction(businessId, id, action)
      if (!r.ok) { showToast(reasonText(r.reason), { type: 'error' }); return }
      if (action === 'edit') { onEdit(); return }
      showToast({ pause: 'Sending paused', resume: 'Sending resumed', cancel: 'Sending cancelled' }[action]); reload()
    } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }) } finally { setBusy(false); setAsk('') }
  }
  async function download(format) {
    try { const d = await repo.exportCampaign(businessId, id); await exportRows(format, toExport(d.rows, tz), { baseName: 'sms-campaign', columns: EXPORT_COLUMNS }); return true } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }); return false }
  }
  return (
    <View resource={res} loadingText='Loading message…'>
      {({ campaign: c, recipients, found }) => {
        const canEdit = canEditCampaign(c, caps)
        return (
          <>
            <DetailHeader onBack={() => onBack()} title={c.title} sub={c.sender ? `Sent as ${c.sender}` : PURPOSES[c.purpose]?.label} />
            {c.status_reason && !['completed', 'draft'].includes(c.status) && <Notice tone='warning'>{reasonText(c.status_reason)}</Notice>}
            {c.status === 'needs_reconciliation' && <Notice tone='warning'>The provider did not answer for {n(c.unknown)} messages. They are not sent again, so nobody receives them twice. CareHub checks with the provider, then charges or returns the held {formatKobo(c.reserved_kobo)}.</Notice>}
            <Section title='Summary' actions={(
              <>
                {canEdit && c.status === 'draft' && <TealBtn onClick={onEdit}>Continue editing</TealBtn>}
                {canEdit && c.status === 'draft' && <GhostBtn onClick={() => setAsk('delete')}>Delete draft</GhostBtn>}
                {canEdit && ['scheduled', 'paused'].includes(c.status) && !c.started_at && <GhostBtn disabled={busy} onClick={() => setAsk('edit')}>Edit</GhostBtn>}
                {canEdit && ['scheduled', 'queued', 'sending'].includes(c.status) && <GhostBtn disabled={busy} onClick={() => act('pause')}>Pause</GhostBtn>}
                {canEdit && c.status === 'paused' && c.status_reason !== 'under_review' && <TealBtn disabled={busy} onClick={() => act('resume')}>Resume</TealBtn>}
                {canEdit && ['scheduled', 'queued', 'sending', 'paused'].includes(c.status) && <GhostBtn disabled={busy} onClick={() => setAsk('cancel')}>Cancel sending</GhostBtn>}
                {canEdit && c.status !== 'draft' && <GhostBtn onClick={() => onCopy(c)}>Use again</GhostBtn>}
                {caps.export && c.status !== 'draft' && (c.purpose !== 'health' || caps.health) && <GhostBtn onClick={() => setExporting(true)}>Export</GhostBtn>}
              </>
            )}>
              <Details items={[
                ['Status', <CampaignStatus key='s' c={c} />], ['Sent to', SEGMENTS[c.segment_type]?.label || 'Not set'], ['Created by', c.created_by || 'Not set'],
                c.confirmed_at && ['Confirmed', `${formatWhen(c.confirmed_at, tz)}${c.confirmed_by ? ` by ${c.confirmed_by}` : ''}`], c.scheduled_at && ['Scheduled for', formatWhen(c.scheduled_at, tz)], c.started_at && ['Started', formatWhen(c.started_at, tz)], c.finished_at && ['Finished', formatWhen(c.finished_at, tz)],
              ]} />
              {c.body ? <div style={{ marginTop: 14 }}><MessageText>{c.body}</MessageText></div> : c.content_hidden && <p style={{ fontSize: 12.5 }}>Your role does not include reading message text.</p>}
            </Section>
            {c.status !== 'draft' && (
              <>
                <Section title='Results' description='Sent means the SMS provider took the message. Delivered means the network confirmed it reached the phone.'>
                  <MetricGrid label='Results'>
                    <StatCard icon={<Send />} label='Sent' value={`${n(c.accepted)} of ${n(c.recipients)}`} />
                    <StatCard icon={<CheckCircle2 />} label='Delivered' value={n(c.delivered)} />
                    <StatCard icon={<Clock />} label='No report yet' value={n(c.awaiting_report)} />
                    <StatCard icon={<Clock />} label='Waiting to send' value={n(c.waiting)} />
                    <StatCard icon={<AlertTriangle />} label='Failed' value={n(c.failed)} tone={c.failed ? 'danger' : undefined} />
                    <StatCard icon={<AlertTriangle />} label='Skipped or cancelled' value={n(c.skipped + c.cancelled)} />
                    <StatCard icon={<Layers />} label='SMS parts' value={n(c.billed_segments)} sub={`${n(c.estimated_segments)} expected`} />
                    <StatCard icon={<Wallet />} label='Cost' value={formatKobo(c.charged_kobo - c.refunded_kobo)} sub={`${formatKobo(c.estimated_kobo)} expected, ${formatKobo(c.reserved_kobo)} still held`} />
                  </MetricGrid>
                </Section>
                <Section title='People'>
                  <Row><Select label='Status' value={status} onChange={(v) => { setStatus(v); setOffset(0) }} placeholder='Everyone' options={[...('review_reason' in c ? [{ value: 'undelivered', label: 'Everyone it did not reach' }] : []), ...Object.entries(RECIPIENT_STATUS).map(([value, [label]]) => ({ value, label }))]} style={{ minWidth: 200, marginBottom: 12 }} />
                    {c.failed > 0 && 'review_reason' in c && status !== 'undelivered' && <GhostBtn style={{ marginBottom: 12 }} onClick={() => { setStatus('undelivered'); setOffset(0) }}>Show who it did not reach</GhostBtn>}</Row>
                  <DataTable rows={recipients} empty={<Empty cause={status ? 'filter' : 'none'} title={status ? 'Nobody has this status' : 'No recipients'} />} columns={[
                    { key: 'name', label: 'Name', render: (r) => r.name || (c.content_hidden ? 'Hidden' : 'No name') }, { key: 'phone', label: 'Phone' }, { key: 'status', label: 'Status', render: (r) => <span><StatusPill map={RECIPIENT_STATUS} value={r.status} />{r.reason && <><br /><small>{reasonText(r.reason)}</small></>}</span> },
                    { key: 'segments', label: 'Parts' }, { key: 'charged_kobo', label: 'Charged', render: (r) => formatKobo(r.charged_kobo - r.refunded_kobo) }, { key: 'delivered_at', label: 'Delivered', render: (r) => formatWhen(r.delivered_at, tz) || 'Not confirmed' },
                  ]} />
                  <Pages label='Recipients' offset={offset} limit={LIMIT} total={found} onChange={setOffset} />
                </Section>
              </>
            )}
            <ConfirmDialog show={!!ask} title={CONFIRM[ask]?.[0]} consequence={CONFIRM[ask]?.[1]} confirmLabel={CONFIRM[ask]?.[2]} danger={ask !== 'edit'} busy={busy} onClose={() => setAsk('')} onConfirm={() => act(ask)} />
            <ExportFormatModal show={exporting} onClose={() => setExporting(false)} title='Export recipients' name='sms-export' description='Names, phone numbers, status and cost for this message. The message text is not included. The export is recorded.' onExport={download} />
          </>
        )
      }}
    </View>
  )
}
