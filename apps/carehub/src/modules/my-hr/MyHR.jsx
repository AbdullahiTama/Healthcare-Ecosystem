// My HR: the signed-in person's own employee record. Everything here is "self" in the database: attendance_my_status
// finds the employee linked to this login, and row level security returns only their own rows (plus their reports'
// for a line manager). No HR permission is needed and none is granted by this page. Notification links open
// /dashboard/my-hr?tab=… on the matching tab.
import { useState } from 'react'
import { Card, Empty, SectionHead } from '../../components/ui'
import { ResourceView, Section, TabBar, TabPanel, useResource, useTabParam } from '../hr/components/common'
import { buildDirectory } from '../hr/components/useDirectory'
import { DocumentsSection, TrainingSection, ActionsSection } from '../hr/components/records'
import { AppraisalDialog, AppraisalsTable, FeedbackSection, ObjectivesSection } from '../hr/components/performance'
import { hrRepository } from '../hr/repositories/hrRepository'
import { payrollRepository } from '../hr/repositories/payrollRepository'
import { hrCapabilities } from '../hr/services/hrService'
import { attendanceRepository } from '../attendance/repositories/attendanceRepository'
import MyAttendance from './components/MyAttendance'
import MyLeave from './components/MyLeave'
import MyPayslips from './components/MyPayslips'
import MyProfile from './components/MyProfile'
import MyTeam from './components/MyTeam'

const TABS = [['attendance', 'Attendance'], ['leave', 'Leave'], ['payslips', 'Payslips'], ['performance', 'Performance'], ['training', 'Training'],
  ['documents', 'Documents'], ['records', 'Records'], ['profile', 'My details'], ['team', 'My team']]

export default function MyHR({ role, perms, showToast = () => {}, hr = hrRepository, att = attendanceRepository, payroll = payrollRepository }) {
  const caps = hrCapabilities(role, perms)
  const status = useResource(() => (caps.selfService ? att.myStatus() : Promise.resolve(null)), [caps.selfService, att])

  const intro = <SectionHead title='My HR' sub='Your clockings, leave, payslips, reviews and records' />
  if (caps.owner) return <div>{intro}<Card><Empty title='My HR is for employees' description='As the owner, manage people from HR and Attendance.' /></Card></div>
  if (!caps.selfService) return <div>{intro}<Card><Empty title='Self-service is turned off' description='Your role does not include HR self-service. Ask the business owner if you need it.' /></Card></div>
  return (
    <div>
      {intro}
      <ResourceView resource={status} loadingText='Loading your record…'>
        {(s) => (s?.linked
          ? <MyRecord status={s} caps={caps} showToast={showToast} hr={hr} att={att} payroll={payroll} reloadStatus={status.reload} />
          : <Card><Empty title='No employee record linked' description='Your login is not linked to an employee record yet. Ask HR to link it; until then your clockings, leave and payslips cannot be shown.' /></Card>)}
      </ResourceView>
    </div>
  )
}

function MyRecord({ status: s, caps, showToast, hr, att, payroll, reloadStatus }) {
  const record = useResource(async () => {
    const [me, everyone, departments, teams] = await Promise.all([
      hr.employees.get(s.employee_id),
      hr.employees.list(s.business_id),
      hr.structure.departments(s.business_id).catch(() => []),
      hr.structure.teams(s.business_id).catch(() => []),
    ])
    if (!me) throw new Error('Your employee record could not be found.')
    return { me, directory: buildDirectory(everyone || [me], departments || [], teams || []) }
  }, [s.employee_id, s.business_id, hr])

  return (
    <ResourceView resource={record} loadingText='Loading your record…'>
      {({ me, directory }) => (
        <MyTabs me={me} directory={directory} status={s} caps={caps} showToast={showToast} hr={hr} att={att} payroll={payroll}
          onClocked={reloadStatus} onChanged={record.reload} />
      )}
    </ResourceView>
  )
}

function MyTabs({ me, directory, status: s, caps, showToast, hr, att, payroll, onClocked, onChanged }) {
  const reports = directory.current.filter((e) => e.manager_id === me.id)
  const tabs = TABS.filter(([k]) => k !== 'team' || reports.length > 0).map(([key, label]) => ({ key, label }))
  const [tab, setTab] = useTabParam(tabs.map((t) => t.key))
  const tz = s.timezone || 'Africa/Lagos'
  const today = s.today
  const selfCaps = {}
  return (
    <div>
      <TabBar label='My HR' idPrefix='me' tabs={tabs} value={tab} onChange={setTab} />
      <TabPanel id={tab} idPrefix='me'>
        {tab === 'attendance' && <MyAttendance status={s} onClocked={onClocked} showToast={showToast} repo={att} />}
        {tab === 'leave' && <MyLeave employee={me} today={today} showToast={showToast} repo={hr} />}
        {tab === 'payslips' && <MyPayslips payroll={payroll} />}
        {tab === 'performance' && <MyPerformance me={me} showToast={showToast} repo={hr} />}
        {tab === 'training' && <TrainingSection employee={me} mode='self' caps={selfCaps} today={today} showToast={showToast} repo={hr} />}
        {tab === 'documents' && <DocumentsSection businessId={me.business_id} employee={me} mode='self' caps={selfCaps} today={today} showToast={showToast} repo={hr} />}
        {tab === 'records' && <ActionsSection employee={me} mode='self' caps={selfCaps} today={today} showToast={showToast} repo={hr} />}
        {tab === 'profile' && <MyProfile employee={me} directory={directory} showToast={showToast} repo={hr} onChanged={onChanged} />}
        {tab === 'team' && reports.length > 0 && <MyTeam me={me} reports={reports} caps={caps} today={today} tz={tz} showToast={showToast} repo={hr} att={att} />}
      </TabPanel>
    </div>
  )
}

function MyPerformance({ me, showToast, repo }) {
  const data = useResource(async () => {
    const [appraisals, cycles] = await Promise.all([repo.performance.appraisals(`employee_id=eq.${me.id}`), repo.performance.cycles(me.business_id).catch(() => [])])
    return { appraisals: appraisals || [], cycles: cycles || [] }
  }, [me.id, me.business_id, repo])
  const [open, setOpen] = useState(null)
  return (
    <ResourceView resource={data} loadingText='Loading your reviews…'>
      {(d) => {
        const cycleName = (id) => d.cycles.find((c) => c.id === id)?.name || 'Review'
        return (
          <>
            <ObjectivesSection filter={`employee_id=eq.${me.id}`} cycles={d.cycles} mode='self' canAdd={false} showToast={showToast} repo={repo} title='My objectives' />
            <Section title='My reviews' description='Write your self review when asked, then read and acknowledge your manager’s review.'>
              <AppraisalsTable rows={d.appraisals} name={() => ''} cycleName={cycleName} onOpen={setOpen} showEmployee={false} />
            </Section>
            <FeedbackSection employeeId={me.id} self showToast={showToast} repo={repo} />
            {open && (
              <AppraisalDialog key={open.id} appraisal={open} name={() => 'You'} cycleName={cycleName} mode='self' repo={repo}
                onClose={() => setOpen(null)} onDone={(m) => { showToast(m); data.reload() }} />
            )}
          </>
        )
      }}
    </ResourceView>
  )
}
