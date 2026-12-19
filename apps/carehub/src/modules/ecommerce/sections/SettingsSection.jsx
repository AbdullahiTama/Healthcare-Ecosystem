// Commerce > Settings: the store's settings that have a real model behind them. The seller application (terms for the
// business's segment, the disclosed commission, the payout account) and the payment mode moved here unchanged from the
// Online Store page: applying is the Owner's alone, the terms and commission come from ecommerce_terms for the segment,
// and submit_ecommerce_application decides the outcome on the server. Nothing here can change a commission, skip the
// terms or approve a store.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle, ShieldCheck } from 'lucide-react'
import { theme } from '../../../styles/theme'
import { SectionCard, Pill, Inp, Textarea, TealBtn, Loading } from '../../../components/ui'
import { authClient } from '../../../lib/authClient'
import { resolveEcommerceSegment, SEGMENT_RATES, SEGMENT_LABELS, SEGMENT_COMMISSION_LABELS, SEGMENT_CHECKBOX_LABELS, commissionExample } from '../../../lib/ecommerceSegments'

const { tealDeep, tealMist, navy, gray600, gray500, gray400, border, danger, success, warning, bg } = theme

const APPLY_STATES = ['Not Applied', 'Draft', 'Rejected', 'Suspended']
const retryStyle = { marginLeft: 8, background: 'none', border: `1px solid ${danger}`, color: danger, borderRadius: 6, padding: '2px 8px', cursor: 'pointer' }

export default function SettingsSection({ brand, isOwner, app, appLoading, appError, onRetryApp, onApplied, repo, showToast }) {
  const [termsAccepted, setTermsAccepted] = useState(false)
  const [sellerInfo, setSellerInfo] = useState({ contactName: '', contactPhone: '', contactEmail: '', businessDescription: '', accountNumber: '', ...(app?.seller_info || {}) })
  const [submittingApp, setSubmittingApp] = useState(false)
  const [terms, setTerms] = useState(null)
  const [termsLoading, setTermsLoading] = useState(true)
  const [termsError, setTermsError] = useState('')

  const segment = resolveEcommerceSegment(brand?.business_type, brand?.ecommerce_segment)
  const segmentLabel = SEGMENT_LABELS[segment] || segment
  const commissionLabel = SEGMENT_COMMISSION_LABELS[segment] || ''
  const commissionRate = SEGMENT_RATES[segment]
  const example = commissionExample(segment)
  // Pay at Pickup is paused (Shop-Flow-Review SD-2); the vendor's saved choice is only shown
  const allowPayOnDelivery = !!brand?.shop_allow_pay_on_delivery

  useEffect(() => { if (app?.seller_info) setSellerInfo((prev) => ({ ...prev, ...app.seller_info })) }, [app?.seller_info])
  useEffect(() => { loadTerms() }, [segment])

  async function loadTerms() {
    setTermsLoading(true); setTermsError('')
    try {
      const t = await repo.getTermsForSegment(segment)
      if (!t) setTermsError('No active Terms for this segment. Contact support.')
      setTerms(t || null)
    } catch (e) {
      console.error('[commerce] terms load failed:', e)
      setTermsError('Could not load Terms & Conditions')
    }
    setTermsLoading(false)
  }

  async function handleSubmitApp() {
    if (!termsAccepted) { showToast('You must accept the terms and conditions', { type: 'warning' }); return }
    if (!String(sellerInfo.contactName || '').trim() || !String(sellerInfo.contactPhone || '').trim()) { showToast('Contact name and phone are required', { type: 'warning' }); return }
    if (!String(sellerInfo.accountNumber || '').trim()) { showToast('Account number is required', { type: 'warning' }); return }
    if (!terms) { showToast('The terms have not loaded yet. Try again.', { type: 'warning' }); return }
    setSubmittingApp(true)
    try {
      let applicantUserId = null
      try {
        const { data } = await authClient.auth.getSession()
        applicantUserId = data?.session?.user?.id || null
      } catch { /* the server records the caller itself; this is only the audit copy */ }
      const auditMetadata = {
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        timestamp: new Date().toISOString(),
        segment,
        terms_version_id: terms.id,
      }
      await repo.submitApplication(brand.id, {
        terms_accepted: true,
        seller_info: sellerInfo,
        segment,
        terms_version_id: terms.id,
        applicant_user_id: applicantUserId,
        audit_metadata: auditMetadata,
        account_number: String(sellerInfo.accountNumber || '').trim(),
      })
      showToast('Application approved. Your Shop setup is now unlocked.', { type: 'success' })
      setTermsAccepted(false)
      await onApplied()
    } catch (e) { showToast(e.message || 'Could not submit application', { type: 'error' }) }
    setSubmittingApp(false)
  }

  const isApproved = app?.status === 'Approved'
  const needsApplication = !app || APPLY_STATES.includes(app.status)
  const appTone = isApproved ? 'green' : app?.status === 'Submitted' || app?.status === 'Under Review' ? 'amber' : app?.status === 'Rejected' ? 'red' : 'gray'

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <SectionCard title='Seller application' sub='Your agreement to sell online: the terms for your business type, the commission and your payout account.'
        actions={(
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {app && <Pill label={app.status} type={appTone} />}
            <span style={{ fontSize: 11, fontWeight: 700, color: gray500, background: bg, border: `1px solid ${border}`, padding: '3px 8px', borderRadius: 20 }}>{segmentLabel} • {commissionLabel}</span>
          </span>
        )}>
        {appLoading ? <Loading text='Loading application...' /> : appError ? (
          <div role='alert' style={{ padding: 10, borderRadius: 8, background: danger + '10', border: `1px solid ${danger}30`, color: danger, fontSize: 13 }}>{appError} <button type='button' onClick={onRetryApp} style={retryStyle}>Retry</button></div>
        ) : isApproved ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ padding: 12, borderRadius: 8, background: success + '10', border: `1px solid ${success}40`, color: success, fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}><CheckCircle size={16} aria-hidden /> Approved. You can now activate products for Shop.</div>
            {app.segment && (
              <div style={{ padding: 10, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 12, color: gray600 }}>
                <div style={{ fontWeight: 700, color: navy, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}><ShieldCheck size={14} color={tealDeep} aria-hidden /> Accepted Terms</div>
                <div>Segment: <b>{app.segment}</b> • Commission: <b>{app.accepted_commission_rate != null ? `${(app.accepted_commission_rate * 100).toFixed(app.accepted_commission_rate === 0.025 ? 1 : 0)}%` : (commissionRate * 100) + '%'}</b> {app.terms_version_id ? `• Version: ${app.terms_version_id.slice(0, 8)}` : ''}</div>
                <div style={{ fontSize: 11, color: gray400, marginTop: 2 }}>Accepted: {app.acceptance_timestamp ? new Date(app.acceptance_timestamp).toLocaleString() : 'Not set'} • Approved: {app.approval_timestamp ? new Date(app.approval_timestamp).toLocaleString() : (app.submitted_at ? new Date(app.submitted_at).toLocaleString() : 'Not set')}</div>
              </div>
            )}
            <details style={{ border: `1px solid ${border}`, borderRadius: 8, background: '#fff', padding: 10 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700, color: navy, fontSize: 12 }}>View accepted Terms & Conditions ({segmentLabel})</summary>
              {termsLoading ? <Loading text='Loading terms...' /> : terms ? (
                <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', background: bg, border: `1px solid ${border}`, borderRadius: 8, padding: 12 }}>
                  <div style={{ fontWeight: 800, color: navy, fontSize: 13, marginBottom: 6 }}>{terms.title}</div>
                  <div style={{ fontSize: 11, color: gray500, marginBottom: 8 }}>Segment: <b>{segmentLabel}</b> • Commission: <b>{commissionLabel}</b> • Example: {example.label}</div>
                  <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 11, color: gray600, margin: 0, lineHeight: 1.5 }}>{terms.content}</pre>
                </div>
              ) : <div style={{ fontSize: 12, color: gray500 }}>Terms not available</div>}
            </details>
          </div>
        ) : needsApplication && !isOwner ? (
          <div style={{ padding: 12, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 13, color: gray600 }}>
            The online store has not been set up yet. Only the Owner can accept the terms and apply.
          </div>
        ) : needsApplication ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {app?.status === 'Rejected' && (
              <div role='alert' style={{ padding: 10, borderRadius: 8, background: danger + '10', border: `1px solid ${danger}30`, color: danger, fontSize: 12 }}>
                Rejected{app.rejection_reason ? `: ${app.rejection_reason}` : ''}. Review the terms and re-apply below.
              </div>
            )}
            <div role='region' aria-label='Terms & Conditions' style={{ border: `1px solid ${border}`, borderRadius: 10, overflow: 'hidden', background: '#fff' }}>
              <div style={{ padding: '10px 14px', borderBottom: `1px solid ${border}`, background: bg, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <ShieldCheck size={16} color={tealDeep} aria-hidden />
                <span style={{ fontWeight: 800, color: navy, fontSize: 13 }}>{terms?.title || `${segmentLabel} Terms & Conditions`}</span>
                <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 800, color: navy, background: warning + '18', border: `1px solid ${warning}40`, padding: '2px 8px', borderRadius: 20 }}>{commissionLabel}</span>
              </div>
              {termsLoading ? <div style={{ padding: 16 }}><Loading text='Loading Terms & Conditions...' /></div> : termsError ? (
                <div role='alert' style={{ padding: 12, color: danger, fontSize: 12 }}>{termsError} <button type='button' onClick={loadTerms} style={retryStyle}>Retry</button></div>
              ) : terms ? (
                <div style={{ padding: 14 }}>
                  <div style={{ padding: 10, borderRadius: 8, background: tealMist, border: `1px solid ${tealDeep}20`, fontSize: 12, color: navy, marginBottom: 10 }}>
                    <div style={{ fontWeight: 800, marginBottom: 4 }}>Commission Disclosure ({segmentLabel})</div>
                    <div>Commission: <b>{commissionLabel}</b>. Paid by the vendor and deducted from the vendor payout.</div>
                    <div style={{ marginTop: 4, fontSize: 11, color: gray600 }}>Example: {example.label}</div>
                    <div style={{ marginTop: 4, fontSize: 11, color: gray500 }}>Customer fulfilment and optional delivery fees are separate customer charges under the applicable pricing rules.</div>
                  </div>
                  <div style={{ maxHeight: 320, overflowY: 'auto', border: `1px solid ${border}`, borderRadius: 8, background: bg, padding: 12 }}>
                    <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 11, color: gray600, margin: 0, lineHeight: 1.6 }}>{terms.content}</pre>
                  </div>
                  <div style={{ fontSize: 11, color: gray400, marginTop: 8 }}>Scroll to read the complete terms. The commission above is disclosed before you agree.</div>
                </div>
              ) : <div style={{ padding: 12, fontSize: 12, color: gray500 }}>No Terms available for segment {segment}</div>}
            </div>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', padding: '8px 4px' }}>
              <input type='checkbox' checked={termsAccepted} onChange={(e) => setTermsAccepted(e.target.checked)} aria-label='Accept terms and conditions' style={{ marginTop: 2 }} />
              <span style={{ fontSize: 12, fontWeight: 600, color: navy }}>{SEGMENT_CHECKBOX_LABELS[segment] || 'I have read and agree to the E-commerce Terms & Conditions.'}</span>
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
              <Inp label='Contact Name *' value={sellerInfo.contactName} onChange={(v) => setSellerInfo((p) => ({ ...p, contactName: v }))} placeholder='Full name' />
              <Inp label='Contact Phone *' value={sellerInfo.contactPhone} onChange={(v) => setSellerInfo((p) => ({ ...p, contactPhone: v }))} placeholder='080...' />
            </div>
            <Inp label='Contact Email' value={sellerInfo.contactEmail} onChange={(v) => setSellerInfo((p) => ({ ...p, contactEmail: v }))} placeholder='seller@business.com' />
            <Inp label='Account Number *' value={sellerInfo.accountNumber} onChange={(v) => setSellerInfo((p) => ({ ...p, accountNumber: v }))} placeholder='Your account number' />
            <Textarea label='Business Description' value={sellerInfo.businessDescription} onChange={(v) => setSellerInfo((p) => ({ ...p, businessDescription: v }))} placeholder='What you sell, specialties...' rows={2} />
            <TealBtn onClick={handleSubmitApp} disabled={submittingApp || !termsAccepted || !terms} aria-disabled={!termsAccepted || !terms} style={{ alignSelf: 'flex-start', padding: '10px 20px', opacity: (!termsAccepted || !terms) ? 0.55 : 1 }}>{submittingApp ? 'Submitting...' : 'Apply'}</TealBtn>
            {!termsAccepted && <div style={{ fontSize: 11, color: warning }}>Check the box above to enable Apply.</div>}
            <div style={{ fontSize: 11, color: gray400 }}>Applying here approves your online store automatically. Products still require at least one image and explicit activation before Shop visibility.</div>
          </div>
        ) : app.status === 'Submitted' || app.status === 'Under Review' ? (
          <div style={{ padding: 12, borderRadius: 8, background: tealMist, border: `1px solid ${tealDeep}30`, color: navy, fontSize: 13 }}>
            Application <b>{app.status}</b>. Our team is reviewing your submission and you will be notified when it is approved. Product activation stays blocked until then.
          </div>
        ) : (
          <div style={{ padding: 12, borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: 13 }}>Status: {app.status}</div>
        )}
      </SectionCard>

      {isApproved && (
        <SectionCard title='Payments' sub='How customers pay for online orders.'>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 800, color: navy, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>Shop Payment Mode <Pill label='Paystack' type='teal' /></div>
              {/* Pay at Pickup is paused: there is no way yet to record a cash payment, so such orders could never be accepted.
                  The vendor's saved choice is kept for when it returns. */}
              <div style={{ fontSize: 12, color: gray500, marginTop: 2 }}>Customers pay online with Paystack before you prepare an order. Pay at Pickup is paused for now{allowPayOnDelivery ? '. Your choice to offer it is saved for when it returns' : ''}.</div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, color: gray500, cursor: 'not-allowed', opacity: 0.6 }}>
              <input type='checkbox' checked={allowPayOnDelivery} disabled aria-label='Allow pay at pickup (paused)' style={{ width: 18, height: 18 }} />
              Allow Pay at Pickup (paused)
            </label>
          </div>
        </SectionCard>
      )}

      <SectionCard title='Elsewhere in CareHub' sub='Settings the store uses that are managed on their own pages.'>
        <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6, fontSize: 13, color: gray600 }}>
          <li>Payout bank account and withdrawals: <Link to='/dashboard/wallet' style={{ color: tealDeep, fontWeight: 700 }}>Wallet</Link></li>
          <li>Business name, logo, address and whether you are listed on CareFind: <Link to='/dashboard/settings' style={{ color: tealDeep, fontWeight: 700 }}>Settings</Link></li>
          <li>Website address, custom domain and publishing: <Link to='/dashboard/website' style={{ color: tealDeep, fontWeight: 700 }}>Business website</Link></li>
          <li>Who can publish products and manage online orders: <Link to='/dashboard/staff' style={{ color: tealDeep, fontWeight: 700 }}>Staff roles</Link></li>
        </ul>
      </SectionCard>
    </div>
  )
}
