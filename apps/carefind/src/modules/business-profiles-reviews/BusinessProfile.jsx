import { useMemo, useEffect, useState, useRef } from 'react'
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../../config/supabaseClient'
import { businessProfileRepository } from './repositories'
import { useAuth } from '../../providers/AuthContext'
import {
  ArrowLeft, Building2, Eye, Hospital, Leaf, MapPin,
  Pill as PillIcon, Smile, Sparkles, Star, Store, Search as SearchIcon,
} from 'lucide-react'
import { theme } from '../../styles/theme'
import StockAvailability from '../../components/StockAvailability.jsx'
import { notifyReview } from '../../services/reviewNotifications.js'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import { useGeolocation } from '../../hooks/useGeolocation'
import FacilityDirections from '../../components/maps/FacilityDirections.jsx'
import { googleDirectionsUrl } from '../../services/geo/navigation.js'
import FacilityRecords from './components/FacilityRecords.jsx'
import SaveFacilityButton from '../../components/SaveFacilityButton.jsx'
import { alternativesPath, availabilityLabel, priceLabel, priceNote } from '../../lib/careLabels.js'
import { canShowPrice, noPriceLabel, distanceLabel, coordsFrom } from '../utils/marketplace'
import AppShell from '../../components/layout/AppShell.jsx'
import { StickySidebar, SidebarSection } from '../../components/layout/SidebarSection.jsx'
import { getSentimentSummary } from './sentiment'
import { Card, Pill, TealBtn, Inp, Textarea, Empty, StarPicker, Stars, Toast, useToast, CardSkeleton } from '../../components/ui'
import VerifiedBadge from '../../components/VerifiedBadge.jsx'
import { useT, useText } from '../../i18n/LanguageContext.jsx'

// Language: the page's interface (headings, counts, buttons, reviews, the booking form and the phone lookup) comes
// from the i18n catalogue. Availability, price, insurance and verification statements, and everything about money in
// booking (fees, payment choices, payment results, the fixed-price and redirect notes, a found booking's status and
// payment), stay in English (lang="en") until a named reviewer has checked a translation (src/i18n/index.js).
import { idFromParam } from '../../lib/seo/slugs.js'
import { businessPage } from '../../lib/seo/pages.js'
import { useSeoPage, appSiteUrl } from '../../lib/seo/useSeo.js'
import { shopRepository } from '../shop/shopRepository'
import { storePath } from '../shop/storePath.js'

function PatientAppointmentLookup({ bizId }) {
  const toast = useToast()
  const t = useT()
  const text = useText()
  const [phone, setPhone] = useState('')
  const [loading, setLoading] = useState(false)
  const [appointments, setAppointments] = useState(null)
  const [error, setError] = useState('')

  async function lookup(e) {
    e.preventDefault()
    if (!phone.trim()) return
    setLoading(true)
    setError('')
    setAppointments(null)
    try {
      const res = await fetch('/api/lookup-appointment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ business_id: bizId, phone: phone.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || text('ui.lookup.noneFound'))
      } else {
        setAppointments(data.appointments)
      }
    } catch (err) {
      setError(text('ui.lookup.failed'))
    }
    setLoading(false)
  }

  const statusColor = (s) => {
    if (s === 'confirmed') return theme.success
    if (s === 'completed') return theme.tealDeep
    if (s === 'cancelled') return theme.danger
    return theme.gray500
  }

  return (
    <Card style={{ padding: 14, marginBottom: 26 }}>
      <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 4px 0' }}>
        {t('ui.lookup.title')}
      </p>
      <p style={{ margin: '0 0 12px 0', fontSize: 12.5, color: theme.textLight }}>
        {t('ui.lookup.intro')}
      </p>
      <form onSubmit={lookup} style={{ display: 'flex', gap: 8, marginBottom: appointments ? 12 : 0 }}>
        <input
          type="tel"
          value={phone}
          onChange={e => setPhone(e.target.value)}
          placeholder={text('ui.lookup.phone')}
          aria-label={text('ui.lookup.phone')}
          required
          style={{ flex: 1, padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.border}`, fontSize: 13, color: theme.navy }}
        />
        <button type="submit" disabled={loading} style={{ padding: '10px 16px', borderRadius: 10, border: 'none', background: theme.tealDeep, color: '#fff', fontWeight: 700, fontSize: 12.5, cursor: loading ? 'wait' : 'pointer', opacity: loading ? 0.7 : 1 }}>
          {loading ? t('ui.lookup.looking') : t('ui.lookup.find')}
        </button>
      </form>
      {error && <p style={{ margin: '8px 0 0', fontSize: 12.5, color: theme.danger }}>{error}</p>}
      {appointments && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
          {appointments.map((a, i) => (
            <div key={`${a.date}-${a.time}-${i}`} lang="en" style={{ padding: '10px 12px', borderRadius: 10, border: `1px solid ${theme.border}`, background: '#fff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontWeight: 700, fontSize: 13, color: theme.navy }}>{a.service || 'Consultation'}</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: statusColor(a.status), textTransform: 'capitalize' }}>{a.status}</span>
              </div>
              <div style={{ fontSize: 12, color: theme.textMid }}>
                {a.date} at {a.time}
                {a.fee_amount ? ` · ₦${(a.fee_amount / 100).toLocaleString()}` : ' · Free'}
              </div>
              <div style={{ fontSize: 11, color: theme.textLight, marginTop: 2 }}>
                {a.payment_status === 'paid' && <span style={{ color: theme.success }}>Paid</span>}
                {a.payment_status === 'unpaid' && <span style={{ color: theme.danger }}>Unpaid</span>}
                {!a.payment_status && <span>Not recorded</span>}
              </div>
            </div>
          ))}
        </div>
      )}
      {appointments && appointments.length === 0 && (
        <p style={{ margin: '8px 0 0', fontSize: 12.5, color: theme.textLight }}>{t('ui.lookup.noneForPhone')}</p>
      )}
    </Card>
  )
}

// The fee a booking will be charged, as the booking dialog computes it: the service's own price, otherwise the
// business's consultation fee. A service with no price of its own is not free when a consultation fee applies.
function bookingFeeText(kobo) {
  if (kobo == null) return ''
  return Number(kobo) > 0 ? `· ₦${(Number(kobo) / 100).toLocaleString()}` : '· no fee'
}

function BookingCard({ biz }) {
  const toast = useToast()
  // `tt`/`tx`, not `t`/`text`: the time-slot and visit-type loops below use `t` for their item.
  const tt = useT()
  const tx = useText()
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  const [date, setDate] = useState('')
  const [slot, setSlot] = useState('')
  const [apptType, setApptType] = useState(biz.booking_type === 'online' ? 'online' : 'physical')
  const [payMethod, setPayMethod] = useState(user ? 'coins' : 'card')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [booking, setBooking] = useState(false)
  const [done, setDone] = useState(false)
  const [services, setServices] = useState([])
  const [selectedService, setSelectedService] = useState('')
  const [serviceAvailability, setServiceAvailability] = useState([])
  const [availLoading, setAvailLoading] = useState(false)
  const [showReview, setShowReview] = useState(false)
  const [reviewData, setReviewData] = useState(null)
  const [bookedAppt, setBookedAppt] = useState(null)
  const [cancelling, setCancelling] = useState(false)
  const reviewCancelRef = useRef(null)
  const isBookingEnabled = !!biz.booking_enabled

  function handleBookingInterest() {
    toast.show('This healthcare facility is not accepting appointments at the moment.')
    try {
      const key = `booking_interest_${biz.id}`
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(key)) return
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, '1')
      fetch('/api/booking-interest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ business_id: biz.id }),
      }).catch(() => {})
    } catch (e) {}
  }

  // Dialog accessibility: ESC closes, focus management
  useEffect(() => {
    if (!showReview) return
    const onKey = (e) => { if (e.key === 'Escape') setShowReview(false) }
    window.addEventListener('keydown', onKey)
    // Focus first focusable in dialog
    setTimeout(() => reviewCancelRef.current?.focus(), 0)
    return () => window.removeEventListener('keydown', onKey)
  }, [showReview])

  useEffect(() => {
    if (!isBookingEnabled) return
    let live = true
    businessProfileRepository.getBookableServices(biz.id).then((data) => {
      if (live) {
        setServices(data || [])
        if (data && data.length === 1) setSelectedService(data[0].id)
      }
    }).catch(() => {})
    return () => { live = false }
  }, [biz.id, isBookingEnabled])

  // Load service-specific availability when service and date are selected
  useEffect(() => {
    if (!selectedService || !date) { setServiceAvailability([]); setAvailLoading(false); return }
    let live = true
    setAvailLoading(true)
    businessProfileRepository.getServiceAvailability(biz.id, selectedService, date).then((data) => {
      if (live) {
        setServiceAvailability(data || [])
        setAvailLoading(false)
      }
    }).catch(() => { if (live) { setServiceAvailability([]); setAvailLoading(false) } })
    return () => { live = false }
  }, [biz.id, selectedService, date])

  // Return from Paystack: the client was redirected here after paying for this
  // booking. Verify server-side (amount, appointment, Paystack status) and only
  // then show the confirmation — a "confirmed" state must never be shown for an
  // unverified payment.
  useEffect(() => {
    const ref = searchParams.get('reference') || searchParams.get('trxref')
    if (!ref) return
    let cancelled = false
    async function handleReturn() {
      try {
        const res = await fetch('/api/verify-booking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference: ref }),
        })
        const data = await res.json().catch(() => ({}))
        window.history.replaceState({}, '', window.location.pathname)
        if (!cancelled) {
          if (!res.ok) {
            toast.show(data.error || 'Could not confirm your payment. If you were charged, keep your reference and contact support.', { type: 'error' })
            return
          }
          setBookedAppt({ id: data.id, phone: phone || '' })
          setDone(true)
          toast.show('Payment confirmed. The business will confirm your appointment.', { type: 'success' })
        }
      } catch (err) {
        if (!cancelled) {
          window.history.replaceState({}, '', window.location.pathname)
          toast.show('Could not confirm payment. If you were charged, keep your reference and contact support.', { type: 'error' })
        }
      }
    }
    handleReturn()
    return () => { cancelled = true }
  }, [searchParams])

  const today = new Date().toLocaleDateString('en-CA')
  const isToday = date === today

  const selectedSvc = services.find(s => s.id === selectedService) || null
  // Per-service price takes precedence; fallback to consultation fee for backward compat
  // Price is snapshotted server-side — displayed price is for review only, not trusted for payment.
  const feeKobo = selectedSvc?.price_kobo != null ? selectedSvc.price_kobo : (apptType === 'online' ? biz.online_consultation_fee : biz.physical_consultation_fee)
  const coinCost = feeKobo ? Math.ceil(feeKobo / 20000) : 0

  // booking_slots may arrive as a real array OR as a raw comma-separated string
  const rawSlots = biz.booking_slots
  const slotList = Array.isArray(rawSlots)
    ? rawSlots
    : typeof rawSlots === 'string'
      ? rawSlots.split(',').map((s) => s.trim()).filter(Boolean)
      : []

  // Prefer service-specific availability when it exists for the selected service+date; otherwise fallback to daily slots
  const hasServiceSpecificSlots = selectedService && serviceAvailability.length > 0
  const effectiveSlotList = hasServiceSpecificSlots
    ? serviceAvailability.filter(a => a.status !== 'booked' && !a.is_booked).map(a => a.time || a.start_time)
    : slotList

  // Drop already-passed times when booking for today and filter out booked slots; also guard malformed times
  const slots = effectiveSlotList.filter((t) => {
    if (!t || !/^\d{2}:\d{2}$/.test(String(t))) return false
    const [hh, mm] = String(t).split(':').map(Number)
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return false
    if (!isToday) return true
    const now = new Date()
    return hh * 60 + mm > now.getHours() * 60 + now.getMinutes()
  })

  async function payWithCredits(appointmentId) {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error('not-signed-in')
    const res = await fetch('/api/booking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ action: 'pay-credits', appointment_id: appointmentId }),
    })
    return res
  }

  function openReview(e) {
    e.preventDefault()
    if (!date || !slot || !name.trim() || !phone.trim()) { toast.show(tx('ui.booking.fillAll')); return }
    if (services.length > 0 && !selectedService) { toast.show(tx('ui.booking.selectServiceFirst')); return }
    // Show review screen with snapshot of current selections (spec §5 review)
    setReviewData({
      businessName: biz.name,
      serviceName: selectedSvc ? selectedSvc.name : (biz.booking_type === 'online' ? 'Online Consultation' : 'Consultation'),
      date,
      time: slot,
      priceKobo: feeKobo,
      priceLabel: feeKobo > 0 ? `₦${(feeKobo / 100).toLocaleString()}` : feeKobo === 0 ? 'No fee' : 'Price to be confirmed by the provider',
    })
    setShowReview(true)
  }

  async function submitBooking() {
    if (!date || !slot || !name.trim() || !phone.trim()) return
    if (services.length > 0 && !selectedService) { toast.show(tx('ui.booking.selectServiceFirst')); return }
    setBooking(true)
    setShowReview(false)
    try {
      // Signed in: the session goes along so the booking names this account and appears under Appointments.
      // The server takes the account from the verified token only; booking without signing in still works.
      const { data: authData } = user ? await supabase.auth.getSession() : { data: null }
      const token = authData?.session?.access_token
      const res = await fetch('/api/booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          action: 'create',
          business_id: biz.id,
          date,
          time: slot,
          booking_type: apptType,
          name: name.trim(),
          phone: phone.trim(),
          email: email.trim(),
          service_id: selectedService || null,
          service: selectedSvc ? selectedSvc.name : undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const errMsg = data.error || tx('ui.booking.sendFailed')
        toast.show(errMsg)
        // If slot just taken (409), refresh availability
        if (errMsg.toLowerCase().includes('taken') || errMsg.toLowerCase().includes('booked')) {
          if (selectedService && date) {
            businessProfileRepository.getServiceAvailability(biz.id, selectedService, date).then((data) => {
              if (data) setServiceAvailability(data)
            }).catch(() => {})
          }
          setSlot('')
        }
        setBooking(false)
        return
      }

      // Paid booking: settle immediately with CareCoins, or hand off to the
      // Paystack checkout. "Pay at the business" keeps the request as-is.
      if (data.paymentRequired && payMethod === 'coins') {
        const payRes = await payWithCredits(data.id)
        const payData = await payRes.json().catch(() => ({}))
        if (!payRes.ok) {
          toast.show(payData.error || 'Could not complete payment.')
          return
        }
        setBookedAppt({ id: data.id, phone: phone.trim() })
        setDone(true)
        toast.show('Booking paid with your CareCoins. The business will confirm.')
        return
      }
      if (data.paymentRequired && payMethod === 'card' && data.authorization_url) {
        window.location.href = data.authorization_url
        return
      }

      setBookedAppt({ id: data.id, phone: phone.trim() })
      setDone(true)
      toast.show(tx('ui.booking.sent'))
    } catch (err) {
      console.error('Booking error:', err)
      toast.show(tx('ui.booking.sendFailed'))
    }
    setBooking(false)
  }

  if (!isBookingEnabled) {
    return (
      <Card id="booking" style={{ padding: 14, marginBottom: 26, opacity: 0.97 }}>
        <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 4px 0' }}>
          {tt('ui.booking.title')}
        </p>
        <p style={{ margin: '0 0 12px 0', fontSize: 12.5, color: theme.textLight }}>
          {tt('ui.search.notAccepting')}
        </p>
        <button onClick={handleBookingInterest} aria-label={tx('ui.search.bookUnavailable')} style={{ width: '100%', minHeight: 44, padding: '11px 16px', background: '#e2e8f0', color: theme.textLight, border: `1px solid ${theme.border}`, borderRadius: 12, fontWeight: 800, fontSize: 13.5, cursor: 'pointer' }}>
          {tt('ui.search.bookAppointment')}
        </button>
        <p style={{ margin: '8px 0 0 0', fontSize: 11, color: theme.textLight }}>{tt('ui.booking.notifyInterest')}</p>
      </Card>
    )
  }

  return (
    <Card id="booking" style={{ padding: 14, marginBottom: 26 }}>
      <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 4px 0' }}>
        {tt('ui.booking.title')}
      </p>
      <p style={{ margin: '0 0 12px 0', fontSize: 12.5, color: theme.textLight }}>
        {tt('ui.booking.intro')}
      </p>

      {done ? (
        <div>
          <p style={{ margin: '0 0 8px', fontSize: 13.5, fontWeight: 700, color: theme.success }}>{tt('ui.booking.sentLong')}</p>
          {user && (
            <p style={{ margin: '0 0 10px', fontSize: 12.5, color: theme.textMid }}>
              {tt('ui.booking.trackBefore')} <Link to="/appointments" style={{ color: theme.tealDeep, fontWeight: 700 }}>{tt('ui.appt.title')}</Link>{tt('ui.booking.trackAfter')}
            </p>
          )}
          {bookedAppt?.id && (
            <button
              onClick={async () => {
                if (!confirm(tx('ui.booking.confirmCancel'))) return
                setCancelling(true)
                try {
                  const res = await fetch('/api/cancel-appointment', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ appointment_id: bookedAppt.id, cancelled_by: 'patient', reason: 'Cancelled by patient' }),
                  })
                  const data = await res.json().catch(() => ({}))
                  if (res.ok) {
                    setDone(false)
                    setBookedAppt(null)
                    toast.show(tx('ui.booking.cancelled'), { type: 'success' })
                    // Refresh availability
                    if (selectedService && date) {
                      businessProfileRepository.getServiceAvailability(biz.id, selectedService, date).then((data) => {
                        if (data) setServiceAvailability(data)
                      }).catch(() => {})
                    }
                  } else {
                    toast.show(data.error || tx('ui.appt.cancelFailed'), { type: 'error' })
                  }
                } catch (err) {
                  toast.show(tx('ui.appt.cancelFailed'), { type: 'error' })
                }
                setCancelling(false)
              }}
              disabled={cancelling}
              style={{ padding: '8px 14px', borderRadius: 10, border: `1px solid ${theme.danger}`, background: '#fff', color: theme.danger, fontWeight: 700, fontSize: 12, cursor: cancelling ? 'wait' : 'pointer', opacity: cancelling ? 0.7 : 1 }}
            >
              {cancelling ? tt('ui.appt.cancelling') : tt('ui.appt.cancel')}
            </button>
          )}
        </div>
      ) : (
        <form onSubmit={openReview}>
          {services.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <label style={{ fontSize: 11.5, fontWeight: 800, color: theme.textMid, textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: 6 }}>{tt('ui.care.service')}</label>
              <select value={selectedService} onChange={e => setSelectedService(e.target.value)} required={services.length > 0} style={{ width: '100%', padding: '10px 12px', borderRadius: 12, border: `1px solid ${theme.border}`, background: '#fff', fontSize: 13, color: theme.navy }}>
                <option value="">{tx('ui.booking.selectService')}</option>
                {services.map(s => (
                  <option key={s.id} value={s.id}>{s.name} {bookingFeeText(s.price_kobo ?? (apptType === 'online' ? biz.online_consultation_fee : biz.physical_consultation_fee))} {s.duration_minutes ? `· ${s.duration_minutes} min` : ''}</option>
                ))}
              </select>
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
            <div style={{ flex: 1 }}>
              <Inp
                label={tx('ui.booking.date')}
                type="date"
                value={date}
                onChange={setDate}
                min={today}
                required
              />
            </div>
            <div style={{ flex: 1 }}>
              <Inp
                label={tx('ui.booking.yourName')}
                value={name}
                onChange={setName}
                placeholder={tx('ui.booking.fullName')}
                required
              />
            </div>
          </div>

          <Inp
            label={tx('ui.booking.phone')}
            type="tel"
            value={phone}
            onChange={setPhone}
            placeholder={tx('ui.booking.phoneExample')}
            required
            style={{ marginBottom: 10 }}
          />

          <Inp
            label={tx('ui.booking.email')}
            type="email"
            value={email}
            onChange={setEmail}
            placeholder="you@example.com"
            style={{ marginBottom: 10 }}
          />

          {biz.booking_type === 'both' && (
            <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
              {['physical', 'online'].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setApptType(t)}
                  style={{
                    flex: 1, padding: '8px 10px', borderRadius: 10, border: '1px solid',
                    borderColor: apptType === t ? theme.tealDeep : theme.border,
                    background: apptType === t ? theme.tealMist : '#fff',
                    color: apptType === t ? theme.tealDeep : theme.textMid,
                    fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  {t === 'physical' ? tt('ui.booking.inPerson') : tt('ui.booking.online')}
                </button>
              ))}
            </div>
          )}

          {feeKobo > 0 && (
            <div lang="en" style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
              {user ? (
                <>
                  <button type="button" onClick={() => setPayMethod('coins')} style={{ flex: 1, padding: '8px 10px', borderRadius: 10, border: '1px solid', borderColor: payMethod === 'coins' ? theme.tealDeep : theme.border, background: payMethod === 'coins' ? theme.tealMist : '#fff', color: payMethod === 'coins' ? theme.tealDeep : theme.textMid, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
                    Pay with CareCoins ({coinCost} coins)
                  </button>
                  <button type="button" onClick={() => setPayMethod('card')} style={{ flex: 1, padding: '8px 10px', borderRadius: 10, border: '1px solid', borderColor: payMethod === 'card' ? theme.tealDeep : theme.border, background: payMethod === 'card' ? theme.tealMist : '#fff', color: payMethod === 'card' ? theme.tealDeep : theme.textMid, fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
                    Pay with card
                  </button>
                </>
              ) : (
                <span style={{ fontSize: 12.5, color: theme.textMid, fontWeight: 600 }}>Booking fee ₦{(feeKobo / 100).toLocaleString()}. You pay securely by card once the business confirms.</span>
              )}
            </div>
          )}

          <p style={{ margin: '0 0 6px 0', fontSize: 11.5, fontWeight: 800, color: theme.textMid, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            {tt('ui.booking.preferredTime')} {availLoading && <span style={{ fontWeight: 400, textTransform: 'none', color: theme.textLight }}>({tt('ui.booking.loadingShort')})</span>}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }} role="group" aria-label={tx('ui.booking.slots')}>
            {slots.length === 0 && !availLoading && <span style={{ fontSize: 12.5, color: theme.textLight }}>{hasServiceSpecificSlots ? tt('ui.booking.noSlotsService') : tt('ui.booking.noSlots')}</span>}
            {availLoading && <span style={{ fontSize: 12.5, color: theme.textLight }}>{tt('ui.booking.loadingSlots')}</span>}
            {slots.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={slot === t}
                aria-label={tx('ui.booking.selectTime', { time: t })}
                onClick={() => setSlot(t)}
                style={{
                  padding: '7px 12px', borderRadius: 10, border: '1px solid',
                  borderColor: slot === t ? theme.tealDeep : theme.border,
                  background: slot === t ? theme.tealMist : '#fff',
                  color: slot === t ? theme.tealDeep : theme.textMid,
                  fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
                }}
              >
                {t}
              </button>
            ))}
          </div>

          <TealBtn type="submit" disabled={booking || slots.length === 0}>
            {tt('ui.booking.review')}
          </TealBtn>
        </form>
      )}
      {showReview && reviewData && (
        <div role="dialog" aria-modal="true" aria-label={tx('ui.booking.reviewDetails')} onClick={() => setShowReview(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, padding: 20, maxWidth: 420, width: '100%', boxShadow: '0 8px 32px rgba(0,0,0,0.18)' }}>
            <h3 style={{ margin: '0 0 4px 0', fontSize: 16, fontWeight: 800, color: theme.navy }}>{tt('ui.booking.reviewTitle')}</h3>
            <p lang="en" style={{ margin: '0 0 14px 0', fontSize: 12.5, color: theme.textLight }}>Please confirm details before paying. Price is fixed at booking time and won't change later.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16, padding: 12, borderRadius: 12, background: theme.bg, border: `1px solid ${theme.border}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}><span style={{ color: theme.textMid, fontWeight: 600 }}>{tt('ui.booking.business')}</span><span style={{ fontWeight: 700, color: theme.navy }}>{reviewData.businessName}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}><span style={{ color: theme.textMid, fontWeight: 600 }}>{tt('ui.care.service')}</span><span style={{ fontWeight: 700, color: theme.navy }}>{reviewData.serviceName}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}><span style={{ color: theme.textMid, fontWeight: 600 }}>{tt('ui.booking.date')}</span><span style={{ fontWeight: 700 }}>{reviewData.date}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}><span style={{ color: theme.textMid, fontWeight: 600 }}>{tt('ui.booking.time')}</span><span style={{ fontWeight: 700 }}>{reviewData.time}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, borderTop: `1px solid ${theme.border}`, paddingTop: 8 }}><span style={{ color: theme.textMid, fontWeight: 700 }}>{tt('ui.booking.price')}</span><span lang="en" style={{ fontWeight: 800, color: theme.tealDeep }}>{reviewData.priceLabel}</span></div>
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button ref={reviewCancelRef} onClick={() => setShowReview(false)} style={{ flex: 1, padding: '10px', borderRadius: 10, border: `1px solid ${theme.border}`, background: '#fff', color: theme.textMid, fontWeight: 700, cursor: 'pointer' }}>{tt('ui.booking.back')}</button>
              <button onClick={submitBooking} disabled={booking} style={{ flex: 1, padding: '10px', borderRadius: 10, border: 'none', background: theme.tealDeep, color: '#fff', fontWeight: 800, cursor: booking ? 'wait' : 'pointer', opacity: booking ? 0.7 : 1 }}>{booking ? tt('ui.booking.processing') : (reviewData.priceKobo > 0 ? <span lang="en">Pay Now</span> : tt('ui.booking.confirm'))}</button>
            </div>
            <p lang="en" style={{ margin: '10px 0 0 0', fontSize: 11, color: theme.textLight, textAlign: 'center' }}>{reviewData.priceKobo > 0 ? 'You will be redirected to secure payment. Your slot is held only after verified payment.' : 'Free booking. No payment is needed.'}</p>
          </div>
        </div>
      )}
    </Card>
  )
}

function BusinessProfile() {
  // A readable URL ("<name>-<id>", lib/seo/slugs.js) and a bare id open the same record.
  const { id: idParam } = useParams()
  const id = idFromParam(idParam) || idParam
  const navigate = useNavigate()
  const { user } = useAuth()
  const { isMobile } = useBreakpoint()
  const t = useT()
  const text = useText()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const [biz, setBiz] = useState(null)
  const [products, setProducts] = useState([])
  // Whether the business sells on the CareFind Shop (its online store is approved): then the profile links its store.
  const [sellsOnline, setSellsOnline] = useState(false)
  const [businessServices, setBusinessServices] = useState([])
  const [profileQuery, setProfileQuery] = useState('')
  const [reviews, setReviews] = useState([])
  const [reviewers, setReviewers] = useState({})
  const [loading, setLoading] = useState(true)
  // Title, description, canonical: the same page model the crawler page uses (lib/seo/pages.js).
  const seoPage = useMemo(() => (biz ? businessPage(appSiteUrl(), biz, { products, reviews }) : null), [biz, products, reviews])
  useSeoPage(seoPage, !loading)
  const [rating, setRating] = useState(5)
  const [comment, setComment] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const toast = useToast()
  const geo = useGeolocation()
  const userCoords = geo.coords

  async function loadAll() {
    setLoading(true)

    const bizData = await businessProfileRepository.getBusinessById(id)

    // Public eligibility, same rule the directory and the booking endpoint
    // enforce: the business must be approved (status 'active') and not opted
    // out of the public directory. A pending or suspended business reached by
    // a direct URL must not render as a live profile.
    if (!bizData || bizData.status !== 'active' || bizData.visible_on_carefind === false) {
      setBiz(null)
      setSellsOnline(false)
      setProducts([])
      setBusinessServices([])
      setReviews([])
      setLoading(false)
      return
    }

    // Not awaited: the store link is extra and must not hold up (or fail) the profile.
    shopRepository.isStoreOpen(bizData.id).then(setSellsOnline).catch((err) => {
      console.warn('[business-profile] could not check whether the business sells online', err)
      setSellsOnline(false)
    })

    const productData = await businessProfileRepository.getBusinessProducts(id)

    // list_on_carefind may be NULL on legacy CareHub rows — treat anything but
    // an explicit false as listed, matching MedMarket search semantics.
    const listed = productData.filter((p) => p.list_on_carefind !== false)

    // Only hide products explicitly out of stock (stock may be null for some listings)
    const visibleProducts = listed.filter((p) => p.stock == null || p.stock > 0)

    const visibleServices = await businessProfileRepository.getBusinessServices(id, { showPrices: bizData?.show_prices !== false })

    const rv = await businessProfileRepository.getBusinessReviews(id)

    // Reviewer names (separate query so it works without a FK join)
    const userIds = [...new Set(rv.map((r) => r.user_id).filter(Boolean))]
    if (userIds.length) {
      setReviewers(await businessProfileRepository.getReviewerProfiles(userIds))
    } else {
      setReviewers({})
    }

    setBiz(bizData)
    setProducts(visibleProducts)
    setBusinessServices(visibleServices)
    setReviews(rv)
    setLoading(false)
  }

  useEffect(() => {
    loadAll()
    // eslint-disable-next-line
  }, [id])

  async function handleSubmitReview(e) {
    e.preventDefault()
    if (!user) return
    setSubmitting(true)

    try {
      await businessProfileRepository.createReview(id, user.id, rating, comment)
      // Issue #7: business reviews emitted no notification. The recipient is
      // whoever claimed the business, not a profile with this id.
      const sent = await notifyReview(supabase, {
        kind: 'business', actorId: user.id, businessId: id, rating, link: `/business/${id}`,
      })
      if (!sent.sent) console.warn('[review] no notification sent', sent.reason)
      setComment('')
      setRating(5)
      toast.show(text('ui.biz.reviewPosted'))
      loadAll()
    } catch (error) {
      console.error('Review error:', error)
      toast.show(text('ui.biz.reviewFailed', { error: error.message }))
    }
    setSubmitting(false)
  }

  if (loading) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 20, maxWidth: 560, margin: '0 auto' }}>
      <CardSkeleton />
      <CardSkeleton />
      <CardSkeleton />
    </div>
  )
  if (!biz) return <Empty icon={<Building2 size={44} color={theme.gray300} strokeWidth={1.5} />} message={t('ui.biz.notListed')} action={text('ui.biz.backToSearch')} onAction={() => navigate('/search')} />

  const avgRating = reviews.length
    ? (reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length).toFixed(1)
    : null

  const ratingBreakdown = [5, 4, 3, 2, 1].map((n) => ({
    star: n,
    count: reviews.filter((r) => r.rating === n).length,
    pct: reviews.length ? Math.round((reviews.filter((r) => r.rating === n).length / reviews.length) * 100) : 0,
  }))

  // Directions button: an external navigation handoff (no API key) built from the
  // location saved in CareHub Settings (lib/geo.js: a valid pair only, never the
  // old (0, 0) placeholder); without one, the business-supplied map URL; without
  // either, no button.
  const bizCoords = coordsFrom(biz)
  const mapHref = googleDirectionsUrl(bizCoords) || biz.maps_link || null

  // Map preview and travel time on request (docs/architecture/CareFind-Geospatial-Services.md §6). The route endpoint
  // looks the facility's location up again by id; the map only draws what it returns.
  const routePanel = (
    <FacilityDirections
      facility={bizCoords ? { kind: 'business', id: biz.id, name: biz.name, ...bizCoords } : { kind: 'business', id: biz.id, name: biz.name }}
      location={geo}
      mapsLink={biz.maps_link || null}
    />
  )

  // Website field accepts bare domains or handles — normalize to a usable href
  const websiteHref = biz.website && (biz.website.startsWith('http') ? biz.website : 'https://' + biz.website)

  // Business-type icons, matching CareHub's `businessLucideIcon()` vocabulary
  // so the same business type reads the same in both products.
  const TYPE_ICON = { pharmacy: PillIcon, hospital: Hospital, dental: Smile, optical: Eye, wellness: Leaf, skincare: Sparkles }
  const TypeIcon = TYPE_ICON[biz.business_type] || Store

  const lowerQuery = profileQuery.trim().toLowerCase()
  const filteredProducts = !lowerQuery
    ? products
    : products.filter((p) => (p.name && p.name.toLowerCase().includes(lowerQuery)) || (p.generic_name && p.generic_name.toLowerCase().includes(lowerQuery)))
  const filteredServices = !lowerQuery
    ? businessServices
    : businessServices.filter((s) => s.name && s.name.toLowerCase().includes(lowerQuery))
  const totalFilteredCount = filteredProducts.length + filteredServices.length
  const totalUnfilteredCount = products.length + businessServices.length

  // Desktop only: the hero's key facts + primary actions, as a persistent
  // sidebar card instead of a one-time scroll-past block (LAYOUTS.md's
  // "Profile Detail" template — "trust signal and primary action both above
  // the fold" holds even better on desktop as a sticky panel, since the main
  // column here is a long scroll of products + reviews).
  const sidebarContent = (
    <StickySidebar width={300}>
      <SidebarSection title={t('ui.biz.atAGlance')}>
        <div style={{ display: 'flex', gap: 8 }}>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <p style={{ margin: 0, fontSize: 18, fontWeight: 900, color: theme.navy }}>{avgRating || t('ui.biz.noRating')}</p>
            <p style={{ margin: 0, fontSize: 10.5, color: theme.textLight, fontWeight: 700 }}>{t('ui.biz.avgRating')}</p>
          </div>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <p style={{ margin: 0, fontSize: 18, fontWeight: 900, color: theme.navy }}>{reviews.length}</p>
            <p style={{ margin: 0, fontSize: 10.5, color: theme.textLight, fontWeight: 700 }}>{t('ui.biz.reviews')}</p>
          </div>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <p style={{ margin: 0, fontSize: 18, fontWeight: 900, color: theme.navy }}>{products.length}</p>
            <p style={{ margin: 0, fontSize: 10.5, color: theme.textLight, fontWeight: 700 }}>{t('ui.biz.products')}</p>
          </div>
        </div>
      </SidebarSection>

      <SidebarSection title={t('ui.compare.contact')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 14 }}>
          <p style={{ margin: 0, fontSize: 13, color: theme.textMid }}>{biz.address}</p>
          {biz.hours && <p style={{ margin: 0, color: theme.textLight, fontSize: 12 }}>{t('ui.biz.hours', { hours: biz.hours })}</p>}
          {biz.phone && <p style={{ margin: 0, color: theme.textMid, fontSize: 13 }}>{t('ui.biz.phone', { phone: biz.phone })}</p>}
          {websiteHref && (
            <p style={{ margin: 0, fontSize: 12.5, overflowWrap: 'anywhere' }}>
              <a href={websiteHref} target="_blank" rel="noreferrer" style={{ color: theme.tealDeep, textDecoration: 'none', fontWeight: 700 }}>{biz.website}</a>
            </p>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {mapHref && (
            <a
              href={mapHref}
              target="_blank"
              rel="noreferrer"
              style={{ textAlign: 'center', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '11px 16px', background: theme.tealDeep, color: '#fff', borderRadius: 12, textDecoration: 'none', fontSize: 13.5, fontWeight: 700, boxSizing: 'border-box' }}
            >
              {t('ui.common.directions')}
            </a>
          )}
          {sellsOnline && (
            <Link
              to={storePath(biz.id)}
              style={{ textAlign: 'center', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '11px 16px', background: theme.tealMist, color: theme.tealDeep, borderRadius: 12, textDecoration: 'none', fontSize: 13.5, fontWeight: 700, boxSizing: 'border-box' }}
            >
              {t('ui.biz.shopOnline')}
            </Link>
          )}
        </div>
        {routePanel && <div style={{ marginTop: 12 }}>{routePanel}</div>}
      </SidebarSection>
    </StickySidebar>
  )

  const bodyContent = (
    <div style={isMobile ? { fontFamily: theme.fontFamily, maxWidth: 480, margin: '0 auto', paddingBottom: 40 } : { fontFamily: theme.fontFamily }}>
      {/* A plain header, not role="img": an image role would hide the h1 and the Back link from screen readers.
          The cover is the business's own photo or the brand gradient alone, never a stock photo from another site.
          No "Verified" claim: `businesses` stores no verification evidence (CAREFIND_PRODUCT_TRANSFORMATION.md §12). */}
      <header style={{
        background: biz.cover_url
          ? `linear-gradient(135deg, ${theme.deepTeal}E6 0%, ${theme.tealDeep}D9 100%), url(${JSON.stringify(String(biz.cover_url))}) center/cover`
          : `linear-gradient(135deg, ${theme.deepTeal} 0%, ${theme.tealDeep} 100%)`,
        color: '#fff', position: 'relative', overflow: 'hidden',
        ...(isMobile
          ? { padding: '20px 20px 26px 20px', borderRadius: '0 0 28px 28px' }
          : { padding: '28px 32px', borderRadius: theme.radius.xl, marginBottom: 20 }),
      }}>
        <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse at 50% 30%, rgba(255,255,255,0.06) 0%, transparent 60%)', pointerEvents: 'none' }} />
        <div style={{ position: 'relative', zIndex: 1 }}>
          {isMobile && (
            <Link to="/search" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'rgba(255,255,255,0.82)', textDecoration: 'none', fontSize: 13, fontWeight: 700, marginBottom: 14 }}>
              <ArrowLeft size={15} aria-hidden="true" /> {t('ui.biz.backToSearch')}
            </Link>
          )}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderRadius: 999, background: 'rgba(255,255,255,0.14)', border: '1px solid rgba(255,255,255,0.18)', color: 'rgba(255,255,255,0.92)', fontSize: 11, fontWeight: 700, letterSpacing: '0.03em', backdropFilter: 'blur(6px)', marginBottom: 12 }}>
            {t('ui.biz.listed')}{biz.business_type ? ` · ${biz.business_type}` : ''}{biz.city ? ` · ${biz.city}` : ''}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 4 }}>
            <span style={{
              width: 52, height: 52, borderRadius: theme.radius.lg, background: 'rgba(255,255,255,0.14)', border: '1px solid rgba(255,255,255,0.18)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, overflow: 'hidden', backdropFilter: 'blur(6px)', boxShadow: '0 4px 16px rgba(0,0,0,0.12)'
            }}>
              {biz.logo_url
                ? <img src={biz.logo_url} alt={`${biz.name} logo`} width={52} height={52} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={e => { e.currentTarget.style.display = 'none' }} />
                : <TypeIcon size={24} aria-hidden="true" />}
            </span>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ fontSize: isMobile ? 20 : 24, fontWeight: 900, margin: '0 0 3px 0', letterSpacing: '-0.02em', lineHeight: 1.15, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>{biz.name}</h1>
              <p style={{ margin: 0, fontSize: 12.5, color: 'rgba(255,255,255,0.78)', textTransform: 'capitalize', fontWeight: 600 }}>
                {biz.business_type} · {biz.city}, {biz.state} {biz.hours ? `· ${biz.hours}` : ''}
              </p>
            </div>
          </div>

          {isMobile && (
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <div style={{ flex: 1, background: 'rgba(255,255,255,0.13)', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 16, padding: '12px 12px', textAlign: 'center', backdropFilter: 'blur(6px)' }}>
                <p style={{ margin: 0, fontSize: 18, fontWeight: 900 }}>{avgRating || t('ui.biz.noRating')}</p>
                <p style={{ margin: 0, fontSize: 10.5, color: 'rgba(255,255,255,0.72)', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{t('ui.biz.avgRating')}</p>
              </div>
              <div style={{ flex: 1, background: 'rgba(255,255,255,0.13)', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 16, padding: '12px 12px', textAlign: 'center', backdropFilter: 'blur(6px)' }}>
                <p style={{ margin: 0, fontSize: 18, fontWeight: 900 }}>{reviews.length}</p>
                <p style={{ margin: 0, fontSize: 10.5, color: 'rgba(255,255,255,0.72)', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{t('ui.biz.reviews')}</p>
              </div>
              <div style={{ flex: 1, background: 'rgba(255,255,255,0.13)', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 16, padding: '12px 12px', textAlign: 'center', backdropFilter: 'blur(6px)' }}>
                <p style={{ margin: 0, fontSize: 18, fontWeight: 900 }}>{products.length}</p>
                <p style={{ margin: 0, fontSize: 10.5, color: 'rgba(255,255,255,0.72)', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{t('ui.biz.products')}</p>
              </div>
            </div>
          )}
        </div>
      </header>

      <div style={isMobile ? { padding: '20px 20px 0 20px' } : {}}>
        {isMobile && (
          <>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 14 }}>
              <p style={{ margin: 0, fontSize: 13.5, color: theme.textMid }}>{biz.address}</p>
              {biz.hours && <p style={{ margin: 0, color: theme.textLight, fontSize: 12.5 }}>{t('ui.biz.hours', { hours: biz.hours })}</p>}
              {biz.phone && <p style={{ margin: 0, fontSize: 13.5, color: theme.textMid }}>{t('ui.biz.phone', { phone: biz.phone })}</p>}
              {websiteHref && (
                <p style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>
                  <a href={websiteHref} target="_blank" rel="noreferrer" style={{ color: theme.tealDeep, textDecoration: 'none', fontWeight: 700 }}>{biz.website}</a>
                </p>
              )}
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 24 }}>
              {mapHref && (
                <a
                  href={mapHref}
                  target="_blank"
                  rel="noreferrer"
                  style={{ flex: 1, textAlign: 'center', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '11px 16px', background: theme.tealDeep, color: '#fff', borderRadius: 14, textDecoration: 'none', fontSize: 13.5, fontWeight: 700, boxSizing: 'border-box' }}
                >
                  {t('ui.common.directions')}
                </a>
              )}
              {sellsOnline && (
                <Link
                  to={storePath(biz.id)}
                  style={{ flex: 1, textAlign: 'center', minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '11px 16px', background: theme.tealMist, color: theme.tealDeep, borderRadius: 14, textDecoration: 'none', fontSize: 13.5, fontWeight: 700, boxSizing: 'border-box' }}
                >
                  {t('ui.biz.shopOnline')}
                </Link>
              )}
            </div>
            {routePanel}
          </>
        )}

        {biz.description && (
          <>
            <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 8px 0' }}>
              {t('ui.biz.about')}
            </p>
            <Card style={{ padding: 14, marginBottom: 26 }}>
              <p style={{ margin: 0, fontSize: 13.5, color: theme.textMid, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{biz.description}</p>
            </Card>
          </>
        )}

        <BookingCard biz={biz} />

        {biz.booking_enabled && <PatientAppointmentLookup bizId={biz.id} />}

        <div style={{ marginBottom: 16 }}>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <SearchIcon size={16} color={theme.textLight} aria-hidden="true" style={{ position: 'absolute', left: 12, pointerEvents: 'none' }} />
            <input
              aria-label={text('ui.biz.searchHere')}
              placeholder={text('ui.biz.searchHere')}
              value={profileQuery}
              onChange={(e) => setProfileQuery(e.target.value)}
              style={{
                width: '100%',
                padding: '11px 12px 11px 36px',
                borderRadius: 12,
                border: `1px solid ${theme.border}`,
                fontSize: 13,
                fontFamily: theme.fontFamily,
                background: '#fff',
                boxSizing: 'border-box',
                outline: 'none',
              }}
            />
          </div>
          <div aria-live="polite" style={{ marginTop: 6, fontSize: 12, color: theme.textLight }}>
            {profileQuery.trim() ? text(totalFilteredCount === 1 ? 'ui.biz.foundOne' : 'ui.biz.foundMany', { count: totalFilteredCount }) : text('ui.biz.items', { count: totalUnfilteredCount })}
          </div>
        </div>

        {totalFilteredCount === 0 ? (
          <Empty icon={<PillIcon size={40} color={theme.gray300} strokeWidth={1.5} />} message={t('ui.biz.nothingHere')} />
        ) : (
          <>
            <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 12px 0' }}>
              {t('ui.biz.availableProducts')}
            </p>
            {/* Where distances are measured from is chosen in the "Map and directions" panel. */}
            {!bizCoords && <p role="note" style={{ fontSize: 12, color: theme.textMid, margin: '0 0 12px 0' }}>{t('ui.biz.noLocation')}</p>}
            {filteredProducts.length === 0 ? (
              <p style={{ fontSize: 12.5, color: theme.textLight, margin: '0 0 16px 0' }}>{t('ui.biz.noMatchingProducts')}</p>
            ) : (
              <div style={isMobile
                ? { display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }
                : { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 10, marginBottom: 16 }}>
                {filteredProducts.map((p) => (
                  <Link key={p.id} to={`/drug/${encodeURIComponent(p.name)}`} style={{ textDecoration: 'none' }}>
                    <Card style={{ padding: 13, display: 'flex', gap: 12, alignItems: 'center' }}>
                      {p.image_url
                        ? <div style={{ width: 44, height: 44, borderRadius: 10, background: `url(${p.image_url}) center/cover`, flexShrink: 0 }} />
                        : <div style={{
                            width: 44, height: 44, borderRadius: theme.radius.md, flexShrink: 0,
                            background: theme.tealMist, color: theme.tealDeep,
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                          }}><PillIcon size={21} aria-hidden="true" /></div>}
                      <div style={{ flex: 1 }}>
                        <p style={{ margin: '0 0 2px 0', fontWeight: 700, fontSize: 14, color: theme.navy }}>{p.name}</p>
                        {p.generic_name && <p style={{ margin: '0 0 2px 0', color: theme.textLight, fontSize: 12, fontStyle: 'italic' }}>{p.generic_name}</p>}
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 3 }}>
                          {p.sale_type && <Pill label={p.sale_type === 'retail' ? 'Retail' : (p.sale_type === 'distributor' ? 'Distributor' : 'Wholesale')} type={p.sale_type === 'retail' ? 'teal' : 'purple'} style={{ fontSize: 9.5, textTransform: 'uppercase' }} />}
                          {p.min_purchase && <Pill label={`Min ${p.min_purchase} ${p.price_unit || ''}${p.min_purchase > 1 ? 's' : ''}`} type="gray" style={{ fontSize: 9.5 }} />}
                          {(() => { const dist = distanceLabel(p, userCoords); return dist ? <Pill label={dist} type="gray" style={{ fontSize: 9.5 }} /> : null })()}
                        </div>
                        <p style={{ margin: '3px 0 0 0', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: theme.tealDeep, fontWeight: 700 }}>
                          <Star size={11} aria-hidden="true" /> {t('ui.search.seeReviews')}
                        </p>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        {canShowPrice(p)
                          ? <>
                              <p style={{ margin: 0, fontSize: 14, fontWeight: 900, color: theme.tealDeep }}>₦{Number(p.price).toLocaleString()}</p>
                              {p.price_unit && <p style={{ margin: 0, fontSize: 10, color: theme.textLight }}>per {p.price_unit}</p>}
                            </>
                          : <p style={{ margin: 0, fontSize: 12, fontWeight: 700, color: theme.textLight }}>{noPriceLabel(p)}</p>}
                        {p.stock != null && <div style={{ marginTop: 4 }}><StockAvailability product={p} align="right" /></div>}
                      </div>
                    </Card>
                  </Link>
                ))}
              </div>
            )}

            <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 12px 0' }}>
              {t('ui.biz.services')}
            </p>
            {filteredServices.length === 0 ? (
              <p style={{ fontSize: 12.5, color: theme.textLight, margin: '0 0 26px 0' }}>{profileQuery.trim() ? t('ui.biz.noMatchingServices') : t('ui.biz.noServices')}</p>
            ) : (
              <div style={isMobile
                ? { display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 26 }
                : { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 10, marginBottom: 26 }}>
                {filteredServices.map((s) => (
                  <Card key={s.id} style={{ padding: 13, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ flex: 1 }}>
                      <p style={{ margin: '0 0 2px 0', fontWeight: 700, fontSize: 14, color: theme.navy }}>{s.name}</p>
                      {s.duration_minutes && <p style={{ margin: 0, fontSize: 11.5, color: theme.textLight }}>{s.duration_minutes} min</p>}
                      <p style={{ margin: '2px 0 0', fontSize: 11.5, color: availabilityLabel(s).tone === 'confirmed' ? theme.tealDeep : theme.textLight }}>{availabilityLabel(s).text}</p>
                      {/* Referral navigation (8.3): where this provider cannot deliver the service, point to others. */}
                      {alternativesPath(s) && (
                        <Link to={alternativesPath(s)} style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, fontSize: 12.5, fontWeight: 700, color: theme.tealDeep }}>
                          {t('ui.biz.findAnother', { service: s.name })}
                        </Link>
                      )}
                    </div>
                    <div style={{ textAlign: 'right', maxWidth: '45%' }}>
                      <p style={{ margin: 0, fontSize: s.price_type === 'fixed' || s.price_type === 'starting_from' || s.price_type === 'range' ? 14 : 12, fontWeight: 800, color: theme.tealDeep }}>{priceLabel(s)}</p>
                      {priceNote(s) && <p style={{ margin: '2px 0 0', fontSize: 11, color: theme.textLight }}>{priceNote(s)}</p>}
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </>
        )}

        <div style={{ marginBottom: 14 }}><SaveFacilityButton user={user} businessId={biz.id} /></div>
        <FacilityRecords businessId={biz.id} />

        <p style={{ fontSize: 11, fontWeight: 800, color: theme.tealDeep, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 12px 0' }}>
          {t('ui.biz.reviews')}
        </p>

        {reviews.length > 0 && (
          <Card style={{ padding: 14, marginBottom: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <span style={{ fontSize: 28, fontWeight: 900, color: theme.navy }}>{avgRating}</span>
              <div>
                <Stars value={Number(avgRating)} size={15} />
                <p style={{ margin: 0, fontSize: 11.5, color: theme.textLight }}>{reviews.length} review{reviews.length !== 1 ? 's' : ''} from users</p>
              </div>
            </div>

            {ratingBreakdown.map((r) => (
              <div key={r.star} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11.5, color: theme.textMid, width: 26 }}>
                  {r.star}<Star size={11} color={theme.warning} fill={theme.warning} aria-hidden="true" />
                </span>
                <div style={{ flex: 1, height: 6, background: theme.bg, borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ width: `${r.pct}%`, height: '100%', background: r.star >= 4 ? theme.success : r.star === 3 ? theme.warning : theme.alert, borderRadius: 4 }} />
                </div>
                <span style={{ fontSize: 11, color: theme.textLight, width: 24 }}>{r.count}</span>
              </div>
            ))}
          </Card>
        )}

        {reviews.length > 0 && (() => {
          const { positive, negative, neutral, themes } = getSentimentSummary(reviews)
          return (
            <Card style={{ padding: 14, marginBottom: 16 }}>
              <p style={{ margin: '0 0 10px 0', fontSize: 12, fontWeight: 800, color: theme.textMid, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{t('ui.biz.sentiment')}</p>
              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <div style={{ flex: 1, background: theme.tealMist, borderRadius: 12, padding: '10px 8px', textAlign: 'center' }}>
                  <p style={{ margin: 0, fontSize: 16, fontWeight: 900, color: theme.success }}>{positive.length}</p>
                  <p style={{ margin: 0, fontSize: 10.5, color: theme.success, fontWeight: 700 }}>{t('ui.biz.positive')}</p>
                </div>
                <div style={{ flex: 1, background: theme.amberSoft, borderRadius: 12, padding: '10px 8px', textAlign: 'center' }}>
                  <p style={{ margin: 0, fontSize: 16, fontWeight: 900, color: theme.warning }}>{neutral.length}</p>
                  <p style={{ margin: 0, fontSize: 10.5, color: theme.warning, fontWeight: 700 }}>{t('ui.biz.neutral')}</p>
                </div>
                <div style={{ flex: 1, background: theme.dangerBg, borderRadius: 12, padding: '10px 8px', textAlign: 'center' }}>
                  <p style={{ margin: 0, fontSize: 16, fontWeight: 900, color: theme.alert }}>{negative.length}</p>
                  <p style={{ margin: 0, fontSize: 10.5, color: theme.alert, fontWeight: 700 }}>{t('ui.biz.negative')}</p>
                </div>
              </div>
              {themes.length > 0 && (
                <>
                  <p style={{ margin: '0 0 6px 0', fontSize: 11, fontWeight: 800, color: theme.textMid, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{t('ui.biz.themes')}</p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {themes.map((t) => <Pill key={t} label={t} type="gray" style={{ fontSize: 12, fontWeight: 600 }} />)}
                  </div>
                </>
              )}
            </Card>
          )
        })()}

        {user ? (
          <form onSubmit={handleSubmitReview} style={{ marginBottom: 18, border: `1px solid ${theme.border}`, borderRadius: theme.radius.lg, padding: 14, background: theme.cardBg, boxShadow: theme.elevation[1] }}>
            <div style={{ marginBottom: 10 }}>
              <StarPicker value={rating} onChange={setRating} />
            </div>
            <Textarea
              value={comment}
              onChange={setComment}
              placeholder={text('ui.biz.shareExperience')}
              rows={3}
            />
            <TealBtn type="submit" disabled={submitting} style={{ marginTop: 10 }}>
              {submitting ? t('ui.biz.posting') : t('ui.biz.postReview')}
            </TealBtn>
          </form>
        ) : (
          <p style={{ color: theme.textLight, fontSize: 13, marginBottom: 18 }}>
            <Link to="/login" style={{ color: theme.tealDeep, fontWeight: 700 }}>{t('ui.nav.logIn')}</Link> {t('ui.biz.toReview')}
          </p>
        )}

        {reviews.length === 0 && <Empty icon={<Star size={40} color={theme.gray300} strokeWidth={1.5} />} message={t('ui.biz.noReviews')} />}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {reviews.map((r) => {
            const who = reviewers[r.user_id]
            const whoName = who?.full_name || who?.display_name || text('ui.biz.anonymousUser')
            return (
              <Card key={r.id} style={{ padding: 13 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  {r.user_id ? (
                    <Link to={`/u/${r.user_id}`} style={{ fontSize: 13, fontWeight: 800, color: theme.navy, textDecoration: 'none' }}>
                      {whoName}
                      {<VerifiedBadge profile={who} size={14} style={{ marginLeft: 4 }} />}
                    </Link>
                  ) : (
                    <span style={{ fontSize: 13, fontWeight: 800, color: theme.navy }}>{whoName}</span>
                  )}
                  <Stars value={r.rating} size={13} />
                </div>
                {r.comment && <p style={{ margin: 0, fontSize: 13.5, color: theme.textMid, lineHeight: 1.5 }}>{r.comment}</p>}
                <p style={{ margin: '4px 0 0 0', fontSize: 10.5, color: theme.textLight }}>
                  {new Date(r.created_at).toLocaleDateString()}
                </p>
              </Card>
            )
          })}
        </div>
      </div>
      <Toast msg={toast.msg} />
    </div>
  )

  if (isMobile) return bodyContent

  return (
    <AppShell
      user={user}
      myUsername={myUsername}
      myAvatar={myAvatar}
      unreadNotifs={unreadNotifs}
      rightSidebar={sidebarContent}
    >
      {bodyContent}
    </AppShell>
  )
}

export default BusinessProfile
