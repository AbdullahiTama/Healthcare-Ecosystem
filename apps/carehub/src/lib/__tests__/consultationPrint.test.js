import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { esc, t, row, section, sig, isImageDataUrl, brandHeader, printConsultation, printPharmacyConsultation, EMPTY } from '../../modules/consultation/consultationPrint.js'
describe('esc, HTML escaping', () => {
  it('escapes markup that could be injected through user input', () => {
    expect(esc('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(esc('a & b')).toBe('a &amp; b')
    expect(esc('say "hi"')).toBe('say &quot;hi&quot;')
  })

  it('tolerates null and undefined', () => {
    expect(esc(null)).toBe('')
    expect(esc(undefined)).toBe('')
  })
})

describe('t, print value coercion', () => {
  // The printed sheet drops a row entirely when its value is missing, so an
  // absent value coerces to the EMPTY sentinel rather than to a printed glyph.
  it('renders empty or missing values as the EMPTY sentinel', () => {
    expect(t(null)).toBe(EMPTY)
    expect(t(undefined)).toBe(EMPTY)
    expect(t('')).toBe(EMPTY)
    expect(t(0)).toBe(EMPTY)
  })

  it('joins arrays and escapes each element', () => {
    expect(t(['oil', '<b>spa</b>'])).toBe('oil, &lt;b&gt;spa&lt;/b&gt;')
    expect(t(['', null, 'a'])).toBe('a')
  })

  it('returns a plain string escaped', () => {
    expect(t('<Good>')).toBe('&lt;Good&gt;')
  })
})

describe('row', () => {
  it('emits a table row for present values and nothing for missing ones', () => {
    expect(row('Name', 'Ayo')).toContain('<td class="k">Name</td>')
    expect(row('Name', 'Ayo')).toContain('>Ayo</td>')
    expect(row('Phone', null)).toBe('')
  })

  it('escapes the label as well as the value', () => {
    expect(row('<b>', 'v')).toContain('&lt;b&gt;')
  })
})

describe('section', () => {
  it('omits sections whose every value is missing', () => {
    expect(section('Empty', [['A', null], ['B', '']])).toBe('')
  })

  it('emits a heading and table for sections with any value', () => {
    const out = section('Vitals', [['BP', '120/80'], ['Temp', null]])
    expect(out).toContain('<div class="sec"><h3>Vitals</h3>')
    expect(out).toContain('BP')
    expect(out).toContain('120/80')
    expect(out).not.toContain('Temp')
  })

  it('escapes section titles', () => {
    expect(section('A<B', [['x', 'y']])).toContain('<h3>A&lt;B</h3>')
  })
})

describe('sig', () => {
  it('returns empty for a missing signature image', () => {
    expect(sig(null, 'Name', '2026-01-01')).toBe('')
  })

  it('accepts only PNG or JPEG data URLs', () => {
    expect(isImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    expect(isImageDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true)
    expect(isImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
    expect(isImageDataUrl('data:image/png;base64,abc" onerror="x')).toBe(false)
    expect(isImageDataUrl('https://example.com/a.png')).toBe(false)
    expect(sig('javascript:alert(1)', 'Ayo')).toBe('')
  })

  it('renders a signature image with name and date', () => {
    const html = sig('data:image/png;base64,xyz', 'Ayo', '2026-01-01')
    expect(html).toContain('<img src="data:image/png;base64,xyz"')
    expect(html).toContain('Ayo')
    expect(html).toContain('2026-01-01')
  })
})

describe('brandHeader', () => {
  it('renders a logo, name, address and phone', () => {
    const html = brandHeader({
      logo_url: '/logo.png',
      name: 'Midtown Pharmacy',
      address: '12 Broad St',
      city: 'Lagos',
      state: 'Lagos',
      phone: '0801',
    })
    expect(html).toContain('<img src="/logo.png"')
    expect(html).toContain('Midtown Pharmacy')
    expect(html).toContain('12 Broad St')
    expect(html).toContain('Lagos, Lagos')
  })

  it('omits the logo and blank address parts when absent', () => {
    const html = brandHeader({ name: 'X', city: '', state: '', phone: '' })
    expect(html).not.toContain('<img')
    expect(html).toContain('X')
  })

  it('escapes a logo URL so it cannot break out of the attribute', () => {
    const html = brandHeader({ name: 'X', logo_url: '/a.png" onload="alert(1)' })
    expect(html).not.toContain('" onload="alert(1)')
    expect(html).toContain('&quot; onload=&quot;alert(1)')
  })

  it('escapes injected business fields', () => {
    const html = brandHeader({ name: '<script>', city: '', state: '', phone: '' })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })
})

describe('printConsultation / printPharmacyConsultation', () => {
  let written

  beforeEach(() => {
    written = null
    const fakeWindow = {
      document: {
        write: (html) => { written = html },
        close: vi.fn(),
      },
      focus: vi.fn(),
      print: vi.fn(),
    }
    vi.stubGlobal('open', vi.fn(() => fakeWindow))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders a complete pharmacy consultation document', () => {
    printPharmacyConsultation(
      {
        client_name: 'Jane',
        consultation_date: '2026-01-01',
        provider_name: 'Dr X',
        data: JSON.stringify({
          client_info: { full_name: 'Jane', dob: '1990-01-01' },
          typing: {},
        }),
      },
      { name: 'Pharm' }
    )
    expect(written).toContain('Pharmacy Consultation Record')
    expect(written).toContain('<html><head><title>Pharmacy consultation record for Jane')
    expect(written).toContain('Jane')
  })

  it('prints the Patient ID, the new clinical fields, the signer and the addenda after the signed record', () => {
    printPharmacyConsultation(
      {
        client_name: 'Jane', consultation_date: '2026-12-01', provider_name: 'Pharm. Ade',
        signed_by_name: 'Ade Bello', signed_at: '2026-12-01T10:00:00Z',
        data: {
          client_info: { full_name: 'Jane', gender: 'Female', weight: '70', height: '170' },
          type_of_consultation: { selected: ['chronic_disease', 'new_symptom_otc'] },
          chronic_review: { conditions: ['Diabetes'], control: 'Poorly controlled' },
          medical_history: { surgical: 'Appendicectomy 2010' },
          female: { pregnant: 'no', breastfeeding: 'yes' },
          vitals: { resp_rate: '18', spo2: '97' },
          assessment: { treatment_provided: 'Wound dressing', referral_yesno: 'yes', referral_to: 'General Hospital', referral_reason: 'HbA1c' },
        },
      },
      { name: 'Pharm' },
      { patientNo: 'PT-00012', amendments: [{ kind: 'correction', body: 'BP was 150/95', reason: 'Typed wrongly', author_name: 'Ade Bello', created_at: '2026-12-02T09:00:00Z' }] },
    )
    expect(written).toContain('Patient ID: <strong>PT-00012</strong>')
    expect(written).toContain('Chronic disease review')
    expect(written).toContain('Acute symptoms / minor ailment')
    expect(written).toContain('Poorly controlled')
    expect(written).toContain('Appendicectomy 2010')
    expect(written).toContain('24.2 (Healthy weight)')
    expect(written).toContain('97%')
    expect(written).toContain('Yes: to General Hospital: HbA1c')
    expect(written).toContain('Completed and signed by Ade Bello')
    expect(written).toContain('Addenda and corrections after signing')
    expect(written).toContain('BP was 150/95')
    expect(written).toContain('Reason: Typed wrongly')
    expect(written.indexOf('Completed and signed by')).toBeLessThan(written.indexOf('Addenda and corrections'))
  })

  it('never writes a signature that is not a drawn image into the print window', () => {
    printPharmacyConsultation(
      { client_name: 'Jane', data: { consent: { agreed: true, signature: 'x" onerror="alert(1)' }, pharmacist: { name: 'A', signature: 'javascript:alert(1)' } } },
      { name: 'Pharm' },
    )
    expect(written).not.toContain('onerror="alert(1)')
    expect(written).not.toContain('javascript:alert')
  })

  it('escapes a malicious client name in the skincare template', () => {
    printConsultation(
      { client_name: '<img src=x onerror=alert(1)>', consultation_date: '2026-01-01', data: 'not-json{' },
      { name: 'Pharm' }
    )
    expect(written).not.toContain('<img src=x onerror=alert(1)>')
  })

  it('renders a complete skincare consultation document', () => {
    printConsultation(
      {
        client_name: 'Ayo',
        consultation_date: '2026-01-01',
        provider_name: 'T',
        data: JSON.stringify({
          client_info: { full_name: 'Ayo' },
          skin_concerns: { selected: ['Acne', 'Melasma'] },
        }),
      },
      { name: 'Glow Clinic' }
    )
    expect(written).toContain('Skin &amp; Aesthetic Consultation Form')
    expect(written).toContain('Ayo')
    expect(written).toContain('Acne')
  })
})
