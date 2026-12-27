import { useMemo, useState } from 'react'
import { Search, Truck, X, Upload, Download, Plus, AlertTriangle, Pencil, Phone, Mail, MapPin, User, Users, Wallet } from 'lucide-react'
import { Card, Modal, Empty, ErrorState, Loading, Pill, Input, Textarea, GhostBtn, TealBtn } from '../../components/ui'
import RecordPaymentForm from '../../components/payments/RecordPaymentForm'
import PaymentHistory from '../../components/payments/PaymentHistory'
import ExportFormatModal from '../../components/ExportFormatModal'
import { useSupplierAccounts, useSupplierActivity, useRecordSupplierPayment, useSuppliers, useUpdateSupplier } from '../../hooks/queries'
import { paymentErrorMessage } from '../../lib/dbErrors'
import { auditedExport, exportColumns } from '../../lib/auditedExport'
import { fmt, fmtDate } from '../../lib/utils'
import { theme } from '../../styles/theme'
import { repaymentMethods } from '../pos/paymentMethods'
import { usePayoutMethods } from '../pos/usePaymentMethods'
import { PurchasePaymentModal, Figure, purchaseStatus, SUPPLIER_METHODS } from './SupplierPayments'
import PurchaseDetailModal from './PurchaseDetail'
import DebtPaymentModal from '../debts/components/DebtPaymentModal'
import DebtImportModal from '../debts/components/DebtImportModal'
import AccountPaymentForm from '../debts/components/AccountPaymentForm'
import { transactionLines } from '../debts/accountPayments'
import { debtRepository } from '../debts/repositories'
import { matchSupplier, supplierKey } from './suppliers'
import { toAccount, accountTotals, filterAccounts, ACCOUNT_SORTS, groupSupplierPayments, SUPPLIER_EXPORT_COLUMNS } from './supplierAccounts'
import { mergeSuppliers, SUPPLIER_CONTACT_EXPORT_COLUMNS, supplierFormChanges, validateSupplierForm } from './supplierDirectory'
import SupplierImportModal from './components/SupplierImportModal'
import { purchaseRepository } from './repositories'

const { navy, gray400, gray500, gray600, gray100, border, danger, success, tealDeep, warning, warningBg } = theme

// Purchases › Supplier summary: every supplier's account (what it supplied, what was paid, what is still owed) built
// from the existing purchases plus supply records (amounts owed without products), with supply and payment history,
// one payment on the account (applied oldest first), import and export. Suppliers with a record in the supplier list
// (carehub_20270119) also show their contact details, and suppliers added to the list before any purchase show with
// nothing supplied yet (docs/architecture/Supplier-Directory.md). Product quantities and prices stay in the
// Purchase entry; nothing here needs them. Docs: docs/architecture/Debt-Accounts-and-POS-Stock-Limits.md §3.
export default function SupplierAccounts({ brand, role, perms, staffName, showToast, onPaid }) {
  const accountsQuery = useSupplierAccounts(brand?.id)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('owed')
  const [owingOnly, setOwingOnly] = useState(false)
  const [selectedKey, setSelectedKey] = useState(null)
  const [showImport, setShowImport] = useState(null) // null | 'choose' | 'list' | 'balances'
  const [editing, setEditing] = useState(null) // { record, name } | null: add or edit a supplier's details
  const [showExport, setShowExport] = useState(false)
  const [addingFor, setAddingFor] = useState(null) // '' = choose a supplier; a name = that supplier
  const available = accountsQuery.data?.available !== false
  const directoryQuery = useSuppliers(brand?.id)
  const directory = directoryQuery.data?.rows || []
  const listAvailable = directoryQuery.data?.available === true
  const plainAccounts = useMemo(() => (accountsQuery.data?.rows || []).map(toAccount), [accountsQuery.data])
  const accounts = useMemo(() => mergeSuppliers(plainAccounts, directory), [plainAccounts, directory])
  const rows = useMemo(() => filterAccounts(accounts, { query, sort, owingOnly }), [accounts, query, sort, owingOnly])
  const totals = accountTotals(rows)
  const canExport = role === 'Owner' || !!perms?.canExportReports
  const selected = selectedKey != null ? accounts.find((a) => a.key === selectedKey) : null

  async function exportShown(format) {
    return auditedExport({
      format, rows,
      columns: exportColumns(listAvailable ? [SUPPLIER_EXPORT_COLUMNS[0], ...SUPPLIER_CONTACT_EXPORT_COLUMNS, ...SUPPLIER_EXPORT_COLUMNS.slice(1)] : SUPPLIER_EXPORT_COLUMNS, ['supplied', 'paid', 'balance']),
      sheetName: 'Supplier accounts', fileBase: 'CareHub_Supplier_Accounts', businessId: brand.id, exportType: 'supplier_accounts',
      noun: 'supplier', showToast, logTag: '[suppliers]',
      filters: { search_applied: !!query.trim(), owing_only: owingOnly, sort, suppliers: rows.length },
    })
  }

  if (accountsQuery.isLoading || directoryQuery.isLoading) return <Loading text='Loading suppliers…' />
  if (accountsQuery.isError) return <ErrorState message="We couldn't load your supplier accounts." onRetry={() => accountsQuery.refetch()} />

  const toolbar = (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {listAvailable && <GhostBtn onClick={() => setEditing({ record: null, name: '' })} style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Plus size={14} aria-hidden='true' /> Add supplier</GhostBtn>}
      {available && <GhostBtn onClick={() => setAddingFor('')} style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Plus size={14} aria-hidden='true' /> Supply record</GhostBtn>}
      {(available || listAvailable) && <GhostBtn onClick={() => setShowImport(listAvailable && available ? 'choose' : listAvailable ? 'list' : 'balances')} style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Upload size={14} aria-hidden='true' /> Import</GhostBtn>}
      {canExport && accounts.length > 0 && <GhostBtn onClick={() => setShowExport(true)} style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Download size={14} aria-hidden='true' /> Export</GhostBtn>}
    </div>
  )

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ fontSize: 12.5, color: gray600, maxWidth: 620, lineHeight: 1.5 }}>
          Each supplier's contact details and account: everything supplied (purchases and supply records), what you have paid and what you still owe.
          Product quantities and prices stay in the purchase entries.
        </div>
        {toolbar}
      </div>
      {directoryQuery.isError && (
        <div role='alert' style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '10px 12px', marginBottom: 12, borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, fontSize: 12.5, color: navy }}>
          <AlertTriangle size={15} color={warning} aria-hidden='true' />
          <span style={{ flex: 1, minWidth: 200 }}>Contact details could not be loaded. Balances and payments below are complete.</span>
          <GhostBtn onClick={() => directoryQuery.refetch()} style={{ padding: '6px 12px' }}>Retry</GhostBtn>
        </div>
      )}
      {!available && (
        <div role='status' style={{ fontSize: 12.5, color: gray600, marginBottom: 12 }}>
          Supply records, account payments and import become available once the latest database update is applied. Totals below are from purchases.
        </div>
      )}

      {accounts.length === 0 ? (
        <Empty icon={<Truck size={40} />} message={listAvailable ? 'No suppliers yet. Add a supplier, import your supplier list, or record a purchase.' : 'No suppliers yet. Record a purchase, add a supply record or import your supplier balances.'}
          action={listAvailable ? 'Import supplier list' : undefined} onAction={listAvailable ? () => setShowImport('list') : undefined} />
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: 10, marginBottom: 14 }}>
            <Figure label='Total supplied / owed' value={fmt(totals.supplied)} />
            <Figure label='Paid' value={fmt(totals.paid)} color={success} />
            <Figure label='Outstanding' value={fmt(totals.balance)} color={totals.balance > 0 ? danger : success} />
          </div>
          {totals.mismatches > 0 && (
            <div role='status' style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px', marginBottom: 12, borderRadius: theme.radius.md, background: warningBg, border: `1px solid ${warning}`, fontSize: 12.5, color: navy }}>
              <AlertTriangle size={15} color={warning} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden='true' />
              <span>{totals.mismatches} item{totals.mismatches === 1 ? '' : 's'} on these accounts {totals.mismatches === 1 ? 'has' : 'have'} a balance that is not its amount less what was paid. Open the supplier to check.</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <div style={{ flex: '1 1 220px', display: 'flex', alignItems: 'center', gap: 8, background: 'white', border: `1px solid ${border}`, borderRadius: theme.radius.md, padding: '0 12px' }}>
              <Search size={15} color={gray400} aria-hidden='true' />
              <input type='search' value={query} onChange={(e) => setQuery(e.target.value)} placeholder={listAvailable ? 'Search name, phone, email or contact' : 'Search suppliers'} aria-label='Search suppliers'
                style={{ flex: 1, border: 'none', outline: 'none', padding: '10px 0', fontSize: 13, background: 'transparent', color: navy, minWidth: 0 }} />
              {query && <button type='button' onClick={() => setQuery('')} aria-label='Clear search' style={{ background: 'none', border: 'none', cursor: 'pointer', color: gray500, display: 'flex', minWidth: 32, minHeight: 32, alignItems: 'center', justifyContent: 'center' }}><X size={15} /></button>}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: gray600, fontWeight: 700 }}>
              Sort
              <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ padding: '9px 10px', borderRadius: theme.radius.md, border: `1px solid ${border}`, fontSize: 13, background: 'white', color: navy }}>
                {Object.entries(ACCOUNT_SORTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: gray600, cursor: 'pointer' }}>
              <input type='checkbox' checked={owingOnly} onChange={(e) => setOwingOnly(e.target.checked)} style={{ accentColor: tealDeep }} /> Owed only
            </label>
          </div>
          <div role='status' aria-live='polite' style={{ fontSize: 13, color: gray600, marginBottom: 10 }}>
            <strong>{rows.length}</strong> supplier{rows.length === 1 ? '' : 's'} · <strong style={{ color: totals.balance > 0 ? danger : success }}>{fmt(totals.balance)}</strong> owed
          </div>
          {rows.length === 0 ? (
            <Empty icon={<Search size={40} />} cause='filtered' title='No suppliers match' action='Clear search' onAction={() => { setQuery(''); setOwingOnly(false) }} />
          ) : (
            <Card>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: `1px solid ${border}` }}>
                      {['Supplier', 'Supplied / owed', 'Paid', 'Outstanding', 'Items', ''].map((h, i) => (
                        <th key={h || 'actions'} scope='col' style={{ padding: 12, textAlign: i >= 1 && i <= 3 ? 'right' : 'left', fontSize: 10, fontWeight: 700, color: gray400, textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{h || <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0,0,0,0)' }}>Actions</span>}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((a) => (
                      <tr key={a.key} style={{ borderBottom: `1px solid ${gray100}` }}>
                        <td style={{ padding: 12, fontSize: 13, color: navy }}>
                          <div style={{ fontWeight: 700 }}>{a.name}</div>
                          {(a.phone || a.contactPerson) && <div style={{ fontSize: 11.5, color: gray600 }}>{[a.contactPerson, a.phone].filter(Boolean).join(' · ')}</div>}
                          {a.lastPayment && <div style={{ fontSize: 11.5, color: gray500 }}>Last paid {fmtDate(a.lastPayment)}</div>}
                          {a.lastSupply ? <div style={{ fontSize: 11.5, color: gray500 }}>Last supply {fmtDate(a.lastSupply)}</div>
                            : !a.purchases && !a.supplies && <div style={{ fontSize: 11.5, color: gray500 }}>Nothing supplied yet</div>}
                        </td>
                        <td style={{ padding: 12, fontSize: 13, color: navy, textAlign: 'right', whiteSpace: 'nowrap' }}>{fmt(a.supplied)}</td>
                        <td style={{ padding: 12, fontSize: 13, color: success, textAlign: 'right', whiteSpace: 'nowrap' }}>{fmt(a.paid)}</td>
                        <td style={{ padding: 12, fontSize: 13, fontWeight: 900, color: a.balance > 0 ? danger : success, textAlign: 'right', whiteSpace: 'nowrap' }}>{fmt(a.balance)}</td>
                        <td style={{ padding: 12, fontSize: 12, color: gray600, whiteSpace: 'nowrap' }}>
                          {a.purchases} purchase{a.purchases === 1 ? '' : 's'}{a.supplies ? ` · ${a.supplies} supply record${a.supplies === 1 ? '' : 's'}` : ''}{a.open ? ` · ${a.open} open` : ''}
                        </td>
                        <td style={{ padding: 12 }}>
                          <button type='button' onClick={() => setSelectedKey(a.key)} aria-label={`Open ${a.name}'s account`}
                            style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: `1px solid ${border}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', minHeight: 32 }}>
                            {a.balance > 0 ? 'View & pay' : 'View'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      {selected && (
        <SupplierAccountModal brand={brand} account={selected} available={available} staffName={staffName} showToast={showToast}
          onPaid={onPaid} onAddSupply={() => setAddingFor(selected.name)} onClose={() => setSelectedKey(null)}
          canReverse={role === 'Owner' || !!perms?.canEditPurchases}
          onEditDetails={listAvailable ? () => { setEditing({ record: selected.record, name: selected.name, reopenKey: selected.key }); setSelectedKey(null) } : null} />
      )}
      {addingFor != null && (
        <SupplyRecordModal brand={brand} accounts={accounts} supplier={addingFor} showToast={showToast}
          onSaved={() => { accountsQuery.refetch(); onPaid?.() }} onClose={() => setAddingFor(null)} />
      )}
      {showImport === 'choose' && <ImportChoiceModal onChoose={setShowImport} onClose={() => setShowImport(null)} />}
      {showImport === 'list' && <SupplierImportModal brand={brand} directory={directory} accounts={plainAccounts} onClose={() => setShowImport(null)} onDone={() => directoryQuery.refetch()} />}
      {showImport === 'balances' && <DebtImportModal brand={brand} direction='we_owe' title='Import supplier balances from Excel / CSV' onClose={() => setShowImport(null)} onDone={() => { accountsQuery.refetch(); onPaid?.() }} />}
      {editing && (
        <SupplierFormModal brand={brand} record={editing.record} initialName={editing.name} showToast={showToast}
          onSaved={() => directoryQuery.refetch()} onClose={() => { const k = editing.reopenKey; setEditing(null); if (k != null) setSelectedKey(k) }} />
      )}
      {showExport && (
        <ExportFormatModal show onClose={() => setShowExport(false)} onExport={exportShown} title='Export suppliers' name='supplier-export-format'
          description={`Exports the ${rows.length} supplier${rows.length === 1 ? '' : 's'} on screen: ${listAvailable ? 'contact details, ' : ''}supplied, paid and outstanding for each. Supply values are cost data, so the export is recorded in the audit log.`} />
      )}
    </div>
  )
}

// The item an account's supply row opens or pays, in the shape each dialog takes.
const asPurchase = (s) => ({ id: s.id, supplier_name: s.party_name, product_name: s.description, total_cost: s.amount, amount_paid: s.paid, balance: s.balance, supply_date: s.date, created_at: s.created_at, status: s.status, due_date: s.due_date })
const asDebt = (s) => ({ id: s.id, party_name: s.party_name, direction: 'we_owe', source: 'manual', amount: s.amount, amount_paid: s.paid, balance: s.balance, description: s.description, created_at: s.created_at, due_date: s.due_date, status: s.status })

// One supplier's account: figures, one payment on the account, every supply (purchases and supply records, each
// payable on its own) and every payment.
function SupplierAccountModal({ brand, account, available, staffName, showToast, onPaid, onAddSupply, onEditDetails, onClose, canReverse = false }) {
  const activity = useSupplierActivity(brand?.id, account.key)
  const recordPayment = useRecordSupplierPayment(brand?.id)
  const [view, setView] = useState('supplies')
  const [paying, setPaying] = useState(null) // { kind, item } | { kind: 'chosen' }
  const [viewing, setViewing] = useState(null)
  const [expanded, setExpanded] = useState(null)
  const ownMethods = usePayoutMethods(account.balance > 0 && available ? brand?.id : null)
  const supplies = activity.data?.supplies || []
  // A payment shared over several items shows as one line: over the items chosen (Pay chosen items), or oldest first
  // (the account payment). Its reference, when one was given, is shown with the note.
  const payments = useMemo(() => groupSupplierPayments(activity.data?.payments || []).map((p) => {
    const note = [p.reference, p.note].filter(Boolean).join(' · ')
    return p.parts
      ? { ...p, note: `${note ? note + ' · ' : ''}one payment applied to ${p.parts.length} ${p.chosen_items ? 'chosen items' : 'items, oldest first'}` }
      : { ...p, note }
  }), [activity.data])
  // What can take a payment over chosen items: purchases, and supply records once the update is in.
  const openItems = supplies.filter((s) => Number(s.balance) > 0 && (s.kind === 'purchase' || available))
    .sort((a, b) => String(a.date || a.created_at).localeCompare(String(b.date || b.created_at)))
    .map((s) => ({ id: s.id, kind: s.kind, label: s.kind === 'purchase' ? s.description : `${s.description} (supply record)`, date: s.date || s.created_at, balance: s.balance }))

  async function payAccount({ amount, method, paidOn, note }) {
    try {
      const r = await recordPayment.mutateAsync({ supplierKey: account.key, amount, method, paidOn, note, staffName: staffName || null })
      const n = (r?.allocations || []).length
      console.info('[suppliers] account payment recorded', { supplier: account.key, amount, items: n, balance: r?.balance })
      showToast(Number(r?.balance) > 0
        ? `${fmt(amount)} paid to ${account.name}, applied to ${n} item${n === 1 ? '' : 's'}. ${fmt(r.balance)} still owed.`
        : `${account.name} is now fully paid.`, { type: 'success' })
      onPaid?.(r)
    } catch (e) {
      console.error('[suppliers] account payment failed:', e)
      throw new Error(paymentErrorMessage(e))
    }
  }

  // One dialog at a time (each traps focus): a payment or a purchase replaces this one, and closing it comes back.
  if (paying?.kind === 'chosen') {
    return (
      <AccountPaymentForm brandId={brand?.id} direction='payable' partyKey={account.key} partyName={account.name} open={openItems}
        onClose={() => setPaying(null)}
        onPaid={(r) => {
          const n = r?.allocations?.length || 0
          console.info('[suppliers] chosen-items payment recorded', { supplier: account.key, amount: r?.amount, items: n, replayed: !!r?.replayed })
          showToast(`${r?.replayed ? 'Already recorded' : 'Payment recorded'}: ${fmt(r?.amount)} to ${account.name} over ${n} item${n === 1 ? '' : 's'}.`, { type: 'success' })
          setPaying(null)
          onPaid?.(r)
        }} />
    )
  }
  if (paying?.kind === 'purchase') {
    return <PurchasePaymentModal brand={brand} purchase={asPurchase(paying.item)} staffName={staffName} showToast={showToast} onPaid={onPaid} onClose={() => setPaying(null)}
      canReverse={canReverse} />
  }
  if (paying?.kind === 'supply') {
    return <DebtPaymentModal brand={brand} debt={asDebt(paying.item)} staffName={staffName} showToast={showToast} onPaid={onPaid} onClose={() => setPaying(null)} />
  }
  if (viewing) {
    return <PurchaseDetailModal brand={brand} purchase={asPurchase(viewing)} onClose={() => setViewing(null)} onPay={() => { const v = viewing; setViewing(null); setPaying({ kind: 'purchase', item: v }) }} />
  }

  return (
    <Modal show onClose={onClose} title={account.name} wide>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <ContactDetails account={account} onEdit={onEditDetails} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          <Figure label='Supplied / owed' value={fmt(account.supplied)} />
          <Figure label='Paid' value={fmt(account.paid)} color={success} />
          <Figure label='Outstanding' value={fmt(account.balance)} color={account.balance > 0 ? danger : success} />
        </div>

        {account.balance > 0 && available && (
          <section aria-label='Pay this supplier' style={{ padding: 12, border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
            <div style={{ fontWeight: 800, fontSize: 13, color: navy, marginBottom: 4 }}>Record payment</div>
            <div style={{ fontSize: 12, color: gray500, marginBottom: 10 }}>Applied to the oldest unpaid items first. Each item keeps its own record of what was paid on it.</div>
            <RecordPaymentForm idPrefix='supplier-account' balance={account.balance} methods={repaymentMethods(SUPPLIER_METHODS, ownMethods)} defaultMethod='Transfer'
              showDate showNote submitLabel='Record payment' onSubmit={payAccount} />
            {openItems.length > 1 && (
              <div style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${border}`, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: gray500, flex: '1 1 220px' }}>Or choose which purchases this payment covers, with a reference.</span>
                <GhostBtn onClick={() => setPaying({ kind: 'chosen' })} disabled={activity.isLoading} style={{ padding: '6px 12px' }}>Pay chosen items</GhostBtn>
              </div>
            )}
          </section>
        )}

        <div role='tablist' aria-label='Supplier history' style={{ display: 'flex', gap: 20, borderBottom: `1px solid ${border}` }}>
          {[['supplies', `Supply history (${supplies.length})`], ['payments', `Payment history (${(activity.data?.payments || []).length})`]].map(([v, label]) => (
            <button key={v} type='button' role='tab' aria-selected={view === v} onClick={() => setView(v)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '8px 2px', marginBottom: -1, fontSize: 13, fontWeight: view === v ? 800 : 600, color: view === v ? tealDeep : gray600, borderBottom: view === v ? `2px solid ${tealDeep}` : '2px solid transparent' }}>
              {label}
            </button>
          ))}
        </div>

        {activity.isLoading ? <Loading text='Loading the account…' /> : activity.isError ? (
          <ErrorState message="We couldn't load this supplier's history." onRetry={() => activity.refetch()} />
        ) : view === 'supplies' ? (
          <section aria-label='Supply history'>
            {available && <div style={{ marginBottom: 8 }}><GhostBtn onClick={onAddSupply} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}><Plus size={13} aria-hidden='true' /> Add supply record</GhostBtn></div>}
            {supplies.length === 0 ? <div style={{ fontSize: 13, color: gray500 }}>Nothing supplied yet.</div> : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {supplies.map((s) => {
                  const st = purchaseStatus({ balance: s.balance, amount_paid: s.paid, status: s.status })
                  const isPurchase = s.kind === 'purchase'
                  return (
                    <li key={s.kind + s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 12px', border: `1px solid ${border}`, borderRadius: theme.radius.md }}>
                      <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: navy, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                          {isPurchase
                            ? <button type='button' onClick={() => setViewing(s)} aria-label={`View purchase: ${s.description}`} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', fontWeight: 700, color: navy, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3, textDecorationColor: gray100 }}>{s.description}</button>
                            : <span style={{ overflowWrap: 'anywhere' }}>{s.description}</span>}
                          <Pill label={isPurchase ? 'Purchase' : 'Supply record'} type={isPurchase ? 'blue' : 'gray'} />
                          <Pill label={st.label} type={st.type} />
                        </div>
                        <div style={{ fontSize: 12, color: gray500 }}>
                          {fmtDate(s.date || s.created_at)}{isPurchase && s.lines ? ` · ${s.lines} line${s.lines === 1 ? '' : 's'}` : ''} · {fmt(s.amount)} · paid {fmt(s.paid)}{s.due_date ? ` · due ${fmtDate(s.due_date)}` : ''}
                        </div>
                        {isPurchase && Array.isArray(s.items) && s.items.length > 0 && (
                          <button type='button' aria-expanded={expanded === s.id} onClick={() => setExpanded(expanded === s.id ? null : s.id)}
                            style={{ background: 'none', border: 'none', padding: '4px 0 0', fontSize: 12, color: tealDeep, fontWeight: 700, cursor: 'pointer' }}>
                            {expanded === s.id ? 'Hide products' : 'Show products'}
                          </button>
                        )}
                        {expanded === s.id && <PurchaseLines purchase={s} />}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <strong style={{ color: s.balance > 0 ? danger : success, fontSize: 14 }}>{fmt(s.balance)}</strong>
                        {s.balance > 0 && (isPurchase || available) && (
                          <button type='button' onClick={() => setPaying({ kind: s.kind, item: s })} aria-label={`Pay ${isPurchase ? 'purchase' : 'supply record'}: ${s.description}`}
                            style={{ padding: '6px 12px', borderRadius: theme.radius.sm, border: `1px solid ${tealDeep}`, background: 'white', color: tealDeep, fontWeight: 700, fontSize: 12, cursor: 'pointer', minHeight: 32 }}>
                            Pay this item
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        ) : (
          <section aria-label='Payment history'>
            <PaymentHistory payments={payments} emptyText='No payments made to this supplier yet.' />
          </section>
        )}
      </div>
    </Modal>
  )
}

// A purchase's products as recorded on it: name, quantity and unit cost (purchases.items). Nothing is filled in.
function PurchaseLines({ purchase }) {
  const lines = transactionLines({ items: (purchase.items || []).map((l) => ({ name: l.name, qty: l.qty, cost: l.cost })) })
  const cell = { padding: '4px 6px', fontSize: 12, color: gray600, borderBottom: `1px solid ${gray100}` }
  return (
    <table aria-label={`Products of ${purchase.description}`} style={{ marginTop: 6, borderCollapse: 'collapse', width: '100%', maxWidth: 480 }}>
      <thead><tr>
        <th scope='col' style={{ ...cell, textAlign: 'left', fontWeight: 800, color: gray500 }}>Product</th>
        <th scope='col' style={{ ...cell, textAlign: 'right', fontWeight: 800, color: gray500 }}>Qty</th>
        <th scope='col' style={{ ...cell, textAlign: 'right', fontWeight: 800, color: gray500 }}>Unit cost</th>
        <th scope='col' style={{ ...cell, textAlign: 'right', fontWeight: 800, color: gray500 }}>Total</th>
      </tr></thead>
      <tbody>
        {lines.map((l, i) => (
          <tr key={i}>
            <td style={cell}>{l.name}</td>
            <td style={{ ...cell, textAlign: 'right' }}>{l.qty ?? '—'}</td>
            <td style={{ ...cell, textAlign: 'right' }}>{l.unitPrice == null ? '—' : fmt(l.unitPrice)}</td>
            <td style={{ ...cell, textAlign: 'right' }}>{l.total == null ? '—' : fmt(l.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// A supply record: an amount owed to a supplier without products (an opening balance, an old invoice). Recorded as a
// "we owe" debt on that supplier's account. Picking an existing supplier keeps one account per supplier.
function SupplyRecordModal({ brand, accounts, supplier, showToast, onSaved, onClose }) {
  const [form, setForm] = useState({ supplier: supplier || '', amount: '', paid: '', dueDate: '', description: '' })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (k, v) => { setForm((p) => ({ ...p, [k]: v })); setError('') }
  const known = useMemo(() => accounts.map((a) => ({ key: a.key, name: a.name, lastDate: a.lastSupply })), [accounts])
  const { exact, similar } = matchSupplier(known, form.supplier)

  async function save() {
    const name = (exact?.name || form.supplier).trim().replace(/\s+/g, ' ')
    const amount = Number(form.amount)
    const paid = Number(form.paid || 0)
    if (!name) { setError('Enter the supplier.'); return }
    if (!(amount > 0)) { setError('Enter the amount supplied or owed.'); return }
    if (paid < 0 || paid > amount) { setError('The amount already paid must be between 0 and the amount.'); return }
    setSaving(true)
    try {
      await debtRepository.create(brand.id, {
        direction: 'we_owe', party_name: name, amount, amount_paid: paid, balance: amount - paid, due_date: form.dueDate || '',
        status: paid >= amount ? 'paid' : 'pending', description: form.description.trim() || 'Supply record', source: 'manual',
      })
      console.info('[suppliers] supply record added', { supplier: supplierKey(name), amount, paid })
      showToast(`Supply record of ${fmt(amount)} added to ${name}.`, { type: 'success' })
      onSaved?.()
      onClose()
    } catch (e) {
      console.error('[suppliers] supply record failed:', e)
      setError(paymentErrorMessage(e))
    }
    setSaving(false)
  }

  return (
    <Modal show onClose={onClose} title='Add supply record'
      footer={<><GhostBtn onClick={onClose} style={{ flex: 1, padding: 12 }}>Cancel</GhostBtn><TealBtn onClick={save} disabled={saving} style={{ flex: 1, padding: 12 }}>{saving ? 'Saving…' : 'Save'}</TealBtn></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 12.5, color: gray600 }}>An amount you owe a supplier without product details (an opening balance or an old invoice). Products bought go through Record Purchase.</div>
        <div>
          <Input id='supply-supplier' label='Supplier *' value={form.supplier} onChange={(v) => set('supplier', v)} list='supply-suppliers' placeholder='Pick a supplier or type a new one' />
          <datalist id='supply-suppliers'>{accounts.map((a) => <option key={a.key} value={a.name} />)}</datalist>
          {exact && <div style={{ fontSize: 12, color: success, marginTop: 4 }}>Adds to {exact.name}'s account.</div>}
          {!exact && similar.length > 0 && <div role='status' style={{ fontSize: 12, color: theme.amberText || warning, marginTop: 4 }}>Did you mean {similar.map((s) => s.name).join(' or ')}? A different spelling starts a separate account.</div>}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <Input id='supply-amount' label='Amount supplied / owed (₦) *' type='number' value={form.amount} onChange={(v) => set('amount', v)} placeholder='0' />
          <Input id='supply-paid' label='Already paid (₦)' type='number' value={form.paid} onChange={(v) => set('paid', v)} placeholder='0' />
        </div>
        <Input id='supply-due' label='Due date' type='date' value={form.dueDate} onChange={(v) => set('dueDate', v)} />
        <Textarea label='Description' value={form.description} onChange={(v) => set('description', v)} placeholder='e.g. Opening balance, invoice 2041' rows={2} />
        {error && <div role='alert' style={{ fontSize: 12.5, color: danger }}>{error}</div>}
      </div>
    </Modal>
  )
}

// A supplier's contact details at the top of its account, with Edit (or Add) details when the supplier list exists.
function ContactDetails({ account, onEdit }) {
  const lines = [
    [User, 'Contact person', account.contactPerson],
    [Phone, 'Phone', account.phone],
    [Mail, 'Email', account.email],
    [MapPin, 'Address', account.address],
  ].filter(([, , v]) => v)
  if (!onEdit && !lines.length) return null
  return (
    <section aria-label='Contact details' style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', padding: 12, borderRadius: theme.radius.md, background: gray100 }}>
      {lines.length ? (
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '8px 16px', flex: '1 1 260px' }}>
          {lines.map(([Icon, label, v]) => (
            <div key={label} style={{ minWidth: 0 }}>
              <dt style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: gray500, fontWeight: 700 }}><Icon size={12} aria-hidden='true' /> {label}</dt>
              <dd style={{ margin: 0, fontSize: 13, color: navy, overflowWrap: 'anywhere' }}>
                {label === 'Phone' ? <a href={'tel:' + v.replace(/[^+\d]/g, '')} style={{ color: navy }}>{v}</a> : label === 'Email' ? <a href={'mailto:' + v} style={{ color: navy }}>{v}</a> : v}
              </dd>
            </div>
          ))}
          {account.notes && <div style={{ gridColumn: '1 / -1', fontSize: 12, color: gray600, overflowWrap: 'anywhere' }}>{account.notes}</div>}
        </dl>
      ) : (
        <div style={{ fontSize: 12.5, color: gray600, flex: '1 1 260px' }}>No contact details yet.</div>
      )}
      {onEdit && (
        <GhostBtn onClick={onEdit} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}>
          <Pencil size={13} aria-hidden='true' /> {account.record ? 'Edit details' : 'Add details'}
        </GhostBtn>
      )}
    </section>
  )
}

// Import: the supplier list (contact details) or balances owed (supply records and payments). Two different files.
function ImportChoiceModal({ onChoose, onClose }) {
  const option = (key, Icon, title, text) => (
    <button type='button' onClick={() => onChoose(key)}
      style={{ display: 'flex', gap: 12, alignItems: 'flex-start', textAlign: 'left', width: '100%', padding: 14, borderRadius: theme.radius.md, border: `1px solid ${border}`, background: 'white', cursor: 'pointer' }}>
      <Icon size={20} color={tealDeep} aria-hidden='true' style={{ flexShrink: 0, marginTop: 2 }} />
      <span>
        <span style={{ display: 'block', fontWeight: 800, fontSize: 14, color: navy }}>{title}</span>
        <span style={{ display: 'block', fontSize: 12.5, color: gray600, marginTop: 2, lineHeight: 1.5 }}>{text}</span>
      </span>
    </button>
  )
  return (
    <Modal show onClose={onClose} title='What do you want to import?'>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {option('list', Users, 'Supplier list', 'Names and contact details: phone, email, address, contact person. No amounts.')}
        {option('balances', Wallet, 'Opening balances and payments', 'What you owe each supplier (supply records) and payments made, added to their accounts.')}
      </div>
    </Modal>
  )
}

const EMPTY_FORM = { name: '', contact_person: '', phone: '', email: '', address: '', notes: '' }

// Add a supplier to the list, or edit one's details. A supplier with purchases but no record gets one under its
// existing name. The name can be corrected only in capitals or spacing (purchases are recorded under it).
function SupplierFormModal({ brand, record, initialName, showToast, onSaved, onClose }) {
  const [form, setForm] = useState(() => (record ? { ...EMPTY_FORM, ...Object.fromEntries(Object.keys(EMPTY_FORM).map((k) => [k, record[k] || ''])) } : { ...EMPTY_FORM, name: initialName || '' }))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const update = useUpdateSupplier(brand?.id)
  const set = (k, v) => { setForm((p) => ({ ...p, [k]: v })); setError('') }
  const lockedName = !!initialName && !record // details for an existing account: its name is fixed

  async function save() {
    const problem = validateSupplierForm(form, record || (lockedName ? { name: initialName } : null))
    if (problem) { setError(problem); return }
    const changes = supplierFormChanges(record, form)
    setSaving(true)
    try {
      if (record) {
        if (Object.keys(changes).length) await update.mutateAsync({ id: record.id, changes })
        console.info('[suppliers] details saved', { supplier: record.supplier_key, fields: Object.keys(changes) })
        showToast(`${changes.name || record.name}'s details saved.`, { type: 'success' })
      } else {
        const r = await purchaseRepository.createSuppliers(brand.id, [changes])
        if (r.failed.length) throw new Error(r.failed[0].message)
        if (!r.added.length) { setError(`${changes.name} is already in your supplier list. Open it from the list to edit its details.`); setSaving(false); return }
        console.info('[suppliers] supplier added', { fields: Object.keys(changes).filter((k) => changes[k]) })
        showToast(`${r.added[0]} added to your suppliers.`, { type: 'success' })
      }
      onSaved?.()
      onClose()
    } catch (e) {
      console.error('[suppliers] save failed:', e)
      setError(/capitals or spacing/.test(e?.message || '') ? 'The name can only be corrected in capitals or spacing: purchases are recorded under it.' : 'Could not save. Check your connection and try again.')
      setSaving(false)
    }
  }

  return (
    <Modal show onClose={() => !saving && onClose()} title={record ? `Edit ${record.name}` : lockedName ? `Add details for ${initialName}` : 'Add supplier'} preventClose={saving}
      footer={<><GhostBtn onClick={onClose} disabled={saving} style={{ flex: 1, padding: 12 }}>Cancel</GhostBtn><TealBtn onClick={save} disabled={saving} style={{ flex: 1, padding: 12 }}>{saving ? 'Saving…' : 'Save'}</TealBtn></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {lockedName
          ? <div style={{ fontSize: 13, color: navy }}><span style={{ color: gray500 }}>Supplier: </span><strong>{initialName}</strong></div>
          : <Input id='supplier-name' label='Supplier name *' value={form.name} onChange={(v) => set('name', v)} placeholder='e.g. Emzor Distributors' />}
        {record && <div style={{ fontSize: 12, color: gray500, marginTop: -6 }}>Only capitals and spacing can change: purchases are recorded under this name.</div>}
        <Input id='supplier-contact' label='Contact person' value={form.contact_person} onChange={(v) => set('contact_person', v)} placeholder='Who you deal with' />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }}>
          <Input id='supplier-phone' label='Phone number' type='tel' value={form.phone} onChange={(v) => set('phone', v)} placeholder='0803 000 0000' />
          <Input id='supplier-email' label='Email' type='email' value={form.email} onChange={(v) => set('email', v)} placeholder='sales@supplier.com' />
        </div>
        <Input id='supplier-address' label='Address' value={form.address} onChange={(v) => set('address', v)} placeholder='Office or warehouse address' />
        <Textarea label='Notes' value={form.notes} onChange={(v) => set('notes', v)} placeholder='Terms, account numbers…' rows={2} />
        {error && <div role='alert' style={{ fontSize: 12.5, color: danger }}>{error}</div>}
      </div>
    </Modal>
  )
}
