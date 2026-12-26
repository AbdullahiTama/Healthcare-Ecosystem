import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarCheck, CalendarDays, MapPin, Phone, Video } from 'lucide-react'
import { useAuth } from '../../providers/AuthContext'
import { theme } from '../../styles/theme'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useHeaderIdentity } from '../../hooks/useHeaderIdentity'
import AppShell from '../../components/layout/AppShell.jsx'
import BottomNav from '../../components/BottomNav.jsx'
import { Card, CardSkeleton, ConfirmDialog, Empty, ErrorState, Pill, Toast, useToast } from '../../components/ui'
import { businessPath } from '../../lib/seo/slugs.js'
import { useT, useText } from '../../i18n/LanguageContext.jsx'
import {
  PATIENT_CANCEL_HOURS, appointmentKind, cancelMyAppointment, fetchMyAppointments, formatWhen, isOpen, patientCanCancel,
  paymentCopy, splitAppointments, statusCopy,
} from './appointmentsApi'

// The patient's own appointments (CODE_AUDIT A149, programme §7 "Appointments"). Every state shown here is the
// server's; the screen never marks a booking confirmed, paid or refunded itself.
//
// Language: headings, buttons and empty states come from the catalogue (ui.appt.*). The appointment's status,
// payment, refund and cancellation-deadline statements stay English (lang="en") until a named reviewer checks them:
// a patient acts on them.

const PILL = { success: 'green', warning: 'amber', danger: 'red', neutral: 'gray' }
const TONE = { success: theme.success, warning: theme.warning, danger: theme.danger, neutral: theme.textMid }
const BOOKABLE_SEARCH = '/search?tab=businesses&bookable=1'

// Read by screen readers, not shown (the app has no shared utility class for this).
const SR_ONLY = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }

const safeHttpUrl = (u) => (/^https:\/\/[^\s]+$/i.test(String(u || '')) ? u : null)

function AppointmentCard({ a, onCancel, now }) {
  const t = useT()
  const text = useText()
  const status = statusCopy(a)
  const pay = paymentCopy(a)
  const biz = a.business
  const bizName = biz?.name || text('ui.appt.facility')
  const canCancel = patientCanCancel(a, now)
  const open = isOpen(a)
  const joinUrl = a.status === 'confirmed' && a.booking_type === 'online' ? safeHttpUrl(a.consultation_medium_link) : null
  const titleId = `appt-${a.id}-title`

  return (
    <li>
      <Card style={{ padding: 16 }}>
        <article aria-labelledby={titleId}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div style={{ minWidth: 0 }}>
              <h3 id={titleId} style={{ margin: 0, fontSize: 15, fontWeight: 800, color: theme.navy }}>{a.service || <span lang="en">Consultation</span>}</h3>
              {biz?.id ? (
                <Link to={businessPath(biz)} style={{ fontSize: 13.5, fontWeight: 700, color: theme.tealDeep }}>{bizName}</Link>
              ) : (
                <span style={{ fontSize: 13.5, fontWeight: 700, color: theme.textMid }}>{bizName}</span>
              )}
            </div>
            <span lang="en"><Pill label={status.label} type={PILL[status.tone]} /></span>
          </div>

          <dl style={{ margin: '12px 0 0', display: 'grid', gap: 6, fontSize: 13, color: theme.textMid }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <dt style={{ display: 'flex' }}><CalendarDays size={15} aria-hidden="true" /><span style={SR_ONLY}>{t('ui.appt.when')}</span></dt>
              <dd lang="en" style={{ margin: 0 }}>{formatWhen(a)} · {appointmentKind(a)}</dd>
            </div>
            {(biz?.city || biz?.state) && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <dt style={{ display: 'flex' }}><MapPin size={15} aria-hidden="true" /><span style={SR_ONLY}>{t('ui.appt.where')}</span></dt>
                <dd style={{ margin: 0 }}>{[biz.city, biz.state].filter(Boolean).join(', ')}</dd>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <dt style={SR_ONLY}>{t('ui.appt.payment')}</dt>
              <dd lang="en" style={{ margin: 0, color: TONE[pay.tone], fontWeight: 600 }}>{pay.text}</dd>
            </div>
          </dl>

          {status.detail && open && <p lang="en" style={{ margin: '10px 0 0', fontSize: 12.5, color: theme.textLight }}>{status.detail}</p>}

          {(joinUrl || open || biz?.phone) && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
              {joinUrl && (
                <a href={joinUrl} target="_blank" rel="noopener noreferrer" style={actionStyle(true)}>
                  <Video size={16} aria-hidden="true" /> {t('ui.appt.join')}
                </a>
              )}
              {open && biz?.phone && (
                <a href={`tel:${String(biz.phone).replace(/[^\d+]/g, '')}`} style={actionStyle(false)}>
                  <Phone size={16} aria-hidden="true" /> {t('ui.appt.callFacility', { name: bizName })}
                </a>
              )}
              {canCancel && (
                <button type="button" onClick={() => onCancel(a)} style={{ ...actionStyle(false), color: theme.danger, borderColor: theme.danger }}>
                  {t('ui.appt.cancel')}
                </button>
              )}
              {!open && biz?.id && (
                <Link to={businessPath(biz)} style={actionStyle(false)}>{t('ui.appt.bookAgain')}</Link>
              )}
            </div>
          )}
          {open && !canCancel && (
            <p lang="en" style={{ margin: '10px 0 0', fontSize: 12.5, color: theme.textLight }}>
              Less than {PATIENT_CANCEL_HOURS} hours to go. To change or cancel, contact the facility.
            </p>
          )}
        </article>
      </Card>
    </li>
  )
}

function actionStyle(primary) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 14px', borderRadius: 12,
    border: `1px solid ${primary ? theme.tealDeep : theme.border}`, background: primary ? theme.tealDeep : '#fff',
    color: primary ? '#fff' : theme.navy, fontWeight: 700, fontSize: 13, textDecoration: 'none', cursor: 'pointer',
    fontFamily: 'inherit', boxSizing: 'border-box',
  }
}

function Section({ id: name, title, items, now, onCancel }) {
  if (!items.length) return null
  const id = `appts-${name}`
  return (
    <section aria-labelledby={id} style={{ marginBottom: 24 }}>
      <h2 id={id} style={{ fontSize: 13, fontWeight: 800, color: theme.textMid, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 10px' }}>
        {title} ({items.length})
      </h2>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
        {items.map((a) => <AppointmentCard key={a.id} a={a} now={now} onCancel={onCancel} />)}
      </ul>
    </section>
  )
}

function refundLine(a) {
  if (a?.payment_status !== 'paid') return ''
  if (a.payment_channel === 'card') return ' The fee is refunded in full to your card once the payment provider confirms.'
  if (a.payment_channel === 'carecoins') return ' The fee is returned in full to your CareCoins.'
  return ' You paid the facility directly, so ask them about a refund.'
}

export default function MyAppointments() {
  const { user } = useAuth()
  const { isMobile } = useBreakpoint()
  const { myUsername, myAvatar, unreadNotifs } = useHeaderIdentity(user)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const t = useT()
  const text = useText()
  const [cancelling, setCancelling] = useState(null)
  const [busy, setBusy] = useState(false)

  const queryKey = ['my-appointments', user?.id]
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey,
    queryFn: fetchMyAppointments,
    enabled: Boolean(user?.id),
    staleTime: 30_000,
  })

  const now = new Date()
  const { upcoming, past } = splitAppointments(data || [], now)

  async function confirmCancel() {
    if (!cancelling) return
    setBusy(true)
    try {
      await cancelMyAppointment(cancelling.id)
      toast.show(text('ui.appt.cancelled'), { type: 'success' })
      setCancelling(null)
      await queryClient.invalidateQueries({ queryKey })
    } catch (err) {
      toast.show(err.message || text('ui.appt.cancelFailed'), { type: 'error' })
    }
    setBusy(false)
  }

  let content
  if (isLoading) {
    content = (
      <div aria-busy="true" aria-label={text('ui.appt.loading')} style={{ display: 'grid', gap: 10 }}>
        <CardSkeleton /><CardSkeleton /><CardSkeleton />
      </div>
    )
  } else if (isError) {
    content = <ErrorState message={error?.message || text('ui.appt.loadError')} onRetry={() => refetch()} />
  } else if (!upcoming.length && !past.length) {
    content = (
      <Card style={{ padding: 0 }}>
        <Empty
          icon={<CalendarCheck size={40} strokeWidth={1.5} color={theme.gray300} />}
          title={t('ui.appt.emptyTitle')}
          description={t('ui.appt.emptyBody')}
          action={text('ui.appt.emptyAction')}
          onAction={() => navigate(BOOKABLE_SEARCH)}
        />
      </Card>
    )
  } else {
    content = (
      <>
        <Section id="upcoming" title={t('ui.appt.upcoming')} items={upcoming} now={now} onCancel={setCancelling} />
        <Section id="past" title={t('ui.appt.past')} items={past} now={now} onCancel={setCancelling} />
        {data?.length >= 100 && (
          <p style={{ fontSize: 12.5, color: theme.textLight }}>{t('ui.appt.latest100')}</p>
        )}
      </>
    )
  }

  const body = (
    <div style={isMobile
      ? { fontFamily: theme.fontFamily, maxWidth: 480, margin: '0 auto', padding: '16px 16px calc(96px + env(safe-area-inset-bottom))', boxSizing: 'border-box' }
      : { fontFamily: theme.fontFamily, maxWidth: 680, margin: '0 auto' }}>
      <header style={{ marginBottom: 18 }}>
        <h1 style={{ fontSize: 24, fontWeight: 900, color: theme.navy, margin: '0 0 4px' }}>{t('ui.appt.title')}</h1>
        <p style={{ margin: 0, fontSize: 13.5, color: theme.textMid }}>
          {t('ui.appt.intro')}{isFetching && !isLoading ? <> {t('ui.appt.updating')}</> : null}
        </p>
      </header>
      <div aria-live="polite">{content}</div>
      {!isLoading && !isError && (
        <p style={{ marginTop: 18, fontSize: 12.5, color: theme.textLight, lineHeight: 1.5 }}>
          {t('ui.appt.lookupHint')}{' '}
          <Link to={BOOKABLE_SEARCH} style={{ color: theme.tealDeep, fontWeight: 700 }}>{t('ui.appt.bookNew')}</Link>
        </p>
      )}
      <ConfirmDialog
        show={Boolean(cancelling)}
        onClose={() => { if (!busy) setCancelling(null) }}
        onConfirm={confirmCancel}
        title={text('ui.appt.confirmTitle')}
        consequence={cancelling
          ? <span lang="en">{`${cancelling.service || 'Consultation'} at ${cancelling.business?.name || 'this facility'} on ${formatWhen(cancelling)} will be cancelled and the time released.${refundLine(cancelling)}`}</span>
          : ''}
        confirmLabel={text('ui.appt.cancel')}
        cancelLabel={text('ui.appt.keep')}
        busy={busy}
        busyLabel={text('ui.appt.cancelling')}
      />
      <Toast msg={toast.msg} type={toast.type} />
    </div>
  )

  if (isMobile) return <>{body}<BottomNav /></>
  return (
    <AppShell user={user} myUsername={myUsername} myAvatar={myAvatar} unreadNotifs={unreadNotifs}>
      {body}
    </AppShell>
  )
}
