import { describe, it, expect } from 'vitest'
import { getTemplate } from '../templates/index.js'
import { htmlToText } from '../utils/htmlToText.js'

const TEMPLATE_KEYS = ['registration_owner', 'admin_new_registration', 'business_approved', 'business_rejected', 'appointment_confirmed', 'credit_reminder', 'staff_welcome', 'owner_setup', 'agent_approved', 'agent_rejected', 'agent_affiliate_invite', 'business_wallet_topup', 'refund_completed', 'payout_account_review', 'support_request_received', 'support_reply', 'support_guest_reply', 'support_resolved', 'support_team_alert', 'affiliate_setup', 'support_setup', 'affiliate_rate_changed', 'affiliate_terms_updated', 'sms_ops_alert', 'sms_credit_bought']

// affiliate_setup carries only a link (it is sent from a public endpoint), so the text-field checks do not apply to it;
// its link handling is tested below.
const TEXT_TEMPLATE_KEYS = TEMPLATE_KEYS.filter((k) => k !== 'affiliate_setup' && k !== 'support_setup')

const PAYLOADS = {
  registration_owner: { businessName: 'HealthPlus Pharmacy', ownerName: 'Chidi Okafor' },
  admin_new_registration: { businessName: 'MediCare Hospital', ownerName: 'Ada Eze', businessType: 'hospital', state: 'Lagos', email: 'ada@medicare.ng' },
  business_approved: { businessName: 'Wellness Spa', ownerName: 'Emeka', ownerEmail: 'emeka@wellness.ng' },
  business_rejected: { businessName: 'X Clinic', ownerName: 'Bola', reason: 'Missing license' },
  appointment_confirmed: { fullName: 'Tunde', businessName: 'Care Clinic', service: 'Checkup', date: '2026-10-10', time: '10:00', staffName: 'Dr. A' },
  credit_reminder: { clientName: 'Ngozi', businessName: 'HealthPlus', amount: '₦5,000', dueDate: '2026-10-15' },
  staff_welcome: { fullName: 'Sade', role: 'Pharmacist', businessName: 'HealthPlus', setupLink: 'https://carefindhub.com/setup?token=abc' },
  owner_setup: { fullName: 'Ada Eze', businessName: 'Lifeline Pharmacy', setupLink: 'https://carefindhub.com/reset-password?welcome=1&code=abc' },
  agent_approved: { agentName: 'Kola', agentEmail: 'kola@agency.ng', referralCode: 'REF-1', city: 'Abuja', area: 'Garki' },
  agent_rejected: { agentName: 'Kemi', reason: 'Incomplete documents' },
  agent_affiliate_invite: { agentName: 'Kemi' },
  business_wallet_topup: { businessName: 'Lifeline Pharmacy', amount: '₦5,000.00', reference: 'CF-TOPUP-8H2K', newBalance: '₦15,000.00' },
  refund_completed: { fullName: 'Tunde Bakare', amount: '₦12,500', reference: 'CF-ORD-7781' },
  payout_account_review: { fullName: 'Lifeline Pharmacy', outcome: 'verified', bankName: 'GTBank', accountNumber: '******6789' },
  support_request_received: { reference: 'SUP-2026-000042', subject: 'Charged twice' },
  support_reply: { reference: 'SUP-2026-000042', subject: 'Charged twice' },
  support_guest_reply: { reference: 'SUP-2026-000042', subject: 'Charged twice' },
  support_resolved: { reference: 'SUP-2026-000042', subject: 'Charged twice' },
  support_team_alert: { reference: 'SUP-2026-000042', category: 'payments', event: 'New request' },
  sms_credit_bought: { business_name: 'Lifeline Pharmacy', paid: 'NGN 5,000.00', credit: 'NGN 5,000.00', reference: 'ch_smsbw_8f2k', wallet_balance: 'NGN 12,000.00', sms_balance: 'NGN 5,400.00' },
  sms_ops_alert: { critical_count: '1', warning_count: '0', lines: 'Critical: The SMS worker does not answer: Check the address.', more_count: '0' },
  affiliate_rate_changed: { name: 'Ada Eze', previous_rate: '30%', new_rate: '25%', effective_date: '23 December 2026' },
  affiliate_terms_updated: { name: 'Ada Eze', version: '2', summary: 'Added section 8', action: 'sign' },
  affiliate_setup: { setupLink: 'https://carefindhub.com/reset-password?welcome=1&portal=affiliate' },
  support_setup: { setupLink: 'https://carefindhub.com/reset-password?welcome=1&portal=support-desk' },
}

describe('CareHub templates — structural guarantees', () => {
  for (const key of TEMPLATE_KEYS) {
    it(`${key}: branded, responsive shell, CTA present, footer present`, () => {
      const html = getTemplate(key, 'carehub')(PAYLOADS[key])
      expect(html).toContain('CareHub')
      expect(html).toContain('email-logo.png')
      expect(html).toContain('role="presentation"')
      expect(html).toContain('<!doctype html>')
      expect(html).toContain('All rights reserved')
      // no obsolete branding
      expect(html).not.toContain('skincarepro.vercel.app')
      // plain-text fallback works
      const text = htmlToText(html)
      expect(text.length).toBeGreaterThan(20)
    })
  }

  it('renders every template with no optional data', () => {
    for (const key of TEMPLATE_KEYS) {
      const html = getTemplate(key, 'carehub')({})
      expect(typeof html).toBe('string')
      expect(html.length).toBeGreaterThan(100)
      expect(html).not.toContain('skincarepro.vercel.app')
    }
  })

  it('escapes malicious HTML in every dynamic field', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>'
    for (const key of TEXT_TEMPLATE_KEYS) {
      const payload = Object.fromEntries(Object.keys(PAYLOADS[key]).map((k) => [k, evil]))
      const html = getTemplate(key, 'carehub')(payload)
      expect(html, key).not.toContain('<script>alert(1)</script>')
      expect(html, key).toContain('&lt;script&gt;')
    }
  })

  it('handles long names and special characters', () => {
    const longName = 'Adebayo Chukwuemeka Oluwaseun-Abiodun '.repeat(10) + 'Émile & Sons <Ltd>'
    for (const key of TEXT_TEMPLATE_KEYS) {
      const payload = Object.fromEntries(Object.keys(PAYLOADS[key]).map((k) => [k, longName]))
      const html = getTemplate(key, 'carehub')(payload)
      expect(html).toContain('&amp;')
      expect(html).not.toContain('<Ltd>')
    }
  })

  it('uses environment-configured URL, not a hardcoded skincarepro link', () => {
    const html = getTemplate('business_approved', 'carehub')(PAYLOADS.business_approved)
    expect(html).not.toContain('skincarepro.vercel.app')
    expect(html).not.toContain('localhost')
  })

  it('never renders passwords', () => {
    for (const key of TEMPLATE_KEYS) {
      const html = getTemplate(key, 'carehub')({ ...PAYLOADS[key], password: 'secret123' })
      expect(html).not.toContain('secret123')
    }
  })
})

describe('owner_setup', () => {
  it('names the business, links the action, and says no password is chosen until the link is used', () => {
    const html = getTemplate('owner_setup', 'carehub')({ fullName: 'Ada Eze', businessName: 'Lifeline Pharmacy', setupLink: 'https://carefindhub.com/reset-password?welcome=1&code=abc' })
    expect(html).toContain('Lifeline Pharmacy')
    expect(html).toContain('https://carefindhub.com/reset-password?welcome=1&amp;code=abc')
    expect(htmlToText(html)).toMatch(/choose a password/i)
  })

  it('escapes the business name', () => {
    const html = getTemplate('owner_setup', 'carehub')({ fullName: 'A', businessName: '<img src=x onerror=alert(1)>', setupLink: 'https://carefindhub.com/x' })
    expect(html).not.toContain('<img src=x')
  })
})

// carehub_20270219: a hospital's message to a patient. The payload comes from the database's fixed wording; the email adds
// no link, no details and escapes everything.
describe('hospital_patient_message', () => {
  const render = (p) => getTemplate('hospital_patient_message', 'carehub')(p)

  it('shows the hospital and the message, and nothing else about the patient', () => {
    const out = render({ facility_name: 'Lifecare Hospital', message: 'Lifecare Hospital: a reminder of your appointment on Mon 07 Dec 2026 at 09:00 AM. To change it, call 0801 234 5678.' })
    const text = htmlToText(out)
    expect(out).toContain('CareHub')
    expect(text).toContain('A message from Lifecare Hospital')
    expect(text).toContain('a reminder of your appointment on Mon 07 Dec 2026')
    expect(text).toContain('Contact the hospital directly about your care')
    expect(out).not.toMatch(/href="[^"]*(record|result|patient)/i)
  })

  it('escapes what it is given', () => {
    const out = render({ facility_name: '<b>X</b>', message: '<script>alert(1)</script>' })
    expect(out).not.toContain('<script>alert(1)</script>')
    expect(out).not.toContain('<b>X</b>')
  })

  it('is registered for CareHub only', () => {
    expect(getTemplate('hospital_patient_message', 'carehub')).toBeTypeOf('function')
    expect(getTemplate('hospital_patient_message', 'carefind')).toBeNull()
  })
})

describe('CareHub affiliate change emails', () => {
  const text = (key, over = {}) => htmlToText(getTemplate(key, 'carehub')({ ...PAYLOADS[key], ...over }))
  it('the rate e-mail gives both rates and the date, and says recorded commission is unchanged', () => {
    const t = text('affiliate_rate_changed')
    for (const part of ['Ada Eze', '30%', '25%', '23 December 2026', 'keeps the rate it was earned at']) expect(t).toContain(part)
  })
  it('the terms e-mail asks for a signature only when one is needed, and escapes the summary', () => {
    expect(text('affiliate_terms_updated')).toMatch(/Your signature is needed/)
    expect(text('affiliate_terms_updated', { action: 'read' })).toMatch(/do not need to sign again/)
    expect(getTemplate('affiliate_terms_updated', 'carehub')({ summary: '<img src=x>' })).not.toContain('<img src=x>')
  })
})

describe('CareHub support emails', () => {
  it('never claims a live agent and never includes message text', () => {
    for (const key of ['support_request_received', 'support_reply', 'support_guest_reply', 'support_resolved']) {
      const html = getTemplate(key, 'carehub')({ reference: 'SUP-2026-000042', subject: 'Charged twice', message: 'SECRET BODY' })
      expect(html).toContain('SUP-2026-000042')
      expect(html).not.toContain('SECRET BODY')
      expect(htmlToText(html)).not.toMatch(/online now|available 24\/7|live agent/i)
    }
  })
  it('the visitor reply e-mail asks them to reopen the chat, with no sign-in or token', () => {
    const text = htmlToText(getTemplate('support_guest_reply', 'carehub')({ reference: 'SUP-2026-000042', subject: 'Charged twice' }))
    expect(text).toMatch(/same device and browser/)
    expect(text).not.toMatch(/sign in/i)
    expect(getTemplate('support_guest_reply', 'carehub')({ reference: 'SUP-2026-000042', subject: 'x' })).toContain('?support=open')
  })
  it('the team alert links to the support desk', () => {
    expect(getTemplate('support_team_alert', 'carehub')({ reference: 'SUP-2026-000001', category: 'payments', event: 'New request' })).toContain('/support-desk')
  })
})

describe('support_setup', () => {
  it('links to the support-desk setup URL and neutralises unsafe links', () => {
    const html = getTemplate('support_setup', 'carehub')({ setupLink: 'https://carefindhub.com/reset-password?welcome=1&portal=support-desk&token_hash=x&type=recovery' })
    expect(html).toContain('portal=support-desk')
    expect(html).not.toMatch(/online|24\/7/i)
    const bad = getTemplate('support_setup', 'carehub')({ setupLink: 'javascript:alert(1)' })
    expect(bad).not.toContain('javascript:')
  })
})

describe('affiliate_setup', () => {
  it('neutralises an unsafe link and shows no caller text', () => {
    for (const setupLink of ['<script>alert(1)</script>', 'javascript:alert(1)']) {
      const html = getTemplate('affiliate_setup', 'carehub')({ setupLink, fullName: 'PRIZE WINNER' })
      expect(html).not.toContain('<script>alert(1)')
      expect(html).not.toContain('javascript:')
      expect(html).not.toContain('PRIZE WINNER')
    }
  })
  it('links to the verification URL', () => {
    const html = getTemplate('affiliate_setup', 'carehub')({ setupLink: 'https://carefindhub.com/reset-password?welcome=1&portal=affiliate&token_hash=x&type=recovery' })
    expect(html).toContain('https://carefindhub.com/reset-password?welcome=1&amp;portal=affiliate')
  })
})

describe('sms_ops_alert', () => {
  const html = (p) => getTemplate('sms_ops_alert', 'carehub')(p)
  it('shows each problem with what to do, how many more there are, and links to the console', () => {
    const text = htmlToText(html({ critical_count: '1', warning_count: '1', lines: 'Critical: The SMS worker does not answer: Check that CareHub is deployed: then look again. || Warning: Reports refused: Compare the keys.', more_count: '2' }))
    expect(text).toMatch(/1 critical and 1 other problems/); expect(text).toContain('Critical: The SMS worker does not answer'); expect(text).toContain('Check that CareHub is deployed: then look again.'); expect(text).toContain('Warning: Reports refused'); expect(text).toContain('And 2 more'); expect(text).toMatch(/once a day/)
    expect(html({ critical_count: '1', lines: 'x' })).toContain('/admin')
  })
  it('escapes what it is given and survives an empty payload', () => {
    expect(html({ critical_count: '1', lines: 'Critical: <img src=x>: <script>alert(1)</script>' })).not.toMatch(/<img src=x>|<script>alert/); expect(() => html({})).not.toThrow(); expect(getTemplate('sms_ops_alert', 'carefind')).toBeNull()
  })
})
