// The words CareFind uses for availability, price, insurance and checks (src/lib/careLabels.js). These are business
// rules: a missing price is never "free", a listed service is never "available" until the provider confirms it, and a
// check always says what was checked.
import { describe, it, expect } from 'vitest'
import {
  availabilityLabel, priceLabel, priceNote, serviceMatchLabel, insuranceLabel, verificationLabel,
  parseServiceSlug, serviceName, ACCESS_TEXT,
} from '../../lib/careLabels.js'

describe('availabilityLabel', () => {
  it('says "available" only for a provider confirmation, with its date', () => {
    const l = availabilityLabel({ availability_status: 'provider_confirmed', availability_confirmed_at: '2026-12-01T10:00:00Z' })
    expect(l.tone).toBe('confirmed')
    expect(l.text).toMatch(/^Available: confirmed by the provider on /)
    expect(l.text).toMatch(/2026/)
  })
  it('treats a listed but unconfirmed service as something to call about', () => {
    for (const status of [undefined, 'awaiting_confirmation', 'something_new']) {
      const l = availabilityLabel({ availability_status: status })
      expect(l.tone).toBe('unknown')
      expect(l.text).not.toMatch(/^Available/)
      expect(l.text).toMatch(/call to confirm/i)
    }
  })
  it('says an expired confirmation is old, not current', () => {
    const l = availabilityLabel({ availability_status: 'confirmation_expired', availability_confirmed_at: '2026-01-05T00:00:00Z' })
    expect(l.tone).toBe('unknown')
    expect(l.text).toMatch(/^Last confirmed .*call to check/)
  })
  it('names a patient report as a patient report', () => {
    expect(availabilityLabel({ availability_status: 'patient_reported' }).text).toMatch(/not confirmed by the provider/)
  })
  it('separates paused from not offered', () => {
    expect(availabilityLabel({ availability_status: 'temporarily_unavailable' }).tone).toBe('paused')
    expect(availabilityLabel({ availability_status: 'not_offered' }).text).toBe('Not offered here')
  })
  it('ignores a malformed date instead of printing "Invalid Date"', () => {
    expect(availabilityLabel({ availability_status: 'provider_confirmed', availability_confirmed_at: 'nope' }).text)
      .toBe('Available: confirmed by the provider')
  })
})

describe('priceLabel', () => {
  it('shows a fixed price from price_kobo in naira', () => {
    expect(priceLabel({ price_type: 'fixed', price_kobo: 1500000 })).toBe('₦15,000')
  })
  it('never calls a missing price free', () => {
    for (const s of [{}, { price_type: 'fixed', price_kobo: null }, { price_type: 'contact_provider' }, { price_kobo: null }]) {
      const text = priceLabel(s)
      expect(text).not.toMatch(/free/i)
      expect(text).toBe('Contact the provider for the price')
    }
  })
  it('keeps starting-from and range shapes, and needs both ends for a range', () => {
    expect(priceLabel({ price_type: 'starting_from', price_min_kobo: 500000 })).toBe('From ₦5,000')
    expect(priceLabel({ price_type: 'range', price_min_kobo: 500000, price_max_kobo: 2000000 })).toBe('₦5,000 – ₦20,000')
    expect(priceLabel({ price_type: 'range', price_min_kobo: 500000, price_max_kobo: null })).toBe('Contact the provider for the price')
  })
  it('does not use the fixed column for a range or the range columns for a fixed price', () => {
    expect(priceLabel({ price_type: 'fixed', price_min_kobo: 100, price_kobo: null })).toBe('Contact the provider for the price')
    expect(priceLabel({ price_type: 'starting_from', price_kobo: 100 })).toBe('Contact the provider for the price')
  })
  it('words assessment-based and unavailable prices', () => {
    expect(priceLabel({ price_type: 'requires_assessment' })).toBe('Price after assessment')
    expect(priceLabel({ price_type: 'unavailable' })).toBe('Price not available')
  })
})

describe('priceNote', () => {
  it('warns when a price leaves parts out and dates it', () => {
    const n = priceNote({ price_type: 'fixed', price_kobo: 100, price_includes_all_components: false, price_updated_at: '2026-11-02T00:00:00Z' })
    expect(n).toMatch(/May not include every part of the service/)
    expect(n).toMatch(/price updated/)
  })
  it('has nothing to say about a price that was not given', () => {
    expect(priceNote({ price_type: 'contact_provider', price_includes_all_components: false })).toBeNull()
    expect(priceNote({})).toBeNull()
  })
  it('passes the provider conditions through as text', () => {
    expect(priceNote({ price_conditions: 'Excludes drugs' })).toBe('Excludes drugs')
  })
})

describe('serviceMatchLabel', () => {
  it('never says a registry record offers a service', () => {
    const t = serviceMatchLabel({ kind: 'registry' }, 'ultrasound scan')
    expect(t).toMatch(/services are not listed/)
    expect(t).toMatch(/Call to ask about ultrasound scan/)
  })
  it('says a type-only match is not listed by the provider', () => {
    expect(serviceMatchLabel({ kind: 'business', service_match: 'facility_type_only' }, 'X-ray')).toMatch(/^Not listed by this provider/)
  })
  it('adds nothing when the provider lists the service', () => {
    expect(serviceMatchLabel({ kind: 'business', service_match: 'listed' })).toBeNull()
  })
})

describe('insuranceLabel', () => {
  it('distinguishes a network listing from what the provider says', () => {
    expect(insuranceLabel({ listing_status: 'listed_in_network', scheme_name: 'NHIA' })).toMatch(/^Listed in the NHIA network\. Ask your scheme what your plan covers/)
    expect(insuranceLabel({ listing_status: 'provider_reported', scheme_name: 'Hygeia HMO' })).toMatch(/^The provider says they accept Hygeia HMO: check with your scheme/)
  })
  it('never claims a plan covers a visit', () => {
    const t = insuranceLabel({ listing_status: 'listed_in_network', scheme_name: 'NHIA' })
    expect(t).not.toMatch(/covered|covers your/i)
  })
  it('shows nothing for an ended or unknown listing', () => {
    expect(insuranceLabel({ listing_status: 'listing_ended', scheme_name: 'NHIA' })).toBeNull()
    expect(insuranceLabel({})).toBeNull()
  })
})

describe('verificationLabel', () => {
  it('names what was checked, against what and when', () => {
    const t = verificationLabel({ kind: 'facility_identity', source: 'a site visit', verified_at: '2026-10-10T00:00:00Z' })
    expect(t).toMatch(/^Facility identity checked against a site visit, /)
  })
  it('marks an expired record', () => {
    expect(verificationLabel({ kind: 'pharmacy_premises', expired: true })).toMatch(/\(expired: may no longer apply\)$/)
  })
  it('shows nothing for a kind it has no words for, rather than a bare "verified"', () => {
    expect(verificationLabel({ kind: 'mystery' })).toBeNull()
  })
})

describe('service slugs', () => {
  it('lets only a well-formed slug through from the URL', () => {
    expect(parseServiceSlug(' Antenatal-Care ')).toBe('antenatal-care')
    expect(parseServiceSlug('x-ray')).toBe('x-ray')
    for (const bad of ['', null, '../admin', 'a b', 'x'.repeat(61), "dental';--", '-dental', 'dental-']) expect(parseServiceSlug(bad)).toBe('')
  })
  it('prefers the live catalogue name, then the built-in one', () => {
    expect(serviceName('ultrasound', [{ slug: 'ultrasound', name: 'Ultrasound (obstetric and general)' }])).toBe('Ultrasound (obstetric and general)')
    expect(serviceName('ultrasound')).toBe('Ultrasound scan')
    expect(serviceName('unknown-thing')).toBeNull()
  })
  it('has words for every accessibility feature the database allows', () => {
    for (const f of ['wheelchair_access', 'ramp', 'accessible_toilet', 'accessible_consultation_room', 'lift', 'accessible_parking', 'sign_language', 'communication_assistance']) {
      expect(ACCESS_TEXT[f]).toBeTruthy()
    }
  })
})
