// The HR page: one tab per area the signed-in role may work in (hrCapabilities → hrTabsFor). The tabs only shape
// the screen. Every read and write is checked again by the database (row level security and the HR functions), so a
// role that reaches a tab it should not see gets nothing back. The selected tab is kept in ?tab= so notification
// links (for example /dashboard/hr?tab=leave) open the right view.
import { Card, Empty, SectionHead } from '../../components/ui'
import { TabBar, TabPanel, useTabParam } from './components/common'
import EmployeesPanel from './components/EmployeesPanel'
import StructurePanel from './components/StructurePanel'
import LeavePanel from './components/LeavePanel'
import RecruitmentPanel from './components/RecruitmentPanel'
import OnboardingPanel from './components/OnboardingPanel'
import PerformancePanel from './components/PerformancePanel'
import TrainingPanel from './components/TrainingPanel'
import RequestsPanel from './components/RequestsPanel'
import PayrollPanel from './components/PayrollPanel'
import ReportsPanel from './components/ReportsPanel'
import { hrRepository } from './repositories/hrRepository'
import { staffRepository } from '../staff/repositories'
import { hrCapabilities, hrTabsFor, todayIn } from './services/hrService'

export default function HR({ brand, role, perms, showToast = () => {}, repo = hrRepository, staffRepo = staffRepository }) {
  const caps = hrCapabilities(role, perms)
  const tabs = hrTabsFor(caps)
  const [tab, setTab] = useTabParam(tabs.map((t) => t.key))
  const businessId = brand?.id
  const today = todayIn(brand?.timezone || 'Africa/Lagos')

  const intro = <SectionHead title='Human Resources' sub='Employees, leave, payroll, performance and training for this business' />
  if (!businessId) return <div>{intro}<Card><Empty title='No business selected' description='Choose a business to manage its people.' /></Card></div>
  if (tabs.length === 0) {
    return <div>{intro}<Card><Empty title='No HR access' description='Your role does not include any HR permissions. Ask the business owner if you need access.' /></Card></div>
  }

  const props = { businessId, brand, caps, showToast, today, repo }
  return (
    <div>
      {intro}
      <TabBar label='HR areas' idPrefix='hr' tabs={tabs} value={tab} onChange={setTab} />
      <TabPanel id={tab} idPrefix='hr'>
        {tab === 'employees' && <EmployeesPanel {...props} staffRepo={staffRepo} />}
        {tab === 'structure' && <StructurePanel {...props} />}
        {tab === 'leave' && <LeavePanel {...props} />}
        {tab === 'recruitment' && <RecruitmentPanel {...props} />}
        {tab === 'onboarding' && <OnboardingPanel {...props} />}
        {tab === 'performance' && <PerformancePanel {...props} />}
        {tab === 'training' && <TrainingPanel {...props} />}
        {tab === 'requests' && <RequestsPanel {...props} />}
        {tab === 'payroll' && <PayrollPanel {...props} />}
        {tab === 'reports' && <ReportsPanel {...props} />}
      </TabPanel>
    </div>
  )
}
