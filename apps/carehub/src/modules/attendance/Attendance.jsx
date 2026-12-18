// The Attendance page, for those who manage attendance (setup, corrections on someone's behalf) or approve it
// (corrections). Both see every timesheet of the business: the database (attendance_day_summary, row level
// security) returns nothing to anyone else. Clocking in and out is in My HR, for the employee. Notification links
// open /dashboard/attendance?tab=corrections.
import { Card, Empty, SectionHead } from '../../components/ui'
import { TabBar, TabPanel, useResource, useTabParam } from '../hr/components/common'
import { useDirectory } from '../hr/components/useDirectory'
import { hrRepository } from '../hr/repositories/hrRepository'
import { hrCapabilities, todayIn } from '../hr/services/hrService'
import { attendanceRepository } from './repositories/attendanceRepository'
import { Timesheet } from './components/timesheet'
import CorrectionsPanel from './components/CorrectionsPanel'
import SetupPanel from './components/SetupPanel'
import { AttendanceReport, AuditTrail } from '../hr/components/ReportsPanel'
import StaffWithoutRecord from '../hr/components/StaffWithoutRecord'
import { staffRepository } from '../staff/repositories'

export default function Attendance({ brand, role, perms, showToast = () => {}, repo = attendanceRepository, hr = hrRepository, staffRepo = staffRepository }) {
  const caps = hrCapabilities(role, perms)
  const canManage = caps.attendance
  const canApprove = caps.approveAttendance
  const businessId = brand?.id
  const tz = brand?.timezone || 'Africa/Lagos'
  const today = todayIn(tz)
  const allowed = !!businessId && (canManage || canApprove)
  const dir = useDirectory(allowed ? businessId : null, hr)
  const pending = useResource(() => (allowed ? repo.corrections(businessId, 'pending') : Promise.resolve([])), [allowed, businessId, repo])
  // Logins, to say who cannot clock in because no employee record is linked to them (Staff ↔ HR, staffLink.js).
  const logins = useResource(() => (allowed ? staffRepo.getAll(businessId) : Promise.resolve([])), [allowed, businessId, staffRepo])
  const tabs = [
    { key: 'today', label: 'Today' },
    { key: 'timesheets', label: 'Timesheets' },
    { key: 'exceptions', label: 'Needs attention' },
    { key: 'corrections', label: 'Corrections', count: canApprove ? (pending.data || []).length : 0 },
    { key: 'reports', label: 'Reports' },
    canManage && { key: 'setup', label: 'Setup' },
  ].filter(Boolean)
  const [tab, setTab] = useTabParam(tabs.map((t) => t.key))

  const intro = <SectionHead title='Attendance' sub='Who is in today, timesheets, corrections and attendance rules' />
  if (!businessId) return <div>{intro}<Card><Empty title='No business selected' description='Choose a business to see its attendance.' /></Card></div>
  if (!allowed) return <div>{intro}<Card><Empty title='No attendance access' description='Your role does not include managing or approving attendance. Your own clockings are in My HR.' /></Card></div>

  // Names and filters come from the employee directory; if it cannot load, timesheets still show (they carry names).
  const directory = dir.status === 'ready' ? dir.data : null
  const common = { businessId, tz, today, repo, directory, canRequest: canManage, showToast }
  return (
    <div>
      {intro}
      <TabBar label='Attendance' idPrefix='att' tabs={tabs} value={tab} onChange={setTab} />
      <TabPanel id={tab} idPrefix='att'>
        {tab === 'today' && (
          <>
            {directory && logins.status === 'ready' && <StaffWithoutRecord staff={logins.data} employees={directory.employees} hrLink={caps.employees} />}
            <Timesheet {...common} mode='today' onRequested={pending.reload} />
          </>
        )}
        {tab === 'timesheets' && <Timesheet {...common} mode='range' onRequested={pending.reload} />}
        {tab === 'exceptions' && <Timesheet {...common} mode='exceptions' onRequested={pending.reload} />}
        {tab === 'corrections' && <CorrectionsPanel businessId={businessId} tz={tz} directory={directory} canApprove={canApprove} showToast={showToast} repo={repo} onChanged={pending.reload} />}
        {tab === 'reports' && (
          <>
            <AttendanceReport businessId={businessId} today={today} repo={hr} />
            <AuditTrail businessId={businessId} scopes={[['attendance', 'Attendance']]} repo={hr} />
          </>
        )}
        {tab === 'setup' && canManage && (
          directory
            ? <SetupPanel businessId={businessId} today={today} directory={directory} showToast={showToast} repo={repo} />
            : <Card><Empty title={dir.status === 'loading' ? 'Loading employees…' : 'Employees could not be loaded'} description={dir.error || undefined}
                action={dir.status === 'loading' ? undefined : 'Try again'} onAction={dir.reload} /></Card>
        )}
      </TabPanel>
    </div>
  )
}
