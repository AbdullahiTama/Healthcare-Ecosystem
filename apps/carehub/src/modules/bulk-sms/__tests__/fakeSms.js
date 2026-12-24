// A repository with a small, consistent business behind it, for component tests only.
import { vi } from 'vitest'

export const person = (n, over = {}) => ({ client_id: `c${n}`, contact_id: null, appointment_id: null, full_name: `Person ${n}`, phone_raw: `0803000000${n}`, phone: `+23480300000${n}0`, status: 'eligible', ...over })
export const options = (over = {}) => ({
  business_name: 'Hope Pharmacy', timezone: 'Africa/Lagos', health_body: 'Hello {{customer_name}}, this is a reminder from {{business_name}}. Please contact us.', max_recipients: 5000, promo_start: '08:00', promo_end: '20:00', available_kobo: 100_000, test_mode: false, problem: null,
  settings: { opt_out_method: 'link', opt_out_contact: null, consent_wording: null, consent_version: 1 }, prices: { promotional: 1000, transactional: 1000 },
  senders: [{ id: 's1', sender: 'HopePharm', route: 'promotional', status: 'approved', usable: true, networks: ['mtn'] }, { id: 's2', sender: 'HopeNew', route: 'transactional', status: 'submitted', usable: false, networks: [] }], ...over,
})
export const campaign = (over = {}) => ({ id: 'k1', title: 'January offer', purpose: 'marketing', route: 'promotional', sender: 'HopePharm', sender_id: 's1', status: 'completed', status_reason: null, created_at: '2027-01-05T08:00:00Z', created_by: 'Ada', confirmed_at: '2027-01-05T08:01:00Z', started_at: '2027-01-05T08:02:00Z', segment_type: 'all', segment: { type: 'all' }, body: 'Hello', fallback_name: null, content_hidden: false,
  recipients: 10, accepted: 9, delivered: 6, awaiting_report: 2, failed: 2, skipped: 0, cancelled: 0, unknown: 0, waiting: 0, billed_segments: 9, estimated_segments: 10, estimated_kobo: 10_000, reserved_kobo: 0, charged_kobo: 9000, refunded_kobo: 0, ...over })
export const quote = (over = {}) => ({ version: 3, counts: { matched: 3, eligible: 2, duplicate: 0, missing_phone: 0, invalid_phone: 0, suppressed: 0, no_consent: 1 }, recipients: 2, segments: 3, cost_kobo: 3000, available_kobo: 100_000, encodings: { gsm7: 2, ucs2: 0 },
  examples: [{ name: 'Al', phone: '1', body: 'Hello Al', characters: 8, segments: 1, cost_kobo: 1000 }, { name: 'Oluwadamilola', phone: '2', body: 'Hello Oluwadamilola', characters: 170, segments: 2, cost_kobo: 2000 }], needs_correction: [], needs_correction_count: 0, template_problems: [], blocked: null, blocked_text: null, ...over })
const dashboard = { attempted: 12, accepted: 9, delivered: 6, undelivered: 2, failed: 3, awaiting_report: 1, segments: 11, spent_kobo: 11_000, campaigns_completed: 1, campaigns_pending: 1, campaigns_failed: 0, campaigns_scheduled: 2, campaigns_total: 4, drafts: 1, available_kobo: 100_000, reserved_kobo: 5000, recent: [campaign()] }

export function fakeSms(over = {}) {
  const people = [person(1), person(2, { status: 'no_consent' }), person(3)]
  return {
    dashboard: vi.fn(async () => dashboard), options: vi.fn(async () => options()),
    audience: vi.fn(async () => ({ counts: quote().counts, found: 3, rows: people })),
    contacts: vi.fn(async () => ({ groups: [{ id: 'g1', name: 'Regulars', members: 2 }], imports: [], suppressions: [{ id: 'x1', phone: '+2348030000099', scope: 'all', source: 'opt_out_link', created_at: '2027-01-01T08:00:00Z' }] })),
    recordConsent: vi.fn(async () => ({ recorded: 1 })), importContacts: vi.fn(async () => ({ rows_added: 1, rows_updated: 0, rows_existing_customer: 0, rows_duplicate: 0, rows_invalid: 1, consents_recorded: 1 })),
    saveDraft: vi.fn(async (b, id) => ({ id, version: 3 })), quote: vi.fn(async () => quote()), confirm: vi.fn(async () => ({ ok: true, status: 'queued' })),
    campaigns: vi.fn(async () => ({ total: 1, rows: [campaign()] })), campaign: vi.fn(async () => ({ campaign: campaign(), found: 1, recipients: [{ id: 'r1', name: 'Al', phone: '+2348030000001', status: 'failed', reason: 'not_delivered', segments: 1, charged_kobo: 1000, refunded_kobo: 0 }] })),
    campaignAction: vi.fn(async () => ({ ok: true })), deleteDraft: vi.fn(async () => {}), senders: vi.fn(async () => options().senders), requestSender: vi.fn(async () => 'n'), saveSettings: vi.fn(async () => ({})),
    wallet: vi.fn(async () => ({ available_kobo: 100_000, reserved_kobo: 5000, totals: { recharged: 120_000, charged: 15_000, refunded: 0, adjusted: 0 }, transactions: [{ id: 9, type: 'recharge', available_delta_kobo: 120_000, reserved_delta_kobo: 0, available_after_kobo: 120_000, actor: 'Paystack', created_at: '2027-01-01T08:00:00Z' }], recharges: [{ id: 'w1', reference: 'ch_sms_1', amount_kobo: 100_000, fee_kobo: 1500, credit_kobo: 100_000, created_at: '2027-01-01T08:00:00Z', status: 'pending' }],
      recharge: { enabled: true, allowed: true, custom: true, min_kobo: 10_000, max_kobo: 10_000_000, packages: [{ id: 'p1', name: 'Starter', price_kobo: 500_000, credit_kobo: 500_000 }] } })),
    feeRate: vi.fn(async () => ({ fee_rate: 0.1 })), recharge: vi.fn(async () => ({ authorization_url: 'https://checkout.paystack.com/x' })), verifyRecharge: vi.fn(async () => ({ credited: true, credited_kobo: 100_000 })),
    ...over,
  }
}
export const adminOverview = { settings: { sending_enabled: false, recharge_enabled: false, pilot_only: true, pilot: [{ id: 'b1', name: 'Hope Pharmacy' }], default_provider: 'sendozi', allow_custom_amount: true, max_recipients: 5000, promo_start: '08:00:00', promo_end: '20:00:00' },
  providers: [{ key: 'sendozi', name: 'Sendozi', status: 'disabled', base_url: null, secret_name: 'SMS_SENDOZI_API_KEY', webhook_secret_name: 'SMS_SENDOZI_WEBHOOK_SECRET', requests_per_minute: 240, batch_size: 20, charges_undelivered: true }], prices: [], packages: [], senders: [{ id: 's2', sender: 'HopeNew', business: 'Hope Pharmacy', route: 'transactional', status: 'submitted', use_case: 'Reminders', networks: [] }],
  health: { queued: 0, in_progress: 0, oldest_waiting: null, unknown: 3, unmatched_reports: 0, wallet_mismatches: 0, recharges_to_refund: 0 }, failures: [], unresolved: [{ id: 'k9', title: 'Offer', business: 'Hope Pharmacy', recipients: 3, held_kobo: 3000, confirmed_at: '2027-01-05T08:00:00Z' }], audit: [] }
