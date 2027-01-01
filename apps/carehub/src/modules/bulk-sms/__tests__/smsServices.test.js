import { describe, it, expect } from 'vitest'
import { normalizeNgPhone } from '../services/phone'
import { measure } from '../services/segments'
import { buildMessages, examples, formatAppointmentDate, formatAppointmentTime, looksPromotional, optOutFooter, placeholdersFor, render, templateProblems } from '../services/compose'
import { detectColumns, readContacts, toImportPayload } from '../services/contactImport'
import { formatKobo, parseNaira } from '../services/money'
import { campaignStatus, nobodyReason, purposesFor, reasonText, smsCapabilities, zonedToUtc } from '../services/labels'
import { parseCsv, readSheetRows } from '../../../lib/spreadsheet'
import { DEFAULT_STAFF_PERMS } from '../../../lib/permissions'

describe('phone numbers (same table as smsFoundation.db.test.js)', () => {
  it.each([['08012345678', '+2348012345678'], ['8012345678', '+2348012345678'], ['2348012345678', '+2348012345678'], ['+234 801 234 5678', '+2348012345678'], ['0703-123-4567', '+2347031234567'], ['+23408012345678', '+2348012345678'],
    ['0123456789', null], ['080123456', null], ['+447911123456', null], ['080123456789', null], ['06012345678', null], ['', null], [null, null], ['call me', null]])('%s -> %s', (raw, out) => expect(normalizeNgPhone(raw)).toBe(out))
})

describe('message parts', () => {
  const s = (text) => { const m = measure(text); return [m.encoding, m.units, m.segments] }
  it('GSM-7 boundaries', () => {
    expect(s('')).toEqual(['gsm7', 0, 0]); expect(s('Hello')).toEqual(['gsm7', 5, 1])
    expect(s('a'.repeat(160))).toEqual(['gsm7', 160, 1]); expect(s('a'.repeat(161))).toEqual(['gsm7', 161, 2])
    expect(s('a'.repeat(306))).toEqual(['gsm7', 306, 2]); expect(s('a'.repeat(307))).toEqual(['gsm7', 307, 3])
  })
  it('extension characters take two places and are never split across parts', () => {
    expect(s('€'.repeat(80))).toEqual(['gsm7', 160, 1]); expect(s('€'.repeat(81))).toEqual(['gsm7', 162, 2])
    expect(s('a'.repeat(152) + '€' + 'a'.repeat(152))).toEqual(['gsm7', 306, 3]) // 306 would fit in two if the pair could be split
  })
  it('Unicode boundaries, emoji, curly quotes and the naira sign', () => {
    expect(s('é'.repeat(5))[0]).toBe('gsm7'); expect(s('“Hi”')).toEqual(['ucs2', 4, 1])
    expect(s('ẹ'.repeat(70))).toEqual(['ucs2', 70, 1]); expect(s('ẹ'.repeat(71))).toEqual(['ucs2', 71, 2])
    expect(s('ẹ'.repeat(134))).toEqual(['ucs2', 134, 2]); expect(s('ẹ'.repeat(135))).toEqual(['ucs2', 135, 3])
    expect(s('😀'.repeat(35))).toEqual(['ucs2', 70, 1]); expect(s('😀'.repeat(67))).toEqual(['ucs2', 134, 3]) // a pair is not split at 67
    expect(measure('Pay ₦500').unicodeCharacters).toEqual(['₦'])
  })
})

describe('filling in a message', () => {
  const ctx = { businessName: 'Hope Pharmacy' }
  it('fills every field for the person it goes to', () => {
    expect(render('Hi {{customer_name}}, see {{ business_name }} on {{appointment_date}} at {{appointment_time}}.', { full_name: ' Ada  Obi ', appointment_date: '2027-01-05', appointment_time: '14:30' }, ctx))
      .toEqual({ text: 'Hi Ada Obi, see Hope Pharmacy on 5 Jan 2027 at 2:30pm.', missing: [] })
    expect(formatAppointmentTime('10:00am to 2pm')).toBe('10:00am to 2pm'); expect(formatAppointmentTime('00:05')).toBe('12:05am'); expect(formatAppointmentDate('soon')).toBe('')
  })
  it('uses the fallback, or reports the person, and never leaves brackets', () => {
    expect(render('Hi {{customer_name}}', { full_name: '' }, { ...ctx, fallbackName: 'Customer' })).toEqual({ text: 'Hi Customer', missing: [] })
    expect(render('Hi {{customer_name}}', { full_name: null }, ctx).missing).toEqual(['customer_name'])
    expect(render('Hi {{customer_name}}', { full_name: '{{business_name}}' }, ctx).text).toBe('Hi business_name')
  })
  it('refuses unknown fields, stray brackets, appointment fields elsewhere, offers as service messages and "Reply STOP"', () => {
    expect(templateProblems('Hi {{customer_name}}', { purpose: 'marketing', segmentType: 'all' })).toEqual([])
    expect(templateProblems('', {}).length).toBe(1)
    expect(templateProblems('{{diagnosis}}', { segmentType: 'all' })[0]).toMatch(/diagnosis/)
    expect(templateProblems('{{appointment_date}}', { segmentType: 'all' })[0]).toMatch(/only available/)
    expect(templateProblems('Hi {{customer_name', { segmentType: 'all' }).length).toBe(1)
    expect(templateProblems('Get 20% off today', { purpose: 'service', segmentType: 'selected' })[0]).toMatch(/offer/)
    expect(templateProblems('Get 20% off today', { purpose: 'marketing', segmentType: 'all' })).toEqual([])
    expect(templateProblems('Reply STOP to end', { purpose: 'marketing', segmentType: 'all' })[0]).toMatch(/not received/)
    expect(looksPromotional('Your order is ready for collection')).toBe(false)
    expect(placeholdersFor('all')).toEqual(['customer_name', 'business_name']); expect(placeholdersFor('missed_appointments')).toHaveLength(4)
  })
  it('prices each person\'s own text, with the way out included', () => {
    const quote = { business_name: 'Hope', settings: { opt_out_method: 'link' }, campaign: { purpose: 'marketing', body: 'Dear {{customer_name}}, ' + 'x'.repeat(108), fallback_name: null },
      rows: [{ client_id: '1', full_name: 'Al', phone: '+2348030000001', token: 'abcdefabcdef', price_kobo: 1000 }, { client_id: '2', full_name: 'Oluwadamilola Adebayo-Williams', phone: '+2348030000002', token: 'abcdefabcdee', price_kobo: 1200 }, { client_id: '3', full_name: '', phone: '+2348030000003', token: 'x', price_kobo: 1000 }] }
    const b = buildMessages(quote, { origin: 'https://c.ng' })
    expect(b.messages.map((m) => m.segments)).toEqual([1, 2]); expect(b).toMatchObject({ segments: 3, cost_kobo: 3400, priceMissing: false })
    expect(b.messages[0].body).toMatch(/\nStop: https:\/\/c\.ng\/o\/abcdefabcdef$/)
    expect(b.needsCorrection).toEqual([{ id: '3', name: '', phone: '+2348030000003', reason: 'Missing: customer name' }])
    expect(examples(b.messages).map((m) => m.name)).toEqual(['Al', 'Oluwadamilola Adebayo-Williams'])
    expect(buildMessages({ ...quote, rows: [{ ...quote.rows[0], price_kobo: null }] }, { origin: '' }).priceMissing).toBe(true)
    expect(optOutFooter({ purpose: 'service' })).toBe(''); expect(optOutFooter({ purpose: 'marketing', settings: { opt_out_method: 'contact', opt_out_contact: '08011112222' } })).toBe('\nTo stop, contact 08011112222')
  })
})

describe('reading a contact file', () => {
  it('guesses columns, reports every row, and takes consent only from its own column', () => {
    const raw = parseCsv('Customer Name,Mobile Number,Consent\nAda,08030000001,yes\nAda again,+2348030000001,yes\n,08030000002,\nBad,123,\nTunde,8030000003,no\n')
    const { headers, mapping } = detectColumns(raw); expect(headers).toEqual(['Customer Name', 'Mobile Number', 'Consent']); expect(mapping).toEqual({ name: 0, phone: 1, consent: 2 })
    const { rows, counts } = readContacts(raw, mapping)
    expect(counts).toEqual({ total: 5, ready: 2, duplicate: 1, invalid: 2, consent: 1 }); expect(rows[3]).toMatchObject({ rowNumber: 5, status: 'invalid', problem: 'Not a Nigerian mobile number' })
    expect(toImportPayload(rows)[0]).toEqual({ name: 'Ada', phone: '08030000001', marketing_consent: true })
    expect(() => readContacts(raw, { name: 0, phone: 0, consent: -1 })).toThrow(/different column/); expect(() => readContacts(raw, { name: 0, phone: -1 })).toThrow(/Choose/)
  })
  it('reads an Excel workbook with columns the person maps by hand', async () => {
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('S'); ws.addRow(['A1', 'B1']); ws.addRow(['08030000001', 'Ada']); ws.addRow([8030000002, 'Bola'])
    const buf = await wb.xlsx.writeBuffer()
    const raw = await readSheetRows({ name: 'x.xlsx', size: 10, arrayBuffer: async () => buf })
    expect(detectColumns(raw).mapping).toEqual({ name: -1, phone: -1, consent: -1 })
    expect(readContacts(raw, { name: 1, phone: 0, consent: -1 }).counts).toMatchObject({ ready: 2, consent: 0 })
  })
})

describe('what a campaign is called', () => {
  const c = (over) => campaignStatus({ status: 'completed', recipients: 10, accepted: 10, delivered: 0, awaiting_report: 0, failed: 0, ...over })[0]
  it('accepted is never called delivered', () => {
    expect([c({ awaiting_report: 10 }), c({ delivered: 10 }), c({ delivered: 4, awaiting_report: 6 }), c({ delivered: 9, failed: 1 }), c({ failed: 10 })]).toEqual(['Sent', 'Delivered', 'Partially delivered', 'Partially delivered', 'Failed'])
    expect([c({ status: 'scheduled' }), c({ status: 'queued' }), c({ status: 'sending' }), c({ status: 'cancelled' }), c({ status: 'paused' }), c({ status: 'paused', status_reason: 'under_review' })]).toEqual(['Scheduled', 'Queued', 'Sending', 'Cancelled', 'Paused', 'On hold'])
  })
})

describe('money, times and permissions', () => {
  it('money never passes through floating point', () => {
    expect([formatKobo(100000), formatKobo(705), formatKobo(-50)]).toEqual(['₦1,000', '₦7.05', '-₦0.50'])
    expect([parseNaira('1,250.50'), parseNaira('₦5'), parseNaira('0.1'), parseNaira('-20'), parseNaira('abc'), parseNaira('1.234')]).toEqual([125050, 500, 10, -2000, null, null])
  })
  it('stores a business time as UTC', () => {
    expect(zonedToUtc('2027-01-05T09:30')).toBe('2027-01-05T08:30:00.000Z'); expect(zonedToUtc('2027-07-05T09:30', 'Europe/London')).toBe('2027-07-05T08:30:00.000Z'); expect(zonedToUtc('')).toBe(null)
  })
  it('only the Owner has any SMS switch by default', () => {
    expect(Object.values(smsCapabilities('Owner', {})).every(Boolean)).toBe(true)
    expect(Object.values({ ...smsCapabilities('Cashier', DEFAULT_STAFF_PERMS) }).some(Boolean)).toBe(false)
    expect(smsCapabilities('X', { canSendSms: true })).toMatchObject({ view: true, health: false }); expect(purposesFor(smsCapabilities('X', { canSendSms: true }))).toEqual(['marketing', 'appointment', 'service'])
    expect(reasonText('something_new')).toBe('something new')
  })
})

describe('why nobody can receive a message', () => {
  it('names each cause and what to do', () => {
    expect(nobodyReason({ matched: 0 }, true)).toBe('Nobody matches this selection. Choose other people.')
    expect(nobodyReason({ matched: 6, no_consent: 2, invalid_phone: 1, missing_phone: 1, suppressed: 1 }, true)).toBe('Nobody you chose can receive this message. 2 people have no SMS permission on record. If they already agreed, record it, then send. 2 people have no valid phone number. Correct it in their details. 1 person opted out and cannot be sent this.')
  })
})
