// Admin console › Affiliates (platform admins with the "Affiliates" permission).
//
// Everything here calls an admin_affiliate_* database function (carehub_20270325). Each one checks
// is_platform_admin(), validates its input, writes the affiliate event log and admin_audit_log, and is the only
// place statuses, rates, commissions and payouts change. Amounts are shown exactly as the database stored them.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { RefreshCw, Users, Wallet, AlertTriangle, CheckCircle2, ArrowLeft, Copy } from 'lucide-react'
import { Card, Pill, StatCard, DataTable, Loading, ErrorState, Empty, Input, Select, TealBtn, GhostBtn, Toast, useToast } from '../../../components/ui/index'
import { theme } from '../../../styles/theme'
import { affiliateRepository } from '../repositories'
import {
  AFFILIATE_STATUS, COMMISSION_STATUS, PAYOUT_STATUS, REASON_LABELS, CHANNELS,
  meta, formatNaira, formatDate, formatRate, readableError, referralLink,
} from '../services/affiliate'
import ActionDialog from './ActionDialog'

const { navy, gray500, gray600, border } = theme
const REVIEW = { clear: { label: 'Clear', tone: 'green' }, flagged: { label: 'Flagged', tone: 'amber' }, rejected: { label: 'Rejected', tone: 'red' } }
const STATUS_OPTIONS = Object.entries(AFFILIATE_STATUS).map(([value, m]) => ({ value, label: m.label }))
const COMMISSION_OPTIONS = [...Object.entries(COMMISSION_STATUS).map(([value, m]) => ({ value, label: m.label })), { value: 'clawback', label: 'Clawbacks' }]
const channelLabel = (v) => CHANNELS.find((c) => c.value === v)?.label || v
const today = () => new Date().toISOString().slice(0, 10)
const StatusPill = ({ table, value }) => { const m = meta(table, value); return <Pill label={m.label} type={m.tone} /> }

// Runs a loader on mount and when deps change; exposes {data, error, loading, reload}.
function useLoad(loader, deps) {
  const [state, setState] = useState({ data: null, error: '', loading: true })
  const reload = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }))
    try { setState({ data: await loader(), error: '', loading: false }) } catch (e) {
      console.warn('[affiliates-admin] load failed', e?.message)
      setState({ data: null, error: readableError(e), loading: false })
    }
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps -- callers pass the loader's inputs as deps
  useEffect(() => { reload() }, [reload])
  return { ...state, reload }
}

// Wraps a repository call so the dialog shows a readable message and the panel reloads afterwards.
const run = (fn, notify, ok, after) => async (values) => {
  try { await fn(values) } catch (e) { throw new Error(readableError(e)) }
  notify(ok, { type: 'success' })
  after?.()
}

// ── Affiliate list ────────────────────────────────────────────────────────────────────────────────────────────────
function AffiliateList({ onOpen }) {
  const [status, setStatus] = useState('pending')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const { data, error, loading, reload } = useLoad(() => affiliateRepository.list({ status, search: query }), [status, query])
  const rows = Array.isArray(data) ? data : []
  const columns = [
    { key: 'full_name', label: 'Affiliate', render: (r) => <span><strong style={{ color: navy }}>{r.full_name || '—'}</strong><span style={{ display: 'block', fontSize: 11.5, color: gray500 }}>{r.email}</span></span> },
    { key: 'status', label: 'Status', render: (r) => <StatusPill table={AFFILIATE_STATUS} value={r.status} /> },
    { key: 'code', label: 'Code', render: (r) => r.code ? <code>{r.code}</code> : '—' },
    { key: 'rate_percent', label: 'Rate', render: (r) => <span>{formatRate(r.rate_percent)}{r.commission_rate_override != null && <span style={{ fontSize: 11, color: gray500 }}> (custom)</span>}</span> },
    { key: 'clicks', label: 'Clicks' },
    { key: 'referrals', label: 'Referrals', render: (r) => <span>{r.referrals}{r.flagged_referrals > 0 && <span style={{ color: 'var(--amber, #b54708)', fontSize: 11.5 }}> · {r.flagged_referrals} flagged</span>}</span> },
    { key: 'earned', label: 'Earned', render: (r) => formatNaira(r.earned) },
    { key: 'payable', label: 'Payable', render: (r) => formatNaira(r.payable) },
    { key: 'applied_at', label: 'Applied', render: (r) => formatDate(r.applied_at) },
  ]
  return (
    <Card style={{ padding: 16 }}>
      <form onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()) }} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
        <Select label="Status" id="aff-status" value={status} onChange={setStatus} options={STATUS_OPTIONS} placeholder="All statuses" style={{ minWidth: 170 }} />
        <Input label="Search" id="aff-search" value={search} onChange={setSearch} placeholder="Name, email or code" style={{ flex: '1 1 220px' }} />
        <TealBtn type="submit">Search</TealBtn>
        <GhostBtn type="button" onClick={reload} aria-label="Refresh affiliates"><RefreshCw size={14} /></GhostBtn>
      </form>
      {loading ? <Loading text="Loading affiliates…" />
        : error ? <ErrorState message={error} onRetry={reload} />
        : <DataTable rows={rows} columns={columns} pageSize={25} onRowClick={(r) => onOpen(r.id)}
            empty={<Empty title="No affiliates match" description={status === 'pending' ? 'No applications are waiting for review.' : 'Try another status or search.'} />} />}
    </Card>
  )
}

// ── Affiliate detail ──────────────────────────────────────────────────────────────────────────────────────────────
function AffiliateDetail({ id, onBack, notify }) {
  const { data, error, loading, reload } = useLoad(() => affiliateRepository.detail(id), [id])
  const [dialog, setDialog] = useState(null)
  const [tab, setTab] = useState('referrals')
  const [picked, setPicked] = useState([])

  if (loading && !data) return <Loading text="Loading affiliate…" />
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!data?.affiliate) return <Empty title="Affiliate not found" action="Back" onAction={onBack} />

  const a = data.affiliate
  const activeCode = (data.codes || []).find((c) => c.is_active)
  const open = (cfg) => setDialog(cfg)
  const payable = (data.commissions || []).filter((c) => c.status === 'approved' && !c.payout_id)

  const actions = []
  if (a.status === 'pending') {
    actions.push(['Approve', () => open({ title: 'Approve application', intro: 'Approving issues a referral code and lets this person start referring businesses.', confirmLabel: 'Approve',
      fields: [{ name: 'note', label: 'Note (optional)', type: 'textarea' }],
      onSubmit: run((v) => affiliateRepository.review(a.id, 'approve', v.note), notify, 'Application approved', reload) })])
    actions.push(['Reject', () => open({ title: 'Reject application', danger: true, confirmLabel: 'Reject',
      fields: [{ name: 'note', label: 'Reason (shown to the applicant)', type: 'textarea', required: true, minLength: 3 }],
      onSubmit: run((v) => affiliateRepository.review(a.id, 'reject', v.note), notify, 'Application rejected', reload) })])
  }
  if (['active', 'suspended', 'deactivated'].includes(a.status)) {
    const to = (status, label, danger) => [label, () => open({ title: `${label} affiliate`, danger, confirmLabel: label,
      intro: status === 'suspended' ? 'New commissions are held while the affiliate is suspended. Existing records are kept.' : status === 'deactivated' ? 'The referral code stops working. History, commissions and payouts are kept.' : 'The affiliate can refer businesses again.',
      fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }],
      onSubmit: run((v) => affiliateRepository.setStatus(a.id, status, v.reason), notify, `Affiliate ${status}`, reload) })]
    if (a.status !== 'active') actions.push(to('active', 'Reactivate'))
    if (a.status === 'active') actions.push(to('suspended', 'Suspend', true))
    if (a.status !== 'deactivated') actions.push(to('deactivated', 'Deactivate', true))
    actions.push(['Set rate', () => open({ title: 'Commission rate', confirmLabel: 'Save rate',
      intro: `Current rate ${formatRate(a.rate_percent)}. Leave the rate empty to use the programme default. Existing commissions keep the rate they were created with.`,
      fields: [{ name: 'rate', label: 'Rate (%)', type: 'number', initial: a.commission_rate_override ?? '' }, { name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }],
      onSubmit: run((v) => affiliateRepository.setRate(a.id, v.rate === '' ? null : Number(v.rate), v.reason), notify, 'Rate updated', reload) })])
    actions.push(['Regenerate code', () => open({ title: 'Regenerate referral code', danger: true, confirmLabel: 'Regenerate',
      intro: 'The current code stops working for new visits. Businesses it already referred stay attributed.',
      fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }],
      onSubmit: run((v) => affiliateRepository.regenerateCode(a.id, v.reason), notify, 'New code issued', reload) })])
  }
  if (a.payout_method && !a.payout_details_verified_at) {
    actions.push(['Verify payout details', () => open({ title: 'Verify payout details', confirmLabel: 'Mark verified',
      intro: 'Confirm you have checked the account name and number with the affiliate. Payouts can only be sent to verified details.',
      onSubmit: run(() => affiliateRepository.verifyPayoutDetails(a.id), notify, 'Payout details verified', reload) })])
  }
  if (payable.length > 0) {
    actions.push([`Create payout (${formatNaira(payable.reduce((s, c) => s + Number(c.amount), 0))})`, () => open({ title: 'Create payout', confirmLabel: 'Create payout',
      intro: `Bundles ${payable.length} approved, unpaid commission${payable.length === 1 ? '' : 's'} (and any open clawbacks) into one payout for approval.`,
      fields: [{ name: 'note', label: 'Note (optional)', type: 'textarea' }],
      onSubmit: run((v) => affiliateRepository.createPayout(a.id, null, v.note), notify, 'Payout created', reload) })])
  }

  const commissionCols = [
    { key: 'pick', label: '', render: (r) => r.status === 'pending' && r.entry_type === 'commission'
      ? <input type="checkbox" aria-label={`Select ${r.payment_reference}`} checked={picked.includes(r.id)} onChange={(e) => setPicked((p) => e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id))} /> : null },
    { key: 'created_at', label: 'Date', render: (r) => formatDate(r.created_at) },
    { key: 'business_name', label: 'Business' },
    { key: 'payment_reference', label: 'Payment', render: (r) => <code style={{ fontSize: 11.5 }}>{r.payment_reference}</code> },
    { key: 'base_amount', label: 'Base', render: (r) => formatNaira(r.base_amount) },
    { key: 'rate_percent', label: 'Rate', render: (r) => formatRate(r.rate_percent) },
    { key: 'amount', label: 'Amount', render: (r) => <strong style={{ color: Number(r.amount) < 0 ? 'var(--red, #b42318)' : navy }}>{formatNaira(r.amount)}</strong> },
    { key: 'status', label: 'Status', render: (r) => <span><StatusPill table={COMMISSION_STATUS} value={r.status} />{r.entry_type === 'clawback' && <Pill label="Clawback" type="red" style={{ marginLeft: 4 }} />}{REASON_LABELS[r.status_reason] && <span style={{ display: 'block', fontSize: 11, color: gray500 }}>{REASON_LABELS[r.status_reason]}</span>}</span> },
  ]
  const referralCols = [
    { key: 'business_name', label: 'Business', render: (r) => <span>{r.business_name}<span style={{ display: 'block', fontSize: 11, color: gray500 }}>{r.business_status} · {r.plan || 'no plan'}</span></span> },
    { key: 'attributed_at', label: 'Attributed', render: (r) => formatDate(r.attributed_at) },
    { key: 'review_status', label: 'Review', render: (r) => <span><StatusPill table={REVIEW} value={r.review_status} />{(r.fraud_flags || []).length > 0 && <span style={{ display: 'block', fontSize: 11, color: 'var(--amber, #b54708)' }}>{r.fraud_flags.join(', ').replace(/_/g, ' ')}</span>}</span> },
    { key: 'actions', label: '', render: (r) => (
      <span style={{ display: 'flex', gap: 6 }}>
        {r.review_status !== 'clear' && <GhostBtn onClick={() => open({ title: 'Clear referral', confirmLabel: 'Clear', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }], onSubmit: run((v) => affiliateRepository.reviewReferral(r.id, 'clear', v.reason), notify, 'Referral cleared', reload) })}>Clear</GhostBtn>}
        {r.review_status !== 'rejected' && <GhostBtn onClick={() => open({ title: 'Reject referral', danger: true, confirmLabel: 'Reject', intro: 'Pending commissions from this business are rejected too. Paid commissions are not changed here; reverse the payment instead.', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }], onSubmit: run((v) => affiliateRepository.reviewReferral(r.id, 'rejected', v.reason), notify, 'Referral rejected', reload) })}>Reject</GhostBtn>}
      </span>
    ) },
  ]
  const payoutCols = payoutColumns({ open, notify, reload })
  const tabs = [['referrals', `Referrals (${(data.referrals || []).length})`], ['commissions', `Commissions (${(data.commissions || []).length})`], ['payouts', `Payouts (${(data.payouts || []).length})`], ['history', 'Codes & history']]

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div><GhostBtn onClick={onBack}><ArrowLeft size={14} /> All affiliates</GhostBtn></div>
      <Card style={{ padding: 18 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start', justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 20, color: navy }}>{a.full_name}</h2>
            <div style={{ fontSize: 13, color: gray600, marginTop: 4 }}>{a.email}{a.phone ? ` · ${a.phone}` : ''}{a.country ? ` · ${a.country}` : ''}</div>
            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              <StatusPill table={AFFILIATE_STATUS} value={a.status} />
              <Pill label={`Rate ${formatRate(a.rate_percent)}${a.commission_rate_override != null ? ' (custom)' : ''}`} type="blue" />
              {a.payout_method && <Pill label={a.payout_details_verified_at ? 'Payout details verified' : 'Payout details unverified'} type={a.payout_details_verified_at ? 'green' : 'amber'} />}
            </div>
            {a.status_reason && <div style={{ fontSize: 12.5, color: gray600, marginTop: 8 }}>Reason: {a.status_reason}</div>}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {actions.map(([label, fn]) => <GhostBtn key={label} onClick={fn}>{label}</GhostBtn>)}
          </div>
        </div>
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, margin: '16px 0 0', fontSize: 13 }}>
          <div><dt style={{ color: gray500 }}>Referral link</dt><dd style={{ margin: 0, wordBreak: 'break-all' }}>{activeCode ? <span>{referralLink(activeCode.code)} <button type="button" aria-label="Copy link" onClick={() => navigator.clipboard?.writeText(referralLink(activeCode.code)).then(() => notify('Link copied'))} style={{ border: 'none', background: 'none', cursor: 'pointer', color: gray500 }}><Copy size={13} /></button></span> : 'No active code'}</dd></div>
          <div><dt style={{ color: gray500 }}>Channels</dt><dd style={{ margin: 0 }}>{(a.promotional_channels || []).map(channelLabel).join(', ') || '—'}</dd></div>
          <div><dt style={{ color: gray500 }}>Audience</dt><dd style={{ margin: 0 }}>{a.audience_description || '—'}{(a.profile_urls || []).length > 0 && <span style={{ display: 'block', wordBreak: 'break-all' }}>{a.profile_urls.join(' · ')}</span>}</dd></div>
          <div><dt style={{ color: gray500 }}>Clicks</dt><dd style={{ margin: 0 }}>{data.click_summary?.total ?? 0} total · {data.click_summary?.last_30_days ?? 0} last 30 days · {data.click_summary?.suspicious ?? 0} suspicious</dd></div>
          <div><dt style={{ color: gray500 }}>Payout method</dt><dd style={{ margin: 0 }}>{a.payout_method ? a.payout_method.replace(/_/g, ' ') : 'Not set'}{a.payout_details?.bank_name ? ` · ${a.payout_details.bank_name}` : ''}{a.payout_details?.account_name ? ` · ${a.payout_details.account_name}` : ''}{a.payout_details?.account_number ? ` · ${a.payout_details.account_number}` : ''}</dd></div>
          <div><dt style={{ color: gray500 }}>Applied</dt><dd style={{ margin: 0 }}>{formatDate(a.applied_at)}{a.approved_at ? ` · approved ${formatDate(a.approved_at)}` : ''}</dd></div>
        </dl>
      </Card>

      <div role="tablist" aria-label="Affiliate records" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: `1px solid ${border}` }}>
        {tabs.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            style={{ border: 'none', background: 'none', padding: '8px 12px', cursor: 'pointer', fontWeight: 700, fontSize: 13, color: tab === key ? navy : gray500, borderBottom: tab === key ? `2px solid ${navy}` : '2px solid transparent' }}>{label}</button>
        ))}
      </div>
      <Card style={{ padding: 16 }}>
        {tab === 'referrals' && <DataTable rows={data.referrals || []} columns={referralCols} pageSize={20} empty={<Empty title="No referrals yet" description="Businesses that register through this affiliate's link appear here." />} />}
        {tab === 'commissions' && (
          <>
            {picked.length > 0 && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
                <span style={{ fontSize: 13 }}>{picked.length} selected</span>
                <TealBtn onClick={() => open({ title: `Approve ${picked.length} commission${picked.length === 1 ? '' : 's'}`, confirmLabel: 'Approve', onSubmit: run(() => affiliateRepository.setCommissionStatus(picked, 'approved'), notify, 'Commissions approved', () => { setPicked([]); reload() }) })}>Approve</TealBtn>
                <GhostBtn onClick={() => open({ title: `Reject ${picked.length} commission${picked.length === 1 ? '' : 's'}`, danger: true, confirmLabel: 'Reject', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }], onSubmit: run((v) => affiliateRepository.setCommissionStatus(picked, 'rejected', v.reason), notify, 'Commissions rejected', () => { setPicked([]); reload() }) })}>Reject</GhostBtn>
              </div>
            )}
            <DataTable rows={data.commissions || []} columns={commissionCols} pageSize={20} empty={<Empty title="No commissions yet" description="Commissions are created by the server when a referred business's plan payment is confirmed." />} />
          </>
        )}
        {tab === 'payouts' && <DataTable rows={data.payouts || []} columns={payoutCols} pageSize={20} empty={<Empty title="No payouts yet" />} />}
        {tab === 'history' && (
          <div style={{ display: 'grid', gap: 16 }}>
            <section><h3 style={{ fontSize: 14, margin: '0 0 6px' }}>Referral codes</h3>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{(data.codes || []).map((c) => <li key={c.id || c.code}><code>{c.code}</code> · {c.is_active ? 'active' : `retired ${formatDate(c.retired_at)}`} · issued {formatDate(c.created_at)}</li>)}</ul></section>
            <section><h3 style={{ fontSize: 14, margin: '0 0 6px' }}>Rate history</h3>
              {(data.rate_history || []).length === 0 ? <p style={{ fontSize: 13, color: gray500, margin: 0 }}>Uses the programme default; never changed.</p>
                : <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{data.rate_history.map((h) => <li key={h.id}>{formatDate(h.created_at)}: {h.previous_rate == null ? 'default' : formatRate(h.previous_rate)} → {h.new_rate == null ? 'default' : formatRate(h.new_rate)} · {h.reason}</li>)}</ul>}</section>
            <section><h3 style={{ fontSize: 14, margin: '0 0 6px' }}>Activity</h3>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: gray600 }}>{(data.events || []).slice(0, 60).map((e) => <li key={e.id}>{new Date(e.created_at).toLocaleString('en-NG')} · {e.actor_role} · {e.action}</li>)}</ul></section>
          </div>
        )}
      </Card>
      <ActionDialog open={!!dialog} {...(dialog || {})} onClose={() => setDialog(null)} />
    </div>
  )
}

function payoutColumns({ open, notify, reload, withAffiliate = false }) {
  return [
    ...(withAffiliate ? [{ key: 'affiliate_name', label: 'Affiliate' }] : []),
    { key: 'created_at', label: 'Created', render: (r) => formatDate(r.created_at) },
    { key: 'amount', label: 'Amount', render: (r) => <strong>{formatNaira(r.amount)}</strong> },
    { key: 'status', label: 'Status', render: (r) => <StatusPill table={PAYOUT_STATUS} value={r.status} /> },
    { key: 'reference', label: 'Reference', render: (r) => r.payment_reference || '—' },
    { key: 'actions', label: '', render: (r) => (
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {r.status === 'pending_approval' && <GhostBtn onClick={() => open({ title: 'Approve payout', confirmLabel: 'Approve', intro: `Approve ${formatNaira(r.amount)} for payment. When dual approval is on, the approver must be someone other than the creator.`, onSubmit: run(() => affiliateRepository.approvePayout(r.id), notify, 'Payout approved', reload) })}>Approve</GhostBtn>}
        {r.status === 'approved' && <GhostBtn onClick={() => open({ title: 'Mark payout paid', confirmLabel: 'Mark paid', intro: `Record that ${formatNaira(r.amount)} was sent. This cannot be undone and marks every commission in the payout as paid.`,
          fields: [
            { name: 'method', label: 'Method', type: 'select', required: true, options: [{ value: 'bank_transfer', label: 'Bank transfer' }, { value: 'mobile_money', label: 'Mobile money' }, { value: 'other', label: 'Other' }], initial: 'bank_transfer' },
            { name: 'reference', label: 'Transfer reference', required: true, minLength: 3 },
            { name: 'paidOn', label: 'Date sent', type: 'date', required: true, initial: today() },
            { name: 'note', label: 'Note (optional)', type: 'textarea' },
          ],
          onSubmit: run((v) => affiliateRepository.markPayoutPaid(r.id, v), notify, 'Payout marked paid', reload) })}>Mark paid</GhostBtn>}
        {['pending_approval', 'approved'].includes(r.status) && <GhostBtn onClick={() => open({ title: 'Cancel payout', danger: true, confirmLabel: 'Cancel payout', intro: 'Its commissions return to approved and unpaid.', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }], onSubmit: run((v) => affiliateRepository.cancelPayout(r.id, v.reason), notify, 'Payout cancelled', reload) })}>Cancel</GhostBtn>}
      </span>
    ) },
  ]
}

// ── Commissions report and payouts across all affiliates ─────────────────────────────────────────────────────────
function CommissionsReport({ notify }) {
  const [status, setStatus] = useState('pending')
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState({ from: '', to: '', search: '' })
  const [picked, setPicked] = useState([])
  const [dialog, setDialog] = useState(null)
  const { data, error, loading, reload } = useLoad(() => affiliateRepository.commissions({ status, ...filters }), [status, filters])
  useEffect(() => { setPicked([]) }, [status, filters])
  const rows = data?.rows || []
  const totals = data?.totals || {}
  const open = setDialog
  const columns = [
    { key: 'pick', label: '', render: (r) => r.status === 'pending' && r.entry_type === 'commission'
      ? <input type="checkbox" aria-label={`Select ${r.payment_reference}`} checked={picked.includes(r.id)} onChange={(e) => setPicked((p) => e.target.checked ? [...p, r.id] : p.filter((x) => x !== r.id))} /> : null },
    { key: 'created_at', label: 'Date', render: (r) => formatDate(r.created_at) },
    { key: 'affiliate_name', label: 'Affiliate' },
    { key: 'business_name', label: 'Business' },
    { key: 'payment_reference', label: 'Payment', render: (r) => <code style={{ fontSize: 11.5 }}>{r.payment_reference}</code> },
    { key: 'payment_method', label: 'Paid by', render: (r) => r.payment_method || '—' },
    { key: 'base_amount', label: 'Base', render: (r) => formatNaira(r.base_amount) },
    { key: 'rate_percent', label: 'Rate', render: (r) => formatRate(r.rate_percent) },
    { key: 'amount', label: 'Commission', render: (r) => <strong style={{ color: Number(r.amount) < 0 ? 'var(--red, #b42318)' : navy }}>{formatNaira(r.amount)}</strong> },
    { key: 'status', label: 'Status', render: (r) => <span><StatusPill table={COMMISSION_STATUS} value={r.status} />{r.entry_type === 'clawback' && <Pill label="Clawback" type="red" style={{ marginLeft: 4 }} />}{r.attribution_review === 'flagged' && <span style={{ display: 'block', fontSize: 11, color: 'var(--amber, #b54708)' }}>Referral flagged</span>}</span> },
  ]
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <StatCard icon={<AlertTriangle />} label="Pending review" value={formatNaira(totals.pending)} />
        <StatCard icon={<CheckCircle2 />} label="Approved, unpaid" value={formatNaira(totals.approved_unpaid)} />
        <StatCard icon={<Wallet />} label="Paid out" value={formatNaira(totals.paid)} />
        <StatCard icon={<RefreshCw />} label="Rejected / reversed" value={formatNaira(Number(totals.rejected || 0) + Number(totals.reversed || 0))} />
      </div>
      <Card style={{ padding: 16 }}>
        <form onSubmit={(e) => { e.preventDefault(); setFilters((f) => ({ ...f, search: search.trim() })) }} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
          <Select label="Status" id="com-status" value={status} onChange={setStatus} options={COMMISSION_OPTIONS} placeholder="All" style={{ minWidth: 150 }} />
          <Input label="From" id="com-from" type="date" value={filters.from} onChange={(v) => setFilters((f) => ({ ...f, from: v }))} />
          <Input label="To" id="com-to" type="date" value={filters.to} onChange={(v) => setFilters((f) => ({ ...f, to: v }))} />
          <Input label="Search" id="com-search" value={search} onChange={setSearch} placeholder="Payment ref, business or affiliate" style={{ flex: '1 1 220px' }} />
          <TealBtn type="submit">Search</TealBtn>
        </form>
        {picked.length > 0 && (
          <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center' }}>
            <span style={{ fontSize: 13 }}>{picked.length} selected</span>
            <TealBtn onClick={() => open({ title: `Approve ${picked.length} commission${picked.length === 1 ? '' : 's'}`, confirmLabel: 'Approve', onSubmit: run(() => affiliateRepository.setCommissionStatus(picked, 'approved'), notify, 'Commissions approved', reload) })}>Approve</TealBtn>
            <GhostBtn onClick={() => open({ title: `Reject ${picked.length} commission${picked.length === 1 ? '' : 's'}`, danger: true, confirmLabel: 'Reject', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }], onSubmit: run((v) => affiliateRepository.setCommissionStatus(picked, 'rejected', v.reason), notify, 'Commissions rejected', reload) })}>Reject</GhostBtn>
          </div>
        )}
        {loading ? <Loading text="Loading commissions…" /> : error ? <ErrorState message={error} onRetry={reload} />
          : <DataTable rows={rows} columns={columns} pageSize={25} empty={<Empty title="No commissions match" description="Commissions appear when a referred business's payment is confirmed." />} />}
      </Card>
      <Card style={{ padding: 16 }}>
        <h3 style={{ margin: '0 0 10px', fontSize: 15, color: navy }}>Payouts</h3>
        {loading ? <Loading text="Loading payouts…" /> : <DataTable rows={data?.payouts || []} columns={payoutColumns({ open, notify, reload, withAffiliate: true })} pageSize={15} empty={<Empty title="No payouts yet" description="Create a payout from an affiliate's page once commissions are approved." />} />}
      </Card>
      <ActionDialog open={!!dialog} {...(dialog || {})} onClose={() => setDialog(null)} />
    </div>
  )
}

// ── Programme settings ───────────────────────────────────────────────────────────────────────────────────────────
const SETTING_FIELDS = [
  ['default_rate_percent', 'Default commission rate (%)', 'number'],
  ['attribution_window_days', 'Attribution window (days)', 'number'],
  ['attribution_model', 'Attribution model', 'select', [{ value: 'first_click', label: 'First click (earliest valid visit wins)' }, { value: 'last_click', label: 'Last click (latest valid visit wins)' }]],
  ['commission_duration_months', 'Commission duration (months after sign-up, 0 = no limit)', 'number'],
  ['min_payout_amount', 'Minimum payout (₦)', 'number'],
  ['payout_schedule', 'Payout schedule', 'select', ['weekly', 'biweekly', 'monthly', 'manual'].map((v) => ({ value: v, label: v }))],
  ['suspicious_clicks_per_hour', 'Clicks per hour from one visitor before flagging', 'number'],
]
function ProgrammeSettings({ notify }) {
  const { data, error, loading, reload } = useLoad(() => affiliateRepository.settings(), [])
  const [form, setForm] = useState(null)
  const [dialog, setDialog] = useState(null)
  useEffect(() => { if (data?.settings) setForm({ ...data.settings }) }, [data])
  if (loading && !form) return <Loading text="Loading settings…" />
  if (error) return <ErrorState message={error} onRetry={reload} />
  if (!form) return <Empty title="Settings unavailable" />
  const s = data.settings
  const changed = {}
  for (const [k, , type] of SETTING_FIELDS) if (String(form[k]) !== String(s[k])) changed[k] = type === 'number' ? Number(form[k]) : form[k]
  if (Boolean(form.require_dual_payout_approval) !== Boolean(s.require_dual_payout_approval)) changed.require_dual_payout_approval = Boolean(form.require_dual_payout_approval)
  const methods = form.eligible_payment_methods || []
  if ([...methods].sort().join() !== [...(s.eligible_payment_methods || [])].sort().join()) changed.eligible_payment_methods = methods
  const toggleMethod = (m) => setForm((f) => ({ ...f, eligible_payment_methods: methods.includes(m) ? methods.filter((x) => x !== m) : [...methods, m] }))
  return (
    <Card style={{ padding: 18, maxWidth: 760 }}>
      <p style={{ marginTop: 0, fontSize: 13, color: gray600 }}>Changes apply to new referrals and new commissions only. Existing commissions keep the rate they were created with.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
        {SETTING_FIELDS.map(([k, label, type, options]) => type === 'select'
          ? <Select key={k} id={`set-${k}`} label={label} value={form[k]} options={options} onChange={(v) => setForm((f) => ({ ...f, [k]: v }))} />
          : <Input key={k} id={`set-${k}`} label={label} type="number" value={String(form[k] ?? '')} onChange={(v) => setForm((f) => ({ ...f, [k]: v }))} />)}
      </div>
      <fieldset style={{ border: `1px solid ${border}`, borderRadius: 10, padding: 12, marginTop: 14 }}>
        <legend style={{ fontSize: 13, fontWeight: 700 }}>Payments that earn commission</legend>
        {[['paystack', 'Online card / transfer (Paystack)'], ['wallet', 'CareHub wallet'], ['manual', 'Confirmed manual bank transfer']].map(([m, label]) => (
          <label key={m} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 6 }}><input type="checkbox" checked={methods.includes(m)} onChange={() => toggleMethod(m)} /> {label}</label>
        ))}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 12 }}>
          <input type="checkbox" checked={!!form.require_dual_payout_approval} onChange={(e) => setForm((f) => ({ ...f, require_dual_payout_approval: e.target.checked }))} />
          Require a second administrator to approve each payout
        </label>
      </fieldset>
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <TealBtn disabled={Object.keys(changed).length === 0} onClick={() => setDialog({ title: 'Save programme settings', confirmLabel: 'Save',
          intro: `Changing: ${Object.keys(changed).join(', ').replace(/_/g, ' ')}.`,
          fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, minLength: 3 }],
          onSubmit: run((v) => affiliateRepository.updateSettings(changed, v.reason), notify, 'Settings saved', reload) })}>Save changes</TealBtn>
        <GhostBtn disabled={Object.keys(changed).length === 0} onClick={() => setForm({ ...s })}>Discard</GhostBtn>
      </div>
      {(data.rate_history || []).length > 0 && (
        <section style={{ marginTop: 18 }}><h3 style={{ fontSize: 14, margin: '0 0 6px' }}>Default rate history</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{data.rate_history.map((h) => <li key={h.id}>{formatDate(h.created_at)}: {formatRate(h.previous_rate)} → {formatRate(h.new_rate)} · {h.reason}</li>)}</ul></section>
      )}
      <ActionDialog open={!!dialog} {...(dialog || {})} onClose={() => setDialog(null)} />
    </Card>
  )
}

// ── Reconciliation ───────────────────────────────────────────────────────────────────────────────────────────────
const RECON_LABELS = {
  missing_commission: 'Eligible payment with no commission',
  wrong_base: 'Commission base differs from the payment',
  both_programmes: 'Paid by both the agent and affiliate programmes',
}
function Reconcile() {
  const [state, setState] = useState({ rows: null, error: '', loading: false })
  async function check() {
    setState({ rows: null, error: '', loading: true })
    try { const rows = await affiliateRepository.reconcile(); setState({ rows: Array.isArray(rows) ? rows : [], error: '', loading: false }) } catch (e) { setState({ rows: null, error: readableError(e), loading: false }) }
  }
  return (
    <Card style={{ padding: 18 }}>
      <p style={{ marginTop: 0, fontSize: 13, color: gray600 }}>Compares confirmed plan payments with the affiliate ledger. Nothing is changed; each finding needs a person to look at it.</p>
      <TealBtn onClick={check} disabled={state.loading}>{state.loading ? 'Checking…' : 'Run check'}</TealBtn>
      <div style={{ marginTop: 14 }}>
        {state.error && <ErrorState message={state.error} onRetry={check} />}
        {state.rows && (state.rows.length === 0
          ? <Empty title="Everything matches" description="Every eligible payment has exactly one commission with the right base." />
          : <DataTable rows={state.rows.map((r, i) => ({ ...r, id: `${r.kind}-${r.payment_id}-${i}` }))} pageSize={25}
              columns={[{ key: 'kind', label: 'Finding', render: (r) => RECON_LABELS[r.kind] || r.kind }, { key: 'payment_id', label: 'Payment', render: (r) => <code style={{ fontSize: 11 }}>{r.payment_id}</code> }, { key: 'detail', label: 'Detail' }]} />)}
      </div>
    </Card>
  )
}

// ── Panel shell ──────────────────────────────────────────────────────────────────────────────────────────────────
export default function AffiliatesAdmin() {
  const [section, setSection] = useState('affiliates')
  const [openId, setOpenId] = useState(null)
  const { msg, type, show } = useToast()
  const notify = useCallback((m, o) => show(m, o), [show])
  const sections = useMemo(() => [['affiliates', 'Affiliates', Users], ['commissions', 'Commissions & payouts', Wallet], ['settings', 'Settings', null], ['reconcile', 'Reconciliation', null]], [])
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div>
        <h1 style={{ margin: 0, fontSize: 22, color: navy }}>Affiliate programme</h1>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: gray600 }}>Independent promoters paid a commission on the plan payments of businesses they refer. Separate from the territory referral-agent programme.</p>
      </div>
      <nav aria-label="Affiliate programme sections" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {sections.map(([key, label]) => (
          <button key={key} type="button" aria-current={section === key ? 'page' : undefined} onClick={() => { setSection(key); setOpenId(null) }}
            style={{ border: `1px solid ${section === key ? navy : border}`, background: section === key ? navy : '#fff', color: section === key ? '#fff' : navy, borderRadius: 9999, padding: '6px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>{label}</button>
        ))}
      </nav>
      {section === 'affiliates' && (openId ? <AffiliateDetail id={openId} onBack={() => setOpenId(null)} notify={notify} /> : <AffiliateList onOpen={setOpenId} />)}
      {section === 'commissions' && <CommissionsReport notify={notify} />}
      {section === 'settings' && <ProgrammeSettings notify={notify} />}
      {section === 'reconcile' && <Reconcile />}
      <Toast msg={msg} type={type} />
    </div>
  )
}
