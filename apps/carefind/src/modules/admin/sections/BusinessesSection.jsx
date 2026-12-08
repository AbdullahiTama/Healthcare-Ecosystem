// Every listed business (soft-deleted ones excluded), paged and filtered on the server (list_businesses). State and city
// are separate filters that work alone or together; the old screen made the city filter depend on the state. Opening a
// business shows its details, latest reviews, product count and claims (get_business_detail). A part of the detail that
// could not be read says so rather than showing an empty list.
import { useState } from 'react'
import { Button, DataTable, Empty, Input, Loading, Modal, Pill, Select } from '../../../components/ui'
import { theme } from '../../../styles/theme'
import { AdminFilterBar, AdminPageHeader, FilterPills, timeAgo, RefreshButton, DetailList, DetailRow, DetailHeading, QueryError } from '../ui'
import { useAdminQuery } from '../hooks/useAdminQuery.js'
import { useDebouncedValue } from '../hooks/useDebouncedValue.js'
import ServerPager from '../components/ServerPager.jsx'
import { businessType } from '../../../lib/seo/pages.js'

const PAGE_SIZE = 25
const TYPES = ['pharmacy', 'hospital', 'clinic', 'laboratory', 'imaging', 'skincare', 'manufacturer_importer', 'wholesale']
  .map((t) => ({ value: t, label: businessType(t).label }))


function BusinessDrawer({ businessId, onClose }) {
  const { data, isLoading, error, refetch } = useAdminQuery('get_business_detail', { businessId })
  const d = data?.data
  const b = d?.business
  return (
    <Modal show onClose={onClose} variant="drawer" title={b?.name || 'Business'}>
      {isLoading && <Loading text="Loading the business…" />}
      {error && <QueryError error={error} onRetry={() => refetch()} />}
      {b && (
        <div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            <Pill label={businessType(b.business_type).label} type="teal" />
            {b.visible_on_carefind ? <Pill label="Visible on CareFind" type="green" /> : <Pill label="Hidden" type="gray" />}
            {b.status && <Pill label={b.status} type="gray" />}
          </div>
          <DetailList>
          <DetailRow label="Address">{b.address}</DetailRow>
          <DetailRow label="City">{b.city}</DetailRow>
          <DetailRow label="LGA">{b.lga}</DetailRow>
          <DetailRow label="State">{b.state}</DetailRow>
          <DetailRow label="Phone">{b.phone}</DetailRow>
          <DetailRow label="WhatsApp">{b.whatsapp}</DetailRow>
          <DetailRow label="Email">{b.email}</DetailRow>
          <DetailRow label="Website">{b.website}</DetailRow>
          <DetailRow label="Listed">{b.created_at ? new Date(b.created_at).toLocaleDateString() : null}</DetailRow>
          <DetailRow label="Products">{d.productCount == null ? <span style={{ color: theme.danger }}>Could not be counted</span> : d.productCount.toLocaleString()}</DetailRow>
          </DetailList>

          <DetailHeading>Claims</DetailHeading>
          {d.claims == null && <p role="alert" style={{ fontSize: 12.5, color: theme.danger, margin: 0 }}>Claims could not be loaded.</p>}
          {d.claims?.length === 0 && <p style={{ fontSize: 12.5, color: theme.textLight, margin: 0 }}>No one has claimed this business.</p>}
          {d.claims?.map((c) => <div key={c.id} style={{ fontSize: 12.5, padding: '4px 0' }}>{c.status} · {timeAgo(c.created_at)}</div>)}

          <DetailHeading>Latest reviews</DetailHeading>
          {d.reviews == null && <p role="alert" style={{ fontSize: 12.5, color: theme.danger, margin: 0 }}>Reviews could not be loaded.</p>}
          {d.reviews?.length === 0 && <p style={{ fontSize: 12.5, color: theme.textLight, margin: 0 }}>No reviews yet.</p>}
          {d.reviews?.map((r) => (
            <div key={r.id} style={{ fontSize: 12.5, padding: '8px 0', borderBottom: `1px solid ${theme.border}` }}>
              <strong>{r.rating != null ? `${r.rating} out of 5` : 'No rating'}</strong> <span style={{ color: theme.textLight }}>· {timeAgo(r.created_at)}</span>
              {r.comment && <p style={{ margin: '2px 0 0', color: theme.textMid, overflowWrap: 'anywhere' }}>{r.comment}</p>}
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

export default function BusinessesSection() {
  const [search, setSearch] = useState('')
  const [state, setState] = useState('')
  const [city, setCity] = useState('')
  const [type, setType] = useState('')
  const [visibility, setVisibility] = useState('all')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState(null)
  const term = useDebouncedValue(search.trim())
  const stateTerm = useDebouncedValue(state.trim())
  const cityTerm = useDebouncedValue(city.trim())
  const params = {
    search: term || undefined, state: stateTerm || undefined, city: cityTerm || undefined,
    type: type || undefined, visibility: visibility === 'all' ? undefined : visibility, page, pageSize: PAGE_SIZE,
  }
  const { data, isLoading, isFetching, error, refetch } = useAdminQuery('list_businesses', params, { keepPrevious: true })
  const rows = data?.data || []
  const filtering = Boolean(term || stateTerm || cityTerm || type) || visibility !== 'all'
  const reset = (fn) => (v) => { fn(v); setPage(1) }
  const clear = () => { setSearch(''); setState(''); setCity(''); setType(''); setVisibility('all'); setPage(1) }

  const columns = [
    { key: 'name', label: 'Business', render: (b) => (
      <button type="button" onClick={() => setOpenId(b.id)} style={{ background: 'none', border: 'none', padding: '10px 0', minHeight: 44, textAlign: 'left', cursor: 'pointer', color: theme.tealDeep, fontWeight: 700, fontSize: 13.5 }}>
        {b.name}
        {b.parent_business_id && <span style={{ display: 'block', fontWeight: 400, fontSize: 11.5, color: theme.textLight }}>Branch</span>}
      </button>
    ) },
    { key: 'type', label: 'Type', render: (b) => businessType(b.business_type).label },
    { key: 'place', label: 'Location', render: (b) => [b.lga, b.city, b.state].filter(Boolean).join(', ') || <span style={{ color: theme.textLight }}>Not set</span> },
    { key: 'visible', label: 'On CareFind', render: (b) => (b.visible_on_carefind ? <Pill label="Visible" type="green" /> : <Pill label="Hidden" type="gray" />) },
    { key: 'contact', label: 'Contact', render: (b) => <span style={{ fontSize: 12.5 }}>{b.phone || b.whatsapp || b.email || <span style={{ color: theme.textLight }}>Not set</span>}</span> },
  ]

  return (
    <div>
      <AdminPageHeader title="Businesses" subtitle={data?.count != null ? `${data.count.toLocaleString()} business${data.count === 1 ? '' : 'es'}${filtering ? ' match' : ' listed'}.` : 'Every listed business.'}>
        <RefreshButton busy={isFetching} onClick={() => refetch()} />
      </AdminPageHeader>
      <AdminFilterBar search={search} onSearch={reset(setSearch)} searchPlaceholder="Search by name or city" searchLabel="Search businesses by name or city">
        <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 200px), 1fr))', marginBottom: 10 }}>
          <Input label="State" value={state} onChange={reset(setState)} placeholder="Any state" />
          <Input label="City" value={city} onChange={reset(setCity)} placeholder="Any city" />
          <Select label="Type" value={type} onChange={reset(setType)} options={TYPES} placeholder="Any type" />
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <FilterPills label="Visibility" value={visibility} onChange={reset(setVisibility)} options={[
            { value: 'all', label: 'All' }, { value: 'visible', label: 'Visible' }, { value: 'hidden', label: 'Hidden' },
          ]} />
          {filtering && <Button variant="ghost" onClick={clear}>Clear filters</Button>}
        </div>
      </AdminFilterBar>
      <DataTable
        rows={rows}
        columns={columns}
        loading={isLoading}
        error={error ? `Businesses could not be loaded. ${error.message}` : null}
        onRetry={() => refetch()}
        empty={<Empty cause={filtering ? 'filtered' : 'none'} message={filtering ? 'No businesses match these filters.' : 'No businesses are listed yet.'} />}
      />
      {!error && <ServerPager page={page} pageSize={PAGE_SIZE} total={data?.count ?? null} shown={rows.length} busy={isFetching} onPageChange={setPage} />}
      {openId && <BusinessDrawer key={openId} businessId={openId} onClose={() => setOpenId(null)} />}
    </div>
  )
}
