// Products on the website: the listings of the one central catalogue and where each is published. The website shows
// a listing only while it is Active and published on the website channel (product_publications); prescription-only and
// restricted listings never appear on websites. Publishing is changed in Commerce, Products (set_product_publication),
// never here, so there is one place that decides where a product is sold.
import { Link } from 'react-router-dom'
import { theme } from '../../../styles/theme'
import { DataTable, Empty, Inp, Toggle } from '../../../components/ui'
import { channelsOf } from '../../ecommerce/services/publication'
import CommerceBadge, { ChannelBadges } from '../../ecommerce/components/CommerceBadge'
import { COMMERCE_PRODUCTS_PATH } from '../services/readiness'
import { FieldGroup } from './EditorFields'

const { gray500, warning } = theme

export default function WebsiteProductsPanel({ content, setContent, approved, catalogueTotal, rows, rowsLoading, rowsError, onRetry }) {
  return (
    <>
      <FieldGroup title='Products on your website' description='Your website shows the products you publish to the website channel, from the same catalogue as your inventory and CareFind. Prices, stock and images update everywhere at once.'>
        <Toggle label='Show the products section' value={content.products.show} onChange={(v) => setContent(['products', 'show'], v)} />
        <Inp label='Section title' value={content.products.title} onChange={(v) => setContent(['products', 'title'], v)} placeholder='e.g. Shop our pharmacy' maxLength={80} />
        {!approved && <p role='status' style={{ margin: 0, color: warning, fontSize: 13 }}>Online ordering needs an approved Online Store. Until then, no products show on your website.</p>}
        <p style={{ margin: 0, fontSize: 13 }}><strong>{catalogueTotal}</strong> product{catalogueTotal === 1 ? '' : 's'} published to the website{catalogueTotal === 0 ? '. Choose the website channel for a product in Commerce, Products.' : '.'}</p>
        <p style={{ margin: 0, fontSize: 12, color: gray500 }}>Prescription-only and restricted products never appear on websites.</p>
        <div><Link to={COMMERCE_PRODUCTS_PATH}>Manage products and channels in Commerce</Link></div>
      </FieldGroup>
      <FieldGroup title='Your listed products' description='Every product set up for online sale, and where it is published now.'>
        <DataTable
          rows={rows}
          loading={rowsLoading}
          error={rowsError}
          onRetry={onRetry}
          pageSize={25}
          empty={<Empty title='No products set up for online sale yet' description='Add a product in Commerce, Products, then publish it to the website channel.' />}
          columns={[
            { key: 'name', label: 'Product', sortable: true, sortValue: (r) => r.product.name, render: (r) => <strong style={{ fontSize: 13 }}>{r.product.name}</strong> },
            { key: 'status', label: 'Listing', render: (r) => <CommerceBadge kind='listing' value={r.status} /> },
            { key: 'channels', label: 'Published on', render: (r) => <ChannelBadges channels={channelsOf(r.ecommerce)} live={r.ecommerce?.status === 'Active' && !r.ecommerce?.is_restricted} /> },
            { key: 'stock', label: 'Stock', render: (r) => <CommerceBadge kind='stock' value={r.product} /> },
          ]}
        />
      </FieldGroup>
    </>
  )
}
