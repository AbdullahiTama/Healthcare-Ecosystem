// For line managers: the people who report to them. Line management is a relationship (employees.manager_id), not a
// role flag, so it carries only what the database grants a manager over their reports: their attendance, deciding
// their (non-sickness) leave, completing their reviews, setting objectives, giving feedback and recording praise.
// Warnings and other formal records stay with HR administration.
import { useMemo, useState } from 'react'
import { Sel } from '../../../components/ui'
import { fullName } from '../../hr/services/hrService'
import { Muted, ResourceView, Section, useResource } from '../../hr/components/common'
import { LeaveDecisionDialog, LeaveTable } from '../../hr/components/leave'
import { ActionsSection } from '../../hr/components/records'
import { AppraisalDialog, AppraisalsTable, FeedbackSection, ObjectivesSection } from '../../hr/components/performance'
import { hrRepository } from '../../hr/repositories/hrRepository'
import { attendanceRepository } from '../../attendance/repositories/attendanceRepository'
import { Timesheet } from '../../attendance/components/timesheet'

export default function MyTeam({ me, reports, caps, today, tz, showToast = () => {}, repo = hrRepository, att = attendanceRepository }) {
  const ids = reports.map((r) => r.id)
  const inList = `employee_id=in.(${ids.join(',')})`
  const name = useMemo(() => {
    const byId = new Map(reports.map((r) => [r.id, fullName(r)]))
    return (id) => byId.get(id) || 'Former colleague'
  }, [reports])
  const options = reports.map((r) => ({ value: r.id, label: `${fullName(r)}${r.job_title ? ` · ${r.job_title}` : ''}` }))
  const [person, setPerson] = useState(ids[0] || '')
  const chosen = reports.find((r) => r.id === person)

  const work = useResource(async () => {
    const [types, leave, appraisals, cycles] = await Promise.all([
      repo.leave.types(me.business_id),
      repo.leave.requests(me.business_id, { status: 'pending' }),
      repo.performance.appraisals(`${inList}&status=in.(self_review,manager_review)`),
      repo.performance.cycles(me.business_id).catch(() => []),
    ])
    const mine = new Set(ids)
    return { types: types || [], leave: (leave || []).filter((r) => mine.has(r.employee_id)), appraisals: appraisals || [], cycles: cycles || [] }
  }, [me.business_id, inList, repo])
  const [decide, setDecide] = useState(null)
  const [review, setReview] = useState(null)
  const done = (m) => { showToast(m); work.reload() }

  return (
    <>
      <ResourceView resource={work} loadingText='Loading your team…'>
        {(d) => {
          const typeById = new Map(d.types.map((t) => [t.id, t]))
          const cycleName = (id) => d.cycles.find((c) => c.id === id)?.name || 'Review'
          return (
            <>
              <Section title='Leave to decide' description='Requests from the people who report to you. Sickness absence goes to HR, not to you.'>
                <LeaveTable rows={d.leave} name={name} typeName={(id) => typeById.get(id)?.name || 'Leave'} onDecide={setDecide} empty='Nothing waiting for you.' />
              </Section>
              <Section title='Reviews to complete'>
                <AppraisalsTable rows={d.appraisals} name={name} cycleName={cycleName} onOpen={setReview} />
              </Section>
              <ObjectivesSection filter={inList} employees={options} name={name} cycles={d.cycles} mode='manage' showToast={showToast} repo={repo} title='Team objectives' />
              {decide && (
                <LeaveDecisionDialog key={decide.id} request={decide} name={name} type={typeById.get(decide.leave_type_id)} repo={repo}
                  onClose={() => setDecide(null)} onDone={done} />
              )}
              {review && (
                <AppraisalDialog key={review.id} appraisal={review} name={name} cycleName={cycleName} mode='review' repo={repo}
                  onClose={() => setReview(null)} onDone={done} />
              )}
            </>
          )
        }}
      </ResourceView>

      <Section title='One person' description='Attendance, feedback and recognition for someone in your team.'>
        <div style={{ maxWidth: 360 }}>
          <Sel label='Team member' value={person} onChange={setPerson} options={options} placeholder='Choose…' />
        </div>
      </Section>
      {chosen ? (
        <div key={chosen.id}>
          <Timesheet businessId={me.business_id} tz={tz} today={today} employeeId={chosen.id} repo={att} title={`${fullName(chosen)}: timesheet`} />
          <FeedbackSection employeeId={chosen.id} canGive showToast={showToast} repo={repo} />
          <ActionsSection employee={chosen} mode='hr' caps={caps} lineManager showToast={showToast} repo={repo} today={today} />
        </div>
      ) : <Muted>Choose someone to see their attendance and feedback.</Muted>}
    </>
  )
}
