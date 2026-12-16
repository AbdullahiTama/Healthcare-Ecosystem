import { describe, it, expect } from 'vitest'
import { appOrigin, referralLink, readableError, validateApplication, validatePayoutDetails, isReferralCode, meta, COMMISSION_STATUS, formatNaira } from './affiliate.js'

describe('affiliate presentation rules', () => {
  it('builds the referral link from the configured domain, never a preview host', () => {
    expect(appOrigin({ VITE_CAREHUB_APP_URL: 'https://carefindhub.com/' }, { origin: 'https://preview-123.vercel.app' })).toBe('https://carefindhub.com')
    expect(appOrigin({}, { origin: 'https://carefindhub.com' })).toBe('https://carefindhub.com')
    expect(appOrigin({ VITE_CAREHUB_APP_URL: 'not a url' }, { origin: 'https://x.test' })).toBe('https://x.test')
    expect(referralLink('AFABC12345', 'https://carefindhub.com')).toBe('https://carefindhub.com/register?ref=AFABC12345')
    expect(referralLink(null, 'https://carefindhub.com')).toBe('')
  })

  it('turns database errors into readable messages', () => {
    expect(readableError(new Error('Supabase error (400): You have already applied (status: pending).'))).toBe('You have already applied (status: pending).')
    expect(readableError(new Error('Supabase error (404): Could not find the function public.affiliate_my_dashboard'))).toMatch(/not available yet/)
    expect(readableError(new Error('Supabase error (403): permission denied for function x'))).toMatch(/permission/)
  })

  it('validates an application before sending it', () => {
    expect(validateApplication({ full_name: 'A', promotional_channels: [] })).toMatchObject({ full_name: expect.any(String), promotional_channels: expect.any(String) })
    expect(validateApplication({ full_name: 'Ada Eze', promotional_channels: ['youtube'], profile_urls: ['ftp://x'] }).profile_urls).toBeTruthy()
    expect(validateApplication({ full_name: 'Ada Eze', promotional_channels: ['youtube'], profile_urls: ['https://youtube.com/@ada'] })).toEqual({})
  })

  it('validates payout details', () => {
    expect(validatePayoutDetails('bank_transfer', { bank_name: 'GTBank', account_name: 'Ada', account_number: '123' })).toMatch(/10-digit/)
    expect(validatePayoutDetails('bank_transfer', { bank_name: 'GTBank', account_name: 'Ada', account_number: '0123456789' })).toBeNull()
    expect(validatePayoutDetails('mobile_money', {})).toMatch(/provider/)
  })

  it('accepts only server-shaped referral codes', () => {
    expect(isReferralCode('AFABC12345')).toBe(true)
    expect(isReferralCode('<script>')).toBe(false)
  })

  it('labels statuses and money', () => {
    expect(meta(COMMISSION_STATUS, 'paid')).toEqual({ label: 'Paid', tone: 'green' })
    expect(meta(COMMISSION_STATUS, 'odd_value').label).toBe('odd value')
    expect(formatNaira(1500)).toMatch(/1,500/)
  })
})
