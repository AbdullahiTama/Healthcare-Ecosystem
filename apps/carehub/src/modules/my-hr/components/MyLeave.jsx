// The employee's leave: balances, requests and cancelling. Balances and the days a request takes are worked out by
// the database (working days, public holidays, carry-over), so the figure here is the one an approver sees.
// Sickness is visible only to the employee and HR administration.
import { useState } from 'react'
import { Sel, TealBtn, Textarea } from '../../../components/ui'
import { formatDate, reasonProblem } from '../../hr/services/hrService'
import { FormDialog, ResourceView, Section, useResource } from '../../hr/components/common'
import { BalancesTable, LeaveRequestDialog, LeaveTable } from '../../hr/components/leave'
import { hrRepository } from '../../hr/repositories/hrRepository'

export default function MyLeave({ employee, today, showToast = () => {}, repo = hrRepository }) {
  const thisYear = Number(today.slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [asking, setAsking] = useState(false)
  const [cancel, setCancel] = useState(null)
  const data = useResource(async () => {
    const [types, requests] = await Promise.all([repo.leave.types(employee.business_id), repo.leave.myRequests(employee.id)])
    return { types: types || [], requests: requests || [] }
  }, [employee.id, employee.business_id, repo])
  const [balanceKey, setBalanceKey] = useState(0)
  const refresh = () => { data.reload(); setBalanceKey((k) => k + 1) }

  return (
    <ResourceView resource={data} loadingText='Loading your leave…'>
      {(d) => {
        const typeName = (id) => d.types.find((t) => t.id === id)?.name || 'Leave'
        return (
          <>
            <Section title='Balances' description='What is left this year, after approved leave and requests waiting for a decision.'
              actions={(
                <>
                  <Sel label='Year' value={String(year)} onChange={(v) => setYear(Number(v) || thisYear)} options={[thisYear - 1, thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) }))} placeholder={String(thisYear)} />
                  <TealBtn onClick={() => setAsking(true)} disabled={!d.types.some((t) => t.active)} style={{ alignSelf: 'flex-end' }}>Request leave</TealBtn>
                </>
              )}>
              <BalancesTable key={`${year}:${balanceKey}`} employeeId={employee.id} year={year} repo={repo} />
            </Section>
            <Section title='My requests'>
              <LeaveTable rows={d.requests} name={() => ''} typeName={typeName} showEmployee={false} empty='You have not requested leave yet.'
                onCancel={(r) => (r.status === 'pending' || r.start_date > today
                  ? setCancel({ r, reason: '' })
                  : showToast('This leave has started. Ask HR to change or cancel it.', { type: 'warning' }))} />
            </Section>
            <LeaveRequestDialog show={asking} onClose={() => setAsking(false)} types={d.types} employeeId={employee.id} repo={repo}
              onDone={(r) => { showToast(r?.status === 'approved' ? 'Leave booked.' : 'Request sent. You will be notified of the decision.'); refresh() }} />
            <FormDialog show={!!cancel} title='Cancel this leave?' danger submitLabel='Cancel leave' onClose={() => setCancel(null)}
              onSubmit={async () => {
                if (cancel.r.status === 'approved') { const p = reasonProblem(cancel.reason); if (p) throw new Error(p) }
                await repo.leave.cancel(cancel.r.id, cancel.reason.trim() || null)
                showToast('Leave cancelled. The days are back in your balance.'); refresh(); return true
              }}>
              {cancel && (
                <>
                  <p style={{ marginTop: 0, fontSize: 13.5 }}>{typeName(cancel.r.leave_type_id)}, {formatDate(cancel.r.start_date)} – {formatDate(cancel.r.end_date)}.{cancel.r.status === 'approved' ? ' Your approver is told.' : ''}</p>
                  <Textarea label={cancel.r.status === 'approved' ? 'Reason' : 'Reason (optional)'} value={cancel.reason} onChange={(v) => setCancel((c) => ({ ...c, reason: v }))} />
                </>
              )}
            </FormDialog>
          </>
        )
      }}
    </ResourceView>
  )
}
