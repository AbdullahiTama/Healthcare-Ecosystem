// The website as visitors will see it, at desktop, tablet or phone width. Renders the shared WebsiteRenderer (the same
// component CareFind serves) in preview mode: ordering and enquiry forms are switched off, so nothing typed here can
// create an order or an enquiry. Used by the Preview tab, the setup wizard and the template dialog.
import { useState } from 'react'
import { Monitor, Tablet, Smartphone } from 'lucide-react'
import { WebsiteRenderer } from '@care-ecosystem/shared-website'
import { theme } from '../../../styles/theme'
import { GhostBtn } from '../../../components/ui'

const { gray600, border, tealDeep } = theme

// Widths of the frame. Desktop takes the space available; the others are the common CSS widths of an iPad and a phone.
export const PREVIEW_DEVICES = [
  { key: 'desktop', label: 'Desktop', width: '100%', Icon: Monitor },
  { key: 'tablet', label: 'Tablet', width: 768, Icon: Tablet },
  { key: 'mobile', label: 'Mobile', width: 390, Icon: Smartphone },
]

export default function SitePreview({ template, content, business, catalogue, commerceEnabled = false, onSearch, onCategory, note, maxHeight = '75vh', initialDevice = 'desktop' }) {
  const [device, setDevice] = useState(initialDevice)
  const frame = PREVIEW_DEVICES.find((d) => d.key === device) || PREVIEW_DEVICES[0]
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <p style={{ margin: 0, fontSize: 13, color: gray600 }}>{note || 'Preview of your draft.'} Ordering and enquiries are turned off here.</p>
        <div role='group' aria-label='Preview width' style={{ display: 'flex', gap: 6 }}>
          {PREVIEW_DEVICES.map(({ key, label, Icon }) => (
            <GhostBtn key={key} type='button' aria-pressed={device === key} onClick={() => setDevice(key)}
              style={{ fontWeight: device === key ? 700 : 400, color: device === key ? tealDeep : undefined, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Icon size={14} aria-hidden /> {label}
            </GhostBtn>
          ))}
        </div>
      </div>
      <div data-device={device} style={{ border: `1px solid ${border}`, borderRadius: 12, overflow: 'auto', maxHeight, margin: '0 auto', width: frame.width, maxWidth: '100%', background: '#fff' }}>
        <WebsiteRenderer template={template} content={content} business={business} catalogue={catalogue} reviews={null}
          ctx={{ mode: 'preview', commerceEnabled, onSearch, onCategory }} />
      </div>
    </div>
  )
}
