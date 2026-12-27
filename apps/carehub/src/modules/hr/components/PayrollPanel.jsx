// Payroll (canManagePayroll only; every payroll table is closed to everyone else by row level security).
// Pay versions are set from a date with a reason; a period is calculated from pay, attendance and leave, reviewed,
// approved by a different payroll holder (the owner excepted) and then marked paid with the payment reference.
// CareHub records and calculates; it moves no money and computes no tax or statutory deduction: PAYE, pension and
// similar items are the business's own deduction components, entered as advised by its accountant.
// Salary payments (carehub_20270421) are the record of what was actually paid, each on its date: marking a run paid adds
// one per payslip, and payments outside a run are recorded by hand. Their paid total is the personnel cost in reports.
import { useMemo, useState } from 'react'
import { DataTable, GhostBtn, Inp, Modal, Pill, RedBtn, Sel, TealBtn, Textarea, Toggle } from '../../../components/ui'
import { downloadCsv, fileSlug } from '../../../lib/carefindhubExports'
import { createPayrollRepository } from '../repositories/payrollRepository'
import { hrRepository } from '../repositories/hrRepository'
import { PAYROLL_STATUS, PAYROLL_WARNINGS, PAY_BASIS, formatDate, formatNaira, hrErrorMessage, labelOf, payrollCsv, reasonProblem, toKobo } from '../services/hrService'
import { DecisionDialog, Details, FormDialog, FormError, Grid, Muted, ResourceView, Section, StatusPill, TabBar, TabPanel, useResource } from './common'
import { useDirectory } from './useDirectory'
import Payslip from './Payslip'
import SalaryPayments, { useSalaryPaymentMethods } from './SalaryPayments'

const defaultPayroll = createPayrollRepository()
const naira = (kobo) => (kobo == null ? '' : (Number(kobo) / 100).toFixed(2))

export default function PayrollPanel({ businessId, showToast, today, repo = hrRepository, payroll = defaultPayroll }) {
  const [view, setView] = useState('periods')
  const dir = useDirectory(businessId, repo)
  const components = useResource(() => payroll.components(businessId), [businessId, payroll])
  const settings = useResource(() => payroll.settings(businessId), [businessId, payroll])
  return (
    <ResourceView resource={dir} loadingText='Loading…'>
      {(d) => (
        <ResourceView resource={components} loadingText='Loading payroll…'>
          {(comps) => {
            const currency = settings.data?.currency || 'NGN'
            const props = { businessId, d, components: comps || [], currency, showToast, today, payroll }
            return (
              <>
                <p style={{ marginTop: 0 }}><Muted>Payroll is confidential: only people with the payroll permission can open it. CareHub does not calculate tax or statutory deductions; add them as deduction components as advised by your accountant.</Muted></p>
                <TabBar label='Payroll' idPrefix='pay' value={view} onChange={setView}
                  tabs={[{ key: 'periods', label: 'Pay runs' }, { key: 'payments', label: 'Salary payments' }, { key: 'pay', label: 'Employee pay' }, { key: 'components', label: 'Pay items' }, { key: 'settings', label: 'Settings' }]} />
                <TabPanel id={view} idPrefix='pay'>
                  {view === 'periods' && <Periods {...props} />}
                  {view === 'payments' && <SalaryPayments {...props} />}
                  {view === 'pay' && <Compensation {...props} />}
                  {view === 'components' && <Components {...props} reload={components.reload} />}
                  {view === 'settings' && <Settings {...props} settings={settings} />}
                </TabPanel>
              </>
            )
          }}
        </ResourceView>
      )}
    </ResourceView>
  )
}

function Periods({ businessId, d, components, currency, showToast, today, payroll }) {
  const periods = useResource(() => payroll.periods(businessId), [businessId, payroll])
  const [form, setForm] = useState(null)
  const [open, setOpen] = useState(null)
  return (
    <Section title='Pay runs' description='One pay run per period, up to two months long. Approved and paid runs are locked; corrections go into the next run.'
      actions={<TealBtn onClick={() => { const m = today.slice(0, 7); setForm({ name: new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }), start_date: `${m}-01`, end_date: '', pay_date: '' }) }}>New pay run</TealBtn>}>
      <ResourceView resource={periods} loadingText='Loading pay runs…'>
        {(rows) => (
          <DataTable rows={rows || []} empty={<Muted>No pay runs yet.</Muted>} onRowClick={setOpen} columns={[
            { key: 'name', label: 'Pay run', render: (p) => <strong>{p.name}</strong> },
            { key: 'start_date', label: 'Period', render: (p) => `${formatDate(p.start_date)} – ${formatDate(p.end_date)}` },
            { key: 'pay_date', label: 'Pay date', render: (p) => formatDate(p.pay_date) || '—' },
            { key: 'status', label: 'Status', render: (p) => <StatusPill map={PAYROLL_STATUS} value={p.status} /> },
          ]} actions={(p) => <GhostBtn onClick={(e) => { e.stopPropagation?.(); setOpen(p) }} aria-label={`Open ${p.name}`}>Open</GhostBtn>} />
        )}
      </ResourceView>
      <FormDialog show={!!form} title='New pay run' onClose={() => setForm(null)}
        onSubmit={async () => {
          if (!form.name?.trim() || form.name.trim().length < 2) throw new Error('Name the pay run')
          if (!form.start_date || !form.end_date || form.end_date < form.start_date) throw new Error('Choose the first and last day of the period')
          const created = await payroll.addPeriod(businessId, form)
          showToast('Pay run created'); periods.reload(); if (created) setOpen(created)
        }}>
        {form && (
          <Grid>
            <Inp label='Name' value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
            <Inp label='First day' type='date' value={form.start_date} onChange={(v) => setForm((f) => ({ ...f, start_date: v }))} />
            <Inp label='Last day' type='date' value={form.end_date} onChange={(v) => setForm((f) => ({ ...f, end_date: v }))} />
            <Inp label='Pay date' type='date' value={form.pay_date} onChange={(v) => setForm((f) => ({ ...f, pay_date: v }))} />
          </Grid>
        )}
      </FormDialog>
      {open && <PayRun key={open.id} period={open} d={d} components={components} currency={currency} payroll={payroll} showToast={showToast}
        onClose={() => setOpen(null)} onChanged={(next) => { periods.reload(); if (next) setOpen(next) }} />}
    </Section>
  )
}

function PayRun({ period: p, d, components, currency, payroll, showToast, onClose, onChanged }) {
  const entries = useResource(() => payroll.entries(p.id), [p.id, p.status, p.calculated_at, payroll])
  const adjustments = useResource(() => payroll.adjustments(p.id), [p.id, p.status, payroll])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [missing, setMissing] = useState([])
  const [dialog, setDialog] = useState(null)
  const [slip, setSlip] = useState(null)
  const methods = useSalaryPaymentMethods(dialog?.type === 'paid' ? p.business_id : null)
  const open = p.status === 'draft' || p.status === 'calculated'
  const componentName = (id) => components.find((c) => c.id === id)?.name || ''
  const refreshPeriod = async () => { const list = await payroll.periods(p.business_id); onChanged(list.find((x) => x.id === p.id) || null) }

  async function run(label, fn) {
    setBusy(label); setError('')
    try { await fn() } catch (e) { console.error('[payroll]', e); setError(hrErrorMessage(e)) } finally { setBusy('') }
  }
  const openSlip = (x) => run('slip', async () => setSlip(await payroll.payslip(x.id)))
  const calculate = () => run('calculate', async () => {
    const r = await payroll.calculate(p.id)
    setMissing(r?.missing_compensation || [])
    showToast(`Calculated for ${r?.entries ?? 0} employees`)
    await refreshPeriod(); adjustments.reload()
  })
  const approve = () => run('approve', async () => { await payroll.approve(p.id); showToast('Payroll approved. Payslips are now visible to employees.'); await refreshPeriod() })
  const exportCsv = () => downloadCsv(`payroll-${fileSlug(p.name)}.csv`, payrollCsv(entries.data || []))
  const totals = useMemo(() => (entries.data || []).reduce((t, x) => ({ gross: t.gross + Number(x.gross_kobo), ded: t.ded + Number(x.deductions_kobo), net: t.net + Number(x.net_kobo) }), { gross: 0, ded: 0, net: 0 }), [entries.data])
  const pendingAdjustments = (adjustments.data || []).filter((a) => a.status === 'pending').length

  return (
    <Modal show onClose={onClose} title={p.name} wide size='lg'>
      <div style={{ display: 'grid', gap: 12 }}>
        <Details items={[['Period', `${formatDate(p.start_date)} – ${formatDate(p.end_date)}`], ['Status', <StatusPill key='s' map={PAYROLL_STATUS} value={p.status} />],
          ['Pay date', formatDate(p.pay_date)], p.payment_reference && ['Payment reference', p.payment_reference], p.cancel_reason && ['Cancelled because', p.cancel_reason]]} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {open && <TealBtn onClick={calculate} disabled={!!busy}>{busy === 'calculate' ? 'Calculating…' : p.status === 'calculated' ? 'Recalculate' : 'Calculate'}</TealBtn>}
          {p.status === 'calculated' && <TealBtn onClick={approve} disabled={!!busy || pendingAdjustments > 0}>{busy === 'approve' ? 'Approving…' : 'Approve'}</TealBtn>}
          {open && <GhostBtn onClick={() => setDialog({ type: 'adjust', employee_id: '', component_id: '', amount: '', note: '' })}>Add adjustment</GhostBtn>}
          {p.status === 'approved' && <TealBtn onClick={() => setDialog({ type: 'paid', reference: '', method: 'Transfer' })}>Mark as paid</TealBtn>}
          {(entries.data || []).length > 0 && <GhostBtn onClick={exportCsv}>Export CSV</GhostBtn>}
          {open && <RedBtn onClick={() => setDialog({ type: 'cancel', reason: '' })}>Cancel pay run</RedBtn>}
        </div>
        {p.status === 'calculated' && <Muted>A different payroll holder approves (the owner may approve their own). Adjustments must be decided first.</Muted>}
        <FormError message={error} />
        {missing.length > 0 && (
          <div role='status'><Pill label={`${missing.length} employee(s) have no pay set and are not included`} type='amber' /> <Muted>{missing.map((m) => m.name).join(', ')}</Muted></div>
        )}

        <ResourceView resource={entries} loadingText='Loading pay…'>
          {(rows) => (
            <>
              {(rows || []).length > 0 && (
                <Details items={[['Employees', rows.length], ['Gross', formatNaira(totals.gross, currency)], ['Deductions', formatNaira(totals.ded, currency)], ['Net', formatNaira(totals.net, currency)]]} />
              )}
              <DataTable rows={rows || []} pageSize={25} empty={<Muted>{open ? 'Not calculated yet. Calculate to see each person’s pay.' : 'Nobody was paid in this run.'}</Muted>} onRowClick={openSlip} columns={[
                { key: 'employee_name', label: 'Employee', sortable: true },
                { key: 'pay_basis', label: 'Basis', render: (x) => labelOf(PAY_BASIS, x.pay_basis) },
                { key: 'present_days', label: 'Days worked' },
                { key: 'gross_kobo', label: 'Gross', sortable: true, sortValue: (x) => Number(x.gross_kobo), render: (x) => formatNaira(x.gross_kobo, currency) },
                { key: 'deductions_kobo', label: 'Deductions', render: (x) => formatNaira(x.deductions_kobo, currency) },
                { key: 'net_kobo', label: 'Net', sortable: true, sortValue: (x) => Number(x.net_kobo), render: (x) => <strong>{formatNaira(x.net_kobo, currency)}</strong> },
                { key: 'warnings', label: 'Check', render: (x) => ((x.warnings || []).length ? <span>{x.warnings.map((w) => <div key={w}><Pill label={PAYROLL_WARNINGS[w] || w} type={w === 'negative_net' ? 'red' : 'amber'} /></div>)}</span> : '—') },
              ]} actions={(x) => <GhostBtn onClick={(e) => { e.stopPropagation?.(); openSlip(x) }} aria-label={`Payslip for ${x.employee_name}`}>Payslip</GhostBtn>} />
            </>
          )}
        </ResourceView>

        <h3 style={{ fontSize: 14, margin: '8px 0 0' }}>Adjustments</h3>
        <ResourceView resource={adjustments} loadingText='Loading adjustments…'>
          {(rows) => (
            <DataTable rows={rows || []} empty={<Muted>No one-off adjustments in this run.</Muted>} columns={[
              { key: 'employee_id', label: 'Employee', render: (a) => d.name(a.employee_id) },
              { key: 'component_id', label: 'Item', render: (a) => componentName(a.component_id) },
              { key: 'amount_kobo', label: 'Amount', render: (a) => formatNaira(a.amount_kobo, currency) },
              { key: 'note', label: 'Note' },
              { key: 'status', label: 'Status', render: (a) => <Pill label={a.status === 'pending' ? 'Waiting for a second approval' : a.status} type={a.status === 'approved' ? 'green' : a.status === 'pending' ? 'amber' : 'gray'} /> },
            ]} actions={open ? (a) => (
              <>
                {a.status === 'pending' && <TealBtn onClick={() => setDialog({ type: 'decide', adjustment: a })}>Review</TealBtn>}
                {(a.status === 'pending' || a.status === 'approved') && <GhostBtn onClick={() => run('cancel-adj', async () => { await payroll.cancelAdjustment(a.id); adjustments.reload(); await refreshPeriod() })}>Withdraw</GhostBtn>}
              </>
            ) : undefined} />
          )}
        </ResourceView>
      </div>

      <FormDialog show={dialog?.type === 'adjust'} title='Add a one-off adjustment' onClose={() => setDialog(null)}
        onSubmit={async () => {
          const kobo = toKobo(dialog.amount)
          if (!dialog.employee_id || !dialog.component_id) throw new Error('Choose the employee and the pay item')
          if (!kobo) throw new Error('Enter an amount in naira, for example 15000 or 15000.50')
          if (dialog.note.trim().length < 3) throw new Error('Say what the adjustment is for')
          await payroll.addAdjustment(p.id, dialog.employee_id, dialog.component_id, kobo, dialog.note.trim())
          showToast('Adjustment added. Another payroll holder must approve it.'); adjustments.reload()
        }}>
        {dialog?.type === 'adjust' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Sel label='Employee' value={dialog.employee_id} onChange={(v) => setDialog((x) => ({ ...x, employee_id: v }))} options={d.options(d.employees)} placeholder='Choose…' />
              <Sel label='Pay item' value={dialog.component_id} onChange={(v) => setDialog((x) => ({ ...x, component_id: v }))} options={components.filter((c) => c.active).map((c) => ({ value: c.id, label: `${c.name} (${c.kind === 'deduction' ? 'deduction' : 'earning'})` }))} placeholder='Choose…' />
              <Inp label={`Amount (${currency})`} value={dialog.amount} onChange={(v) => setDialog((x) => ({ ...x, amount: v }))} inputMode='decimal' />
            </Grid>
            <Textarea label='Note' value={dialog.note} onChange={(v) => setDialog((x) => ({ ...x, note: v }))} helperText='For example: bonus for the December stock count.' />
          </div>
        )}
      </FormDialog>

      <DecisionDialog show={dialog?.type === 'decide'} title='Adjustment' onClose={() => setDialog(null)}
        onDecide={async (approve, note) => { await payroll.decideAdjustment(dialog.adjustment.id, approve, note); showToast(approve ? 'Approved. Recalculate before approving the pay run.' : 'Rejected'); adjustments.reload(); await refreshPeriod() }}>
        {dialog?.type === 'decide' && (
          <Details items={[['Employee', d.name(dialog.adjustment.employee_id)], ['Item', componentName(dialog.adjustment.component_id)], ['Amount', formatNaira(dialog.adjustment.amount_kobo, currency)], ['Note', dialog.adjustment.note]]} />
        )}
      </DecisionDialog>

      <FormDialog show={dialog?.type === 'paid'} title='Mark as paid' onClose={() => setDialog(null)} submitLabel='Mark paid'
        onSubmit={async () => {
          if ((dialog.reference || '').trim().length < 3) throw new Error('Enter the payment reference')
          await payroll.markPaid(p.id, dialog.reference.trim(), dialog.method); showToast('Recorded as paid'); await refreshPeriod()
        }}>
        {dialog?.type === 'paid' && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Inp label='Payment reference' value={dialog.reference} onChange={(v) => setDialog((x) => ({ ...x, reference: v }))} helperText='The bank batch or transfer reference. CareHub does not send the payment.' />
            <Sel label='Paid by' value={dialog.method} onChange={(v) => setDialog((x) => ({ ...x, method: v || 'Transfer' }))} options={methods} placeholder='Transfer' />
            <Muted>Each payslip gets a salary payment for what is still unpaid on it, dated the pay date (today, if the pay date is still ahead). Payments already recorded against a payslip are not paid again.</Muted>
          </div>
        )}
      </FormDialog>

      <FormDialog show={dialog?.type === 'cancel'} title='Cancel this pay run?' danger submitLabel='Cancel pay run' onClose={() => setDialog(null)}
        onSubmit={async () => { const r = reasonProblem(dialog.reason); if (r) throw new Error(r); await payroll.cancel(p.id, dialog.reason.trim()); showToast('Pay run cancelled'); await refreshPeriod() }}>
        {dialog?.type === 'cancel' && <Textarea label='Reason' value={dialog.reason} onChange={(v) => setDialog((x) => ({ ...x, reason: v }))} />}
      </FormDialog>

      {slip && <Modal show onClose={() => setSlip(null)} title='Payslip' wide><Payslip slip={slip} /></Modal>}
    </Modal>
  )
}

function Compensation({ businessId, d, components, currency, showToast, today, payroll }) {
  const comp = useResource(() => payroll.compensation(businessId), [businessId, payroll])
  const [form, setForm] = useState(null)
  const [history, setHistory] = useState(null)
  const componentName = (id) => components.find((c) => c.id === id)?.name || 'Item'
  return (
    <ResourceView resource={comp} loadingText='Loading pay…'>
      {(rows) => {
        const versions = rows || []
        const current = (empId) => versions.find((v) => v.employee_id === empId && v.effective_from <= today && (!v.effective_to || v.effective_to >= today))
          || versions.find((v) => v.employee_id === empId && v.effective_from > today)
        const people = d.current.map((e) => ({ ...e, pay: current(e.id) }))
        return (
          <Section title='Employee pay' description='Each change starts a new version from its date; earlier versions stay for the payroll history.'>
            <DataTable rows={people} pageSize={25} empty={<Muted>No current employees.</Muted>} columns={[
              { key: 'name', label: 'Employee', sortable: true, sortValue: (e) => d.name(e.id), render: (e) => d.name(e.id) },
              { key: 'basis', label: 'Basis', render: (e) => (e.pay ? labelOf(PAY_BASIS, e.pay.pay_basis) : <Pill label='Not set' type='amber' />) },
              { key: 'base', label: 'Base pay', render: (e) => (e.pay ? formatNaira(e.pay.base_amount_kobo, currency) : '—') },
              { key: 'lines', label: 'Recurring items', render: (e) => (e.pay?.lines?.length ? e.pay.lines.map((l) => `${componentName(l.component_id)} ${formatNaira(l.amount_kobo, currency)}`).join(' · ') : '—') },
              { key: 'from', label: 'From', render: (e) => (e.pay ? formatDate(e.pay.effective_from) : '—') },
            ]} actions={(e) => (
              <>
                <TealBtn onClick={() => setForm({ employee_id: e.id, effective_from: today, pay_basis: e.pay?.pay_basis || 'monthly', base: naira(e.pay?.base_amount_kobo) || '', overtime: naira(e.pay?.overtime_hourly_kobo), lines: (e.pay?.lines || []).map((l) => ({ component_id: l.component_id, amount: naira(l.amount_kobo) })), reason: '' })} aria-label={`Set pay for ${d.name(e.id)}`}>Set pay</TealBtn>
                <GhostBtn onClick={() => setHistory(e.id)} aria-label={`Pay history for ${d.name(e.id)}`}>History</GhostBtn>
              </>
            )} />

            <FormDialog show={!!form} title={form ? `Set pay · ${d.name(form.employee_id)}` : ''} onClose={() => setForm(null)} wide
              onSubmit={async () => {
                const base = toKobo(form.base)
                if (base == null) throw new Error('Enter the base pay in naira')
                const ot = form.overtime === '' ? null : toKobo(form.overtime)
                if (form.overtime !== '' && ot == null) throw new Error('Check the overtime rate')
                const lines = []
                for (const l of form.lines) {
                  const k = toKobo(l.amount)
                  if (!l.component_id || !k) throw new Error('Each item needs a pay item and an amount above zero')
                  lines.push({ component_id: l.component_id, amount_kobo: k })
                }
                const r = reasonProblem(form.reason)
                if (r) throw new Error(r)
                if (!form.effective_from) throw new Error('Choose the date it starts')
                await payroll.setCompensation(form.employee_id, { effective_from: form.effective_from, pay_basis: form.pay_basis, base_kobo: base, overtime_hourly_kobo: ot, lines, reason: form.reason.trim() })
                showToast('Pay saved'); comp.reload()
              }}>
              {form && (
                <div style={{ display: 'grid', gap: 12 }}>
                  <Grid>
                    <Inp label='Starts on' type='date' value={form.effective_from} onChange={(v) => setForm((f) => ({ ...f, effective_from: v }))} />
                    <Sel label='Paid' value={form.pay_basis} onChange={(v) => setForm((f) => ({ ...f, pay_basis: v || 'monthly' }))} options={PAY_BASIS.map(([value, label]) => ({ value, label }))} placeholder='Monthly salary' />
                    <Inp label={form.pay_basis === 'monthly' ? `Monthly pay (${currency})` : form.pay_basis === 'daily' ? `Daily rate (${currency})` : `Hourly rate (${currency})`} value={form.base} onChange={(v) => setForm((f) => ({ ...f, base: v }))} inputMode='decimal' />
                    <Inp label={`Overtime per hour (${currency})`} value={form.overtime} onChange={(v) => setForm((f) => ({ ...f, overtime: v }))} inputMode='decimal' helperText='Leave empty if overtime is not paid.' />
                  </Grid>
                  <div>
                    <strong style={{ fontSize: 13 }}>Recurring allowances and deductions (every pay run)</strong>
                    {form.lines.map((l, i) => (
                      <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 8 }}>
                        <Sel label={`Item ${i + 1}`} value={l.component_id} onChange={(v) => setForm((f) => ({ ...f, lines: f.lines.map((x, j) => (j === i ? { ...x, component_id: v } : x)) }))}
                          options={components.filter((c) => c.active).map((c) => ({ value: c.id, label: `${c.name} (${c.kind === 'deduction' ? 'deduction' : 'earning'})` }))} placeholder='Choose…' />
                        <Inp label={`Item ${i + 1} amount (${currency})`} value={l.amount} onChange={(v) => setForm((f) => ({ ...f, lines: f.lines.map((x, j) => (j === i ? { ...x, amount: v } : x)) }))} inputMode='decimal' />
                        <GhostBtn type='button' onClick={() => setForm((f) => ({ ...f, lines: f.lines.filter((_, j) => j !== i) }))} aria-label={`Remove item ${i + 1}`}>Remove</GhostBtn>
                      </div>
                    ))}
                    <div style={{ marginTop: 8 }}><GhostBtn type='button' onClick={() => setForm((f) => ({ ...f, lines: [...f.lines, { component_id: '', amount: '' }] }))} disabled={!components.some((c) => c.active)}>Add item</GhostBtn></div>
                    {!components.some((c) => c.active) && <Muted>Create pay items first (Pay items tab).</Muted>}
                  </div>
                  <Textarea label='Reason' value={form.reason} onChange={(v) => setForm((f) => ({ ...f, reason: v }))} helperText='For example: annual review, promotion, new contract.' />
                </div>
              )}
            </FormDialog>

            {history && (
              <Modal show onClose={() => setHistory(null)} title={`Pay history · ${d.name(history)}`} wide>
                <DataTable rows={versions.filter((v) => v.employee_id === history)} empty={<Muted>No pay set yet.</Muted>} columns={[
                  { key: 'effective_from', label: 'From', render: (v) => formatDate(v.effective_from) },
                  { key: 'effective_to', label: 'To', render: (v) => formatDate(v.effective_to) || 'Current' },
                  { key: 'pay_basis', label: 'Basis', render: (v) => labelOf(PAY_BASIS, v.pay_basis) },
                  { key: 'base_amount_kobo', label: 'Base', render: (v) => formatNaira(v.base_amount_kobo, currency) },
                  { key: 'reason', label: 'Reason' },
                ]} />
              </Modal>
            )}
          </Section>
        )
      }}
    </ResourceView>
  )
}

function Components({ businessId, components, showToast, payroll, reload }) {
  const [form, setForm] = useState(null)
  return (
    <Section title='Pay items' description='Allowances, bonuses and deductions your business uses. Statutory items (for example PAYE or pension) are added here as deductions, with the amounts your accountant advises.'
      actions={<TealBtn onClick={() => setForm({ name: '', kind: 'earning', description: '', active: true })}>Add pay item</TealBtn>}>
      <DataTable rows={components} empty={<Muted>No pay items yet.</Muted>} columns={[
        { key: 'name', label: 'Item' },
        { key: 'kind', label: 'Kind', render: (c) => <Pill label={c.kind === 'deduction' ? 'Deduction' : 'Earning'} type={c.kind === 'deduction' ? 'amber' : 'green'} /> },
        { key: 'description', label: 'Description', render: (c) => c.description || '—' },
        { key: 'active', label: 'Status', render: (c) => <Pill label={c.active ? 'In use' : 'Switched off'} type={c.active ? 'green' : 'gray'} /> },
      ]} actions={(c) => <GhostBtn onClick={() => setForm({ ...c, description: c.description || '' })} aria-label={`Edit ${c.name}`}>Edit</GhostBtn>} />
      <FormDialog show={!!form} title={form?.id ? 'Edit pay item' : 'Add a pay item'} onClose={() => setForm(null)}
        onSubmit={async () => {
          if (!form.name?.trim() || form.name.trim().length < 2) throw new Error('Name the pay item')
          await payroll.saveComponent(businessId, form, form.id); showToast('Saved'); reload()
        }}>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            <Grid>
              <Inp label='Name' value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} />
              {!form.id && <Sel label='Kind' value={form.kind} onChange={(v) => setForm((f) => ({ ...f, kind: v || 'earning' }))} options={[{ value: 'earning', label: 'Earning (adds to pay)' }, { value: 'deduction', label: 'Deduction (taken from pay)' }]} placeholder='Earning' />}
            </Grid>
            <Inp label='Description' value={form.description} onChange={(v) => setForm((f) => ({ ...f, description: v }))} />
            {form.id && <Toggle label='In use' value={form.active} onChange={(v) => setForm((f) => ({ ...f, active: v }))} />}
          </div>
        )}
      </FormDialog>
    </Section>
  )
}

function Settings({ businessId, settings, showToast, payroll }) {
  const [form, setForm] = useState(null)
  const s = settings.data || {}
  const current = form || { currency: s.currency || 'NGN', deduct_unpaid_leave: !!s.deduct_unpaid_leave, deduct_absence: !!s.deduct_absence }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <ResourceView resource={settings} loadingText='Loading settings…'>
      {() => (
        <Section title='Payroll settings' description='Deductions for unpaid leave or absence are off unless you switch them on. When on, a monthly salary is reduced by the daily share for each such working day.'>
          <Toggle label='Deduct unpaid leave from monthly pay' value={current.deduct_unpaid_leave} onChange={(v) => setForm({ ...current, deduct_unpaid_leave: v })} />
          <Toggle label='Deduct unexplained absence from monthly pay' desc='Only days with no attendance and no approved leave. Check the attendance exceptions first.' value={current.deduct_absence} onChange={(v) => setForm({ ...current, deduct_absence: v })} />
          <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
            <TealBtn disabled={!form || busy} onClick={async () => {
              setBusy(true); setError('')
              try { await payroll.saveSettings(businessId, current); showToast('Settings saved'); setForm(null); settings.reload() } catch (e) { setError(hrErrorMessage(e)) } finally { setBusy(false) }
            }}>{busy ? 'Saving…' : 'Save settings'}</TealBtn>
          </div>
          <FormError message={error} />
        </Section>
      )}
    </ResourceView>
  )
}
