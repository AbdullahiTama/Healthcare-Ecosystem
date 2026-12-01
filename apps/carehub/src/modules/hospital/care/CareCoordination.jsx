import { useState } from 'react'
import { theme } from '../../../styles/theme'
import { Empty, useToast, Toast } from '../../../components/ui'
import { hospitalRepository } from '../repositories'
import { careTabs } from '../services/continuity'
import { Tabs, muted } from '../nursing/shared'
import TodayPanel from './TodayPanel'
import AppointmentsPanel from './AppointmentsPanel'
import TasksPanel from './TasksPanel'
import HandoverPanel from './HandoverPanel'
import MessagesPanel from './MessagesPanel'
import ContactPanel from './ContactPanel'

// Care Coordination (carehub_20270219): the day's work queues, appointments, tasks, structured handover, staff
// messages and patient contact (consent, preferences, the messages sent and the reminders job). Every tab shows only
// what the member's hospital modules allow; the database decides every action again.
// docs/architecture/Hospital-Continuity-and-Communication.md

export default function CareCoordination({ businessId, modules = [], canConfigure = false, repository = hospitalRepository }) {
  const tabs = careTabs(modules, canConfigure)
  const [tab, setTab] = useState(tabs[0]?.key || 'today')
  const toast = useToast()
  const notify = (m, o) => toast.show(m, o)
  if (!tabs.length) return <Empty message='Care Coordination is for the clinical team of a hospital.' />
  const props = { businessId, modules, canConfigure, repository, notify }
  return (
    <div>
      <h1 style={{ fontSize: 20, fontWeight: 900, color: theme.navy, margin: 0 }}>Care Coordination</h1>
      <div style={muted}>Appointments, follow-up, tasks, handover and messages around each patient&apos;s care.</div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} label='Care Coordination' idPrefix='care' />
      <div role='tabpanel' id='care-panel' aria-labelledby={`care-tab-${tab}`}>
        {tab === 'today' && <TodayPanel {...props} onOpen={setTab} />}
        {tab === 'appointments' && <AppointmentsPanel {...props} />}
        {tab === 'tasks' && <TasksPanel {...props} />}
        {tab === 'handover' && <HandoverPanel {...props} />}
        {tab === 'messages' && <MessagesPanel {...props} />}
        {tab === 'contact' && <ContactPanel {...props} />}
      </div>
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )
}
