// Every CareHub transactional email. One layout (../layout.js), every dynamic value escaped by the html tag, every
// link built from the environment. Subjects live in SUBJECTS so call sites stay consistent.

import { layout, html, paragraph, smallPrint, detailsTable, notice, itemsTable, siteLink, brandFor } from '../layout.js'
import { maskAccount } from '../../utils/formatters.js'

const APP = 'carehub'

export const CAREHUB_APP_URL = brandFor(APP).siteUrl

export const SUBJECTS = {
  registration_owner: 'CareHub: registration received',
  admin_new_registration: 'CareHub: new business registration pending review',
  business_approved: 'CareHub: your business has been approved',
  business_rejected: 'CareHub: application update',
  appointment_confirmed: 'CareHub: your appointment is confirmed',
  hospital_patient_message: 'CareHub: a message from your hospital',
  credit_reminder: 'CareHub: payment reminder',
  staff_welcome: 'CareHub: you have been invited',
  owner_setup: 'CareHub: verify your email and set your password',
  agent_approved: 'CareHub: referral agent application approved',
  agent_rejected: 'CareHub: referral agent application update',
  agent_affiliate_invite: 'CareHub: join the CareHub affiliate programme',
  affiliate_rate_changed: 'CareHub: your affiliate commission rate has changed',
  affiliate_terms_updated: 'CareHub: the affiliate terms and conditions have been updated',
  sms_ops_alert: 'CareHub: Bulk SMS needs attention',
  sms_credit_bought: 'CareHub: SMS credit bought from your business wallet',
}

const email = (options) => layout({ app: APP, ...options })
const hi = (name) => `Hi ${name || 'there'},`
const AFFILIATE_REASON = 'You are receiving this email because you are a CareHub affiliate.'
const IGNORE = 'If you did not ask for this, you can safely ignore this email.'

// ── Registration and review ──────────────────────────────────────────────────────────────────────────────────────────
export function registrationOwner({ businessName, ownerName, fullName, email: address } = {}) {
  return email({
    title: 'We have received your registration',
    preheader: 'Your CareHub application is under review.',
    body: [
      paragraph(html`${hi(ownerName || fullName)} thank you for registering <strong>${businessName || 'your business'}</strong> on CareHub.`),
      notice('info', html`Your application is <strong>under review</strong>. We will email you as soon as a decision is made, usually within 24 hours.`),
      detailsTable([['Business', businessName], ['Account email', address]]),
      smallPrint('You can sign in at any time to check the status of your application.'),
    ],
    cta: { href: siteLink(APP, '/login'), label: 'Sign in to CareHub' },
  })
}

export function adminNewRegistration({ businessName, ownerName, businessType, state, email: address } = {}) {
  return email({
    title: 'New business registration',
    preheader: `${businessName || 'A new business'} is waiting for review.`,
    body: [
      paragraph('A new business has registered and is waiting for your review.'),
      detailsTable([['Business name', businessName], ['Owner', ownerName], ['Business type', businessType], ['State', state], ['Email', address]]),
      notice('warn', 'This business cannot use CareHub until it is approved.'),
    ],
    cta: { href: siteLink(APP, '/login'), label: 'Open the admin panel' },
    reason: 'You are receiving this email because you are a CareHub administrator.',
  })
}

export function businessApproved({ businessName, ownerName, ownerEmail } = {}) {
  return email({
    title: 'Your business is approved',
    preheader: `${businessName || 'Your business'} is now live on CareHub.`,
    body: [
      paragraph(html`${hi(ownerName)} welcome to CareHub.`),
      notice('success', html`<strong>${businessName || 'Your business'}</strong> is now live on CareHub.`),
      paragraph('You can now sign in and use point of sale, inventory, client management and your CareFind listing.'),
      detailsTable([['Sign in at', CAREHUB_APP_URL], ['Email', ownerEmail], ['Password', 'The password you chose when you registered']]),
    ],
    cta: { href: siteLink(APP, '/login'), label: 'Go to your dashboard' },
  })
}

export function businessRejected({ businessName, ownerName, reason } = {}) {
  return email({
    title: 'An update on your application',
    preheader: 'An update on your CareHub application.',
    body: [
      paragraph(html`${hi(ownerName)} thank you for registering <strong>${businessName || 'your business'}</strong> on CareHub. After reviewing your application, we are unable to approve it at this time.`),
      reason ? notice('danger', html`<strong>Reason:</strong> ${reason}`) : '',
      paragraph('If you believe this is a mistake, or you would like to apply again, reply to this email and our team will help.'),
    ],
  })
}

export function businessSuspended({ businessName, ownerName, reason } = {}) {
  return email({
    title: 'Your account has been suspended',
    preheader: 'Your CareHub business account has been suspended.',
    body: [
      paragraph(html`${hi(ownerName)} your business <strong>${businessName || 'account'}</strong> has been suspended on CareHub.`),
      reason ? notice('danger', html`<strong>Reason:</strong> ${reason}`) : '',
      paragraph('If you have questions, or believe this is a mistake, reply to this email and our team will help.'),
    ],
  })
}

export function businessStatusUpdate({ businessName, ownerName, ownerEmail, status, reason } = {}) {
  if (status === 'active') return businessApproved({ businessName, ownerName, ownerEmail })
  if (status === 'rejected') return businessRejected({ businessName, ownerName, reason })
  if (status === 'suspended') return businessSuspended({ businessName, ownerName, reason })
  return email({
    title: 'Your application needs attention',
    preheader: 'Action is needed on your CareHub application.',
    body: [
      paragraph(html`${hi(ownerName)} your application for <strong>${businessName || 'your business'}</strong> needs your attention before we can continue.`),
      reason ? notice('warn', html`<strong>Details:</strong> ${reason}`) : '',
      paragraph('Sign in to see what is needed, or reply to this email for help.'),
    ],
    cta: { href: siteLink(APP, '/login'), label: 'Sign in to CareHub' },
  })
}

// ── Accounts ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function staffWelcome({ fullName, role, businessName, setupLink } = {}) {
  return email({
    title: `You have been invited to join ${businessName || 'a business on CareHub'}`,
    preheader: 'Set up your CareHub account.',
    body: [
      paragraph(html`${hi(fullName)} you have been added as <strong>${role || 'a team member'}</strong>${businessName ? html` at <strong>${businessName}</strong>` : ''} on CareHub.`),
      paragraph('Use the button below to choose your password and finish setting up your account.'),
      smallPrint('For your security this link can be used once and expires soon. If you were not expecting this invitation, you can safely ignore this email.'),
    ],
    cta: { href: setupLink || siteLink(APP, '/login'), label: 'Set up your account' },
    showLink: Boolean(setupLink),
  })
}

export function ownerSetup({ fullName, businessName, setupLink } = {}) {
  return email({
    title: 'Verify your email and choose a password',
    preheader: 'One step to finish creating your CareHub account.',
    body: [
      paragraph(html`${hi(fullName)} thanks for registering <strong>${businessName || 'your business'}</strong> on CareHub.`),
      paragraph('Confirm that this is your email address and choose a password. Your application is reviewed once you have done this.'),
      smallPrint(IGNORE),
    ],
    cta: { href: setupLink, label: 'Verify email and choose a password' },
  })
}

// Sent from a public endpoint, so it contains no text the requester typed (not even a name).
export function affiliateSetup({ setupLink, requestedAt } = {}) {
  return email({
    title: 'Verify your email to join the CareHub affiliate programme',
    preheader: 'Confirm your email and choose a password.',
    body: [
      paragraph('Someone, hopefully you, asked to join the CareHub affiliate programme with this email address.'),
      paragraph('Confirm the address and choose a password. You can then complete your application; an administrator reviews every application before a referral link is issued.'),
      smallPrint(`${requestedAt ? `You asked for this link at ${requestedAt} (Nigerian time). ` : ''}It works once and for 60 minutes. If you asked more than once, only the link in the newest email works. ${IGNORE}`),
    ],
    cta: { href: setupLink || siteLink(APP, '/affiliate'), label: 'Verify email and choose a password' },
    showLink: Boolean(setupLink),
  })
}

// Sent by the database when an affiliate's own rate changes (carehub_20270418). Keys are as stored in the outbox.
export function affiliateRateChanged({ name, previous_rate: previousRate, new_rate: newRate, effective_date: effectiveDate } = {}) {
  return email({
    title: 'Your affiliate commission rate has changed',
    preheader: newRate ? `Your commission rate is now ${newRate}.` : 'Your commission rate has changed.',
    body: [
      paragraph(html`${hi(name)} CareHub has updated the commission rate on your affiliate account.`),
      detailsTable([['Previous rate', previousRate], ['New rate', newRate], ['Effective from', effectiveDate]]),
      paragraph('The new rate applies to eligible payments recorded from now on. Commission already recorded keeps the rate it was earned at.'),
      smallPrint('Your dashboard and the affiliate terms show your current rate.'),
    ],
    cta: { href: siteLink(APP, '/affiliate'), label: 'Open your affiliate dashboard' },
    reason: AFFILIATE_REASON,
  })
}

// action: 'sign' when this affiliate still has to accept, otherwise 'read'.
export function affiliateTermsUpdated({ name, version, summary, action } = {}) {
  const sign = action === 'sign'
  return email({
    title: 'The affiliate terms have been updated',
    preheader: sign ? 'Please review and sign the updated terms.' : 'See what changed in the affiliate terms.',
    body: [
      paragraph(html`${hi(name)} CareHub has published an updated version of the Affiliate Programme Terms and Conditions.`),
      detailsTable([['Version', version], ['What changed', summary]]),
      sign
        ? notice('info', html`<strong>Your signature is needed.</strong> Sign in to your affiliate dashboard to read the updated terms, then accept and sign them.`)
        : paragraph('You do not need to sign again. You can read the updated terms on your affiliate dashboard.'),
    ],
    cta: { href: siteLink(APP, '/affiliate'), label: sign ? 'Review and sign' : 'Read the updated terms' },
    reason: AFFILIATE_REASON,
  })
}

// Sent by the database to the platform administrators when Bulk SMS needs attention (carehub_20270441). `lines` is one problem per
// part, "Severity: title: what to do", separated by ' || ' because the outbox refuses line breaks. Counts and codes only.
export function smsOpsAlert({ critical_count: critical, warning_count: warnings, lines, more_count: more } = {}) {
  const rows = String(lines || '').split(' || ').filter(Boolean).map((line) => {
    const m = /^(\w+): ([^:]+): (.+)$/s.exec(line)
    return m ? [`${m[1]}: ${m[2]}`, m[3]] : ['Alert', line]
  })
  const urgent = Number(critical) > 0
  return email({
    title: 'Bulk SMS needs attention',
    preheader: urgent ? 'Something is wrong that a person needs to deal with now.' : 'Something needs checking when you can.',
    body: [
      paragraph(`CareHub's own checks found ${Number(critical) || 0} critical and ${Number(warnings) || 0} other problem${Number(critical) + Number(warnings) === 1 ? '' : 's'} with Bulk SMS.`),
      detailsTable(rows),
      ...(Number(more) > 0 ? [paragraph(`And ${Number(more)} more.`)] : []),
      paragraph('In the admin console, open Bulk SMS, then Alerts, to see each one and what it affects.'),
      notice(urgent ? 'warn' : 'info', urgent ? 'You are reminded once a day until someone acknowledges a critical alert. An alert closes by itself when the problem ends.' : 'You are told once. The alert closes by itself when the problem ends.'),
    ],
    cta: { href: siteLink(APP, '/admin'), label: 'Open the admin console' },
    reason: 'You are receiving this email because you are a CareHub platform administrator.',
  })
}

// Sent by the database to the account owner after sms_pay_from_business_wallet (carehub_20270444). Money left the wallet, so it also
// says what to do if it was not them.
export function smsCreditBought({ business_name: business, paid, credit, reference, wallet_balance: wallet, sms_balance: sms } = {}) {
  return email({
    title: 'SMS credit bought from your business wallet',
    preheader: `${paid || 'Money'} was moved from your business wallet to your SMS balance.`,
    body: [
      paragraph('Your business wallet was used to buy Bulk SMS credit, confirmed with your withdrawal PIN.'),
      detailsTable([['Business', business], ['Paid', paid], ['SMS credit added', credit], ['Business wallet now', wallet], ['SMS balance now', sms], ['Reference', reference]]),
      notice('warn', 'If this was not you, change your password and your withdrawal PIN now, then reply to this email.'),
    ],
    cta: { href: siteLink(APP, '/dashboard/bulk-sms?tab=wallet'), label: 'Open your SMS wallet' },
  })
}

// Sent when a platform administrator invites a support team member. Link only, like affiliateSetup.
export function supportSetup({ setupLink } = {}) {
  return email({
    title: 'Set up your CareHub support desk account',
    preheader: 'Confirm your email and choose a password.',
    body: [
      paragraph('A CareHub administrator has added this email address to the CareHub support team.'),
      paragraph('Confirm the address and choose a password. You will then sign in to the support desk to read and answer customer requests.'),
      smallPrint(IGNORE),
    ],
    cta: { href: setupLink || siteLink(APP, '/support-desk'), label: 'Verify email and choose a password' },
    showLink: Boolean(setupLink),
  })
}

export function passwordReset({ fullName, resetLink } = {}) {
  return email({
    title: 'Reset your password',
    preheader: 'Use this link to choose a new CareHub password.',
    body: [
      paragraph(html`${hi(fullName)} we received a request to reset the password for your CareHub account. Use the button below to choose a new one.`),
      smallPrint(`For your security this link can be used once and works for 60 minutes. If you asked more than once, only the newest email works. ${IGNORE} Your password will not change.`),
    ],
    cta: { href: resetLink, label: 'Reset password' },
    showLink: true,
  })
}

export function emailVerification({ fullName, verifyLink } = {}) {
  return email({
    title: 'Confirm your email address',
    preheader: 'Confirm your email to finish setting up CareHub.',
    body: [
      paragraph(html`${hi(fullName)} please confirm that this is your email address so we can finish setting up your CareHub account.`),
      smallPrint(IGNORE),
    ],
    cta: { href: verifyLink, label: 'Confirm email address' },
    showLink: true,
  })
}

// ── Subscriptions ────────────────────────────────────────────────────────────────────────────────────────────────────
export function subscriptionCreated({ fullName, plan, businessName, expiryDate } = {}) {
  return email({
    title: 'Your subscription is active',
    preheader: `${plan || 'Your'} plan is now active.`,
    body: [
      paragraph(html`${hi(fullName)} your CareHub subscription is active. Thank you.`),
      detailsTable([['Plan', plan], ['Business', businessName], ['Renews or expires on', expiryDate]]),
    ],
    cta: { href: siteLink(APP, '/dashboard'), label: 'Go to your dashboard' },
  })
}

// One template for every plan reminder (api/cron/check-subscription-expiry.js). `stage` says where the plan is:
//   before_14 / before_7 / before_3 / before_1   counting down to expiry (the default, as before)
//   expired / grace_mid / grace_last              expired, within the 7-day grace period (graceEndDate given)
//   restricted                                    after the grace period: some features paused
//   lapsed                                        expired while restrictions are not switched on (no graceEndDate)
export function subscriptionExpiry({ fullName, plan, businessName, expiryDate, daysLeft, stage, graceEndDate } = {}) {
  const renew = { href: siteLink(APP, '/dashboard/settings'), label: 'Renew subscription' }
  const details = detailsTable([['Plan', plan], ['Business', businessName], ['Expired on', expiryDate], ['Restrictions from', graceEndDate]])
  const forBusiness = businessName ? html` for <strong>${businessName}</strong>` : ''

  if (stage === 'restricted') {
    return email({
      title: 'Some CareHub features are paused',
      preheader: 'Your plan has expired. Renew to add staff, branches and products again.',
      body: [
        paragraph(html`${hi(fullName)} the <strong>${plan || 'CareHub'}</strong> plan${forBusiness} expired on <strong>${expiryDate}</strong>, so some features are paused until it is renewed.`),
        details,
        notice('warn', 'Paused: adding staff, branches and products, imports and exports. Still working: the POS and sales, and all your records.'),
      ],
      cta: renew,
    })
  }
  if (stage === 'expired' || stage === 'grace_mid' || stage === 'grace_last') {
    const last = stage === 'grace_last'
    return email({
      title: last ? 'Restrictions start tomorrow' : 'Your subscription has expired',
      preheader: last ? 'Renew today to keep adding staff, branches and products.' : `Renew by ${graceEndDate || 'the end of your grace period'} to avoid restrictions.`,
      body: [
        paragraph(html`${hi(fullName)} the <strong>${plan || 'CareHub'}</strong> plan${forBusiness} expired on <strong>${expiryDate}</strong>. Everything keeps working until <strong>${graceEndDate}</strong>.`),
        details,
        notice('warn', 'If it is not renewed by then, adding staff, branches and products, imports and exports will be paused. Sales and your records are never affected.'),
      ],
      cta: renew,
    })
  }
  if (stage === 'lapsed') {
    return email({
      title: 'Your subscription has expired',
      preheader: `Your CareHub plan expired on ${expiryDate}.`,
      body: [
        paragraph(html`${hi(fullName)} the <strong>${plan || 'CareHub'}</strong> plan${forBusiness} expired on <strong>${expiryDate}</strong>.`),
        details,
        notice('warn', 'Renew to keep your account in good standing.'),
      ],
      cta: renew,
    })
  }

  const days = Number(daysLeft)
  const when = Number.isFinite(days) ? `in ${days} ${days === 1 ? 'day' : 'days'}` : 'soon'
  return email({
    title: 'Your subscription is about to expire',
    preheader: `Your CareHub plan expires ${when}.`,
    body: [
      paragraph(html`${hi(fullName)} the <strong>${plan || 'CareHub'}</strong> plan${forBusiness} expires <strong>${when}</strong>.`),
      detailsTable([['Plan', plan], ['Business', businessName], ['Expires on', expiryDate]]),
      notice('warn', 'Renew before it expires to keep using CareHub without interruption.'),
    ],
    cta: renew,
  })
}

// ── Orders, appointments and reminders ───────────────────────────────────────────────────────────────────────────────
export function purchaseConfirmed({ fullName, orderRef, items, totalNaira, businessName, deliveryAddress } = {}) {
  return email({
    title: 'Your purchase is confirmed',
    preheader: `Your order${businessName ? ` from ${businessName}` : ''} is confirmed.`,
    body: [
      paragraph(html`${hi(fullName)} thank you for shopping${businessName ? html` with <strong>${businessName}</strong>` : ''}. Here is your receipt.`),
      detailsTable([['Order reference', orderRef], ['Delivery address', deliveryAddress]]),
      itemsTable(items, { total: totalNaira == null ? null : Number(totalNaira) }),
    ],
    reason: 'You are receiving this email because you made a purchase from a business that uses CareHub.',
  })
}

const ORDER_STATUS = {
  shipped: { title: 'Your order is on its way', tone: 'info', text: 'Your order has been shipped.' },
  delivered: { title: 'Your order has been delivered', tone: 'success', text: 'Your order has been delivered.' },
  cancelled: { title: 'Your order has been cancelled', tone: 'danger', text: 'Your order has been cancelled.' },
  processing: { title: 'Your order is being prepared', tone: 'warn', text: 'Your order is being prepared.' },
}

export function orderStatusUpdate({ fullName, orderRef, status, businessName } = {}) {
  const state = ORDER_STATUS[status] || { title: 'An update on your order', tone: 'info', text: 'There is an update on your order.' }
  return email({
    title: state.title,
    preheader: `${state.text}${orderRef ? ` Order ${orderRef}.` : ''}`,
    body: [
      paragraph(hi(fullName)),
      notice(state.tone, state.text),
      detailsTable([['Order reference', orderRef], ['Business', businessName]]),
    ],
    cta: orderRef ? { href: siteLink(APP, `/orders/${encodeURIComponent(orderRef)}`), label: 'View order' } : undefined,
    reason: 'You are receiving this email because you made a purchase from a business that uses CareHub.',
  })
}

export function appointmentConfirmed({ fullName, businessName, service, date, time, staffName } = {}) {
  return email({
    title: 'Your appointment is confirmed',
    preheader: `${businessName || 'Your appointment'}${date ? ` on ${date}` : ''}${time ? ` at ${time}` : ''}.`,
    body: [
      paragraph(html`${hi(fullName)} your appointment has been booked.`),
      detailsTable([['Business', businessName], ['Service', service || 'Consultation'], ['Date', date], ['Time', time], ['With', staffName || 'To be assigned']]),
      smallPrint('If you need to change or cancel, please contact the business directly.'),
    ],
    reason: 'You are receiving this email because an appointment was booked for you with a business that uses CareHub.',
  })
}

// A hospital's message to a patient (carehub_20270219). The payload is the database's own: the hospital's name and a
// sentence written from fixed wording (hospital_comm_body). It never holds clinical content, and this template adds
// none: no link to records, no details table.
export function hospitalPatientMessage({ facility_name: facilityName, message } = {}) {
  return email({
    title: `A message from ${facilityName || 'your hospital'}`,
    preheader: message || '',
    body: [
      paragraph(html`${message || ''}`),
      smallPrint('Please do not reply to this email. Contact the hospital directly about your care.'),
    ],
    reason: 'You are receiving this email because you agreed to hear from this hospital by email. You can ask the hospital to stop at any time.',
  })
}

export function creditReminder({ clientName, businessName, amount, dueDate } = {}) {
  return email({
    title: 'Payment reminder',
    preheader: 'You have an outstanding balance.',
    body: [
      paragraph(html`${hi(clientName)} this is a friendly reminder that you have an outstanding balance${businessName ? html` with <strong>${businessName}</strong>` : ''}.`),
      detailsTable([['Amount due', amount], ['Due date', dueDate], ['Business', businessName]]),
      paragraph('Please contact the business to settle your account. If you have already paid, you can ignore this email.'),
    ],
    reason: 'You are receiving this email because a business that uses CareHub has an account in your name.',
  })
}

// ── Referral agents ──────────────────────────────────────────────────────────────────────────────────────────────────
export function agentApproved({ agentName, agentEmail, referralCode, city, area } = {}) {
  return email({
    title: 'Your application is approved',
    preheader: 'Welcome to the CareHub referral programme.',
    body: [
      paragraph(html`${hi(agentName)} your referral agent application has been approved. Welcome to the programme.`),
      detailsTable([['Referral code', referralCode], ['Email', agentEmail], ['Coverage', [city, area].filter(Boolean).join(', ')]]),
      smallPrint('Questions? Reply to this email and we will help.'),
    ],
    cta: { href: siteLink(APP, '/login'), label: 'Sign in to CareHub' },
  })
}

export function agentRejected({ agentName, reason } = {}) {
  return email({
    title: 'An update on your application',
    preheader: 'An update on your CareHub referral application.',
    body: [
      paragraph(html`${hi(agentName)} thank you for your interest in the CareHub referral programme. After review, we are unable to approve your application at this time.`),
      reason ? notice('danger', html`<strong>Reason:</strong> ${reason}`) : '',
    ],
  })
}

// Sent to a referral-agent applicant whose application was never reviewed, after CareHub stopped recruiting
// territory agents. It invites them to the affiliate programme instead. It promises no approval, no commission rate
// and no earnings: the programme's terms are shown on the sign-up page, and every affiliate is still reviewed.
export function agentAffiliateInvite({ agentName } = {}) {
  return email({
    title: 'Join the CareHub affiliate programme',
    preheader: 'CareHub now works with affiliates instead of territory agents.',
    body: [
      paragraph(html`${hi(agentName)} thank you for applying to become a CareHub referral agent. We have stopped recruiting territory agents, so your application will not be reviewed.`),
      paragraph('Instead, we would like to invite you to the CareHub affiliate programme. Affiliates share their own link, and earn commission when businesses they refer subscribe to CareHub. You can see your referrals and earnings on your own dashboard.'),
      paragraph('To join, create an affiliate account with this email address and submit a short application. The current terms are shown before you apply, and every application is reviewed.'),
      smallPrint('This is a one-off invitation. If you are not interested, you do not need to do anything.'),
    ],
    cta: { href: siteLink(APP, '/affiliate'), label: 'Join the affiliate programme' },
    reason: 'You are receiving this email because you applied to the CareHub referral agent programme.',
  })
}

// ── Withdrawals ──────────────────────────────────────────────────────────────────────────────────────────────────────
const withdrawalRows = ({ businessName, amount, reference, bankName, accountNumber }) =>
  [['Business', businessName], ['Amount', amount], ['Reference', reference], ['Bank', bankName], ['Account', maskAccount(accountNumber)]]

// Sent once, only when a transfer is STILL in flight well after it was sent. Nothing for the owner to do.
export function withdrawalProcessing(payload = {}) {
  return email({
    title: 'Your withdrawal is taking longer than usual',
    preheader: 'Your CareHub withdrawal is still being processed. No action is needed.',
    body: [
      paragraph('Your withdrawal has been sent for payment and is still being processed by the bank network. This sometimes takes longer than usual. You do not need to do anything.'),
      detailsTable(withdrawalRows(payload)),
      paragraph('We will email you again when it is completed, or if it could not be completed and the amount is returned to your wallet.'),
    ],
  })
}

export function withdrawalRequested(payload = {}) {
  return email({
    title: 'Withdrawal requested',
    preheader: 'We are processing your withdrawal.',
    body: [
      paragraph('A withdrawal was requested from your CareHub business wallet and is being processed.'),
      detailsTable(withdrawalRows(payload)),
      notice('warn', 'If you did not request this withdrawal, reply to this email immediately.'),
    ],
  })
}

export function withdrawalCompleted(payload = {}) {
  return email({
    title: 'Your withdrawal has been sent',
    preheader: 'Your CareHub withdrawal has been sent to your bank.',
    body: [
      paragraph('Your withdrawal has been sent to your bank account. Depending on your bank, it may take a short while to appear.'),
      detailsTable(withdrawalRows(payload)),
    ],
  })
}

export function withdrawalFailed(payload = {}) {
  return email({
    title: 'Your withdrawal could not be completed',
    preheader: 'Your CareHub withdrawal did not go through.',
    body: [
      notice('danger', 'Your withdrawal could not be completed.'),
      detailsTable(withdrawalRows(payload)),
      paragraph('Please check your bank details and try again. If the problem continues, reply to this email and our team will help.'),
    ],
  })
}

export function paymentFailed(payload = {}) {
  return email({
    title: 'Your payment did not go through',
    preheader: 'We could not confirm your CareHub payment.',
    body: [
      paragraph('We could not confirm your payment.'),
      detailsTable([['For', payload.purpose], ['Amount', payload.amount], ['Reference', payload.reference]]),
      notice('warn', 'If money left your account, it is normally returned by your bank. Reply to this email with the reference above if it is not.'),
    ],
  })
}

export function businessWalletTopup(payload = {}) {
  return email({
    title: 'Your wallet was topped up',
    preheader: 'Your CareHub business wallet received a payment.',
    body: [
      paragraph('A payment was confirmed and your CareHub business wallet has been credited.'),
      detailsTable([['Business', payload.businessName], ['Amount', payload.amount], ['Reference', payload.reference], ['New balance', payload.newBalance]]),
      paragraph('The balance above already includes this top-up.'),
    ],
  })
}

export function refundRequested(payload = {}) {
  return email({
    title: 'We are refunding your payment',
    preheader: 'Your CareHub refund has been requested.',
    body: [
      paragraph('A refund of your CareHub payment has been requested and is being processed. We will email you again when it is complete.'),
      detailsTable([['Amount', payload.amount], ['Reference', payload.reference], ['Reason', payload.reason]]),
      paragraph('You do not need to do anything. If you have questions, reply to this email and our team will help.'),
    ],
  })
}

export function refundFailed(payload = {}) {
  return email({
    title: 'Your refund needs attention',
    preheader: 'We could not complete your CareHub refund yet.',
    body: [
      paragraph('We could not complete the refund of your payment yet. The money is safe and our team has been alerted.'),
      detailsTable([['Amount', payload.amount], ['Reference', payload.reference]]),
      paragraph('Reply to this email with the reference above if you do not hear from us within two working days.'),
    ],
  })
}

export function refundCompleted(payload = {}) {
  return email({
    title: 'Your refund is complete',
    preheader: 'Your CareHub refund is on its way back to your payment method.',
    body: [
      paragraph('A refund on your CareHub payment has been completed and is on its way back to your original payment method. Depending on your bank, it may take a few days to appear.'),
      detailsTable([['Amount', payload.amount], ['Reference', payload.reference]]),
      paragraph('If you have any questions about this refund, reply to this email and our team will help.'),
    ],
  })
}

export function payoutAccountReview(payload = {}) {
  const verified = payload.outcome === 'verified'
  return email({
    title: verified ? 'Your payout account is verified' : 'Your payout account was not verified',
    preheader: verified ? 'Your payout account passed review.' : 'Your payout account did not pass review.',
    body: [
      paragraph(verified
        ? 'Your payout account has been reviewed and verified. Future withdrawals can be sent to it.'
        : 'Your payout account could not be verified. You can update your payout details and submit them for review again.'),
      detailsTable([['Bank', payload.bankName], ['Account', maskAccount(payload.accountNumber)]]),
      paragraph('If you believe this is wrong, reply to this email and our team will help.'),
    ],
  })
}

// ── Customer support (carehub_20270403) ──────────────────────────────────────────────────────────────────────────────
// Payloads carry the conversation reference and the customer's own subject line only; message text never goes by email.
// The copy promises a reply within the published target, never an agent who is "online now".
const supportLink = () => siteLink(APP, '/dashboard/support')

export function supportRequestReceived({ reference, subject } = {}) {
  return email({
    title: 'We received your support request',
    preheader: reference ? `Your reference is ${reference}.` : 'Your request is saved.',
    body: [
      paragraph('Thank you for contacting CareHub. Your request is saved and our support team will reply in the conversation. You do not need to stay online: we will email you when there is a reply.'),
      detailsTable([['Reference', reference], ['Subject', subject]]),
      smallPrint('Keep the reference if you contact us another way about the same issue.'),
    ],
    cta: { href: supportLink(), label: 'View your conversation' },
  })
}

export function supportReply({ reference, subject } = {}) {
  return email({
    title: 'Support replied to your request',
    preheader: reference ? `New reply on ${reference}.` : 'There is a new reply on your support request.',
    body: [
      paragraph('There is a new reply on your support request. Sign in to CareHub to read it and respond.'),
      detailsTable([['Reference', reference], ['Subject', subject]]),
      smallPrint('For your privacy, the message itself is only shown inside CareHub.'),
    ],
    cta: { href: supportLink(), label: 'Read the reply' },
  })
}

// A visitor who chatted without an account (carehub_20270405). There is no account to sign in to and the chat token
// never travels by e-mail, so the visitor reopens the chat in the browser they used.
export function supportGuestReply({ reference, subject } = {}) {
  return email({
    title: 'Support replied to your chat',
    preheader: reference ? `New reply on ${reference}.` : 'There is a new reply on your support chat.',
    body: [
      paragraph('There is a new reply on your support chat. Open CareHub on the same device and browser you used, then select the chat button to read it and respond.'),
      detailsTable([['Reference', reference], ['Subject', subject]]),
      smallPrint('Changed device or browser? Start a new chat and mention your reference. For your privacy, the message itself is only shown in the chat.'),
    ],
    cta: { href: siteLink(APP, '/?support=open'), label: 'Open the chat' },
  })
}

export function supportResolved({ reference, subject } = {}) {
  return email({
    title: 'Your support request was resolved',
    preheader: reference ? `${reference} was marked resolved.` : 'Your support request was marked resolved.',
    body: [
      paragraph('Our team has marked your support request as resolved. If the issue is not fixed, reply in the conversation and it will reopen.'),
      detailsTable([['Reference', reference], ['Subject', subject]]),
    ],
    cta: { href: supportLink(), label: 'View the conversation' },
  })
}

export function supportTeamAlert({ reference, category, event } = {}) {
  return email({
    title: event || 'A support request needs attention',
    preheader: reference ? `${reference} needs attention.` : 'A support request needs attention.',
    body: [
      paragraph('A support conversation needs attention in the CareHub support desk.'),
      detailsTable([['Reference', reference], ['Category', category], ['Event', event]]),
      smallPrint('Customer details and messages are shown only in the support desk.'),
    ],
    cta: { href: siteLink(APP, '/support-desk'), label: 'Open the support desk' },
  })
}
