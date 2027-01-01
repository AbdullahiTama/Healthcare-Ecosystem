import { useState } from 'react'
import { DetailHeader, GhostBtn, Input, Empty } from '../../../components/ui'
import ExportFormatModal from '../../../components/ExportFormatModal'
import { Section, useResource } from '../../hr/components/common'
import { addDays, hrErrorMessage, todayIn } from '../../hr/services/hrService'
import { exportRows } from '../../business-directory/services/exportService'
import { PURPOSES, campaignStatus, ROUTES, formatWhen } from '../services/labels'
import CampaignTable from './CampaignTable'
import { CampaignMetrics, MessageMetrics } from './Metrics'
import { toFilters } from './HistoryPanel'
import { Row, View } from './shared'

const COLUMNS = [
  { key: 'title', header: 'Campaign', width: 30 }, { key: 'type', header: 'Type' }, { key: 'route', header: 'Route', width: 18 }, { key: 'sender', header: 'Sender ID' }, { key: 'status', header: 'Status', width: 18 }, { key: 'created', header: 'Created', width: 22 },
  { key: 'recipients', header: 'Recipients' }, { key: 'accepted', header: 'Accepted' }, { key: 'delivered', header: 'Delivered' }, { key: 'awaiting', header: 'No report yet' }, { key: 'failed', header: 'Failed' }, { key: 'segments', header: 'SMS parts charged' }, { key: 'cost', header: 'Cost (NGN)', numFmt: '#,##0.00' },
]

export default function ReportsPanel({ businessId, repo, tz, caps, showToast, onOpen, onTab }) {
  const today = todayIn(tz)
  const [range, setRange] = useState({ from: addDays(today, -29), to: today })
  const [exporting, setExporting] = useState(false)
  const f = toFilters(range, tz)
  const res = useResource(() => Promise.all([repo.dashboard(businessId, f.from || null, f.to || null), repo.campaigns(businessId, f, 50, 0)]), [businessId, repo, f.from, f.to])
  async function download(format) {
    try {
      const rows = []
      for (let offset = 0, total = 1; offset < total; offset += 100) { const d = await repo.campaigns(businessId, f, 100, offset); total = d.total; rows.push(...d.rows) }
      await exportRows(format, rows.map((c) => ({ title: c.title, type: PURPOSES[c.purpose]?.label, route: ROUTES[c.route], sender: c.sender || '', status: campaignStatus(c)[0], created: formatWhen(c.created_at, tz), recipients: c.recipients, accepted: c.accepted, delivered: c.delivered, awaiting: c.awaiting_report, failed: c.failed, segments: c.billed_segments, cost: (c.charged_kobo - c.refunded_kobo) / 100 })), { baseName: 'sms-report', columns: COLUMNS })
      return true
    } catch (e) { showToast(hrErrorMessage(e), { type: 'error' }); return false }
  }
  return (
    <>
      <DetailHeader onBack={() => onTab('history')} title='Reports' sub='Totals for any period' />
      <Section title='Period' actions={caps.export && <GhostBtn onClick={() => setExporting(true)}>Export campaigns</GhostBtn>}>
        <Row>
          <Input label='From' type='date' value={range.from} onChange={(from) => setRange((r) => ({ ...r, from }))} />
          <Input label='To' type='date' value={range.to} onChange={(to) => setRange((r) => ({ ...r, to }))} />
        </Row>
      </Section>
      <View resource={res} loadingText='Loading the report…'>
        {([d, list]) => (
          <>
            <Section title='Messages' description='Campaigns confirmed in this period'><MessageMetrics d={d} /></Section>
            <Section title='Campaigns' description='Scheduled counts every campaign still to come'><CampaignMetrics d={d} /></Section>
            <Section title='Campaigns created in this period' description={list.total > 50 ? `The latest 50 of ${list.total}. Export to see them all.` : undefined}><CampaignTable rows={list.rows} tz={tz} onOpen={onOpen} empty={<Empty title='No campaigns in this period' description='Choose other dates.' />} /></Section>
          </>
        )}
      </View>
      <ExportFormatModal show={exporting} onClose={() => setExporting(false)} title='Export campaigns' name='sms-report-export' description='One row for each campaign in this period.' onExport={download} />
    </>
  )
}
