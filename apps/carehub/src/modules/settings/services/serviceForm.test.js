import { describe, it, expect } from 'vitest'
import { EMPTY_SERVICE_FORM, servicePayload, serviceFormFromRow, servicePriceText, serviceAvailabilityText } from './serviceForm.js'

const form = (over) => ({ ...EMPTY_SERVICE_FORM, name: 'Ultrasound', ...over })

describe('servicePayload before the care fields exist', () => {
  it('saves exactly the old row, with a blank price as null', () => {
    expect(servicePayload(form({ price: '', duration: '30' }))).toEqual({ name: 'Ultrasound', description: null, duration_minutes: 30, is_active: true, price_kobo: null })
    expect(servicePayload(form({ price: '15000' })).price_kobo).toBe(1500000)
  })
  it('sends no care column, so an unmigrated database is not asked for one', () => {
    const p = servicePayload(form({ price_type: 'range', price_min: '1', price_max: '2', availability_status: 'provider_confirmed' }))
    expect(Object.keys(p).sort()).toEqual(['description', 'duration_minutes', 'is_active', 'name', 'price_kobo'])
  })
  it('rejects a bad name, price or duration', () => {
    expect(() => servicePayload(form({ name: '  ' }))).toThrow(/name is required/)
    expect(() => servicePayload(form({ price: '-5' }))).toThrow(/0 or more/)
    expect(() => servicePayload(form({ price: 'abc' }))).toThrow(/0 or more/)
    expect(() => servicePayload(form({ duration: '2.5' }))).toThrow(/whole number/)
  })
})

describe('servicePayload with the care fields', () => {
  const care = { careFields: true }
  it('a fixed price is the booking price; other shapes clear it', () => {
    expect(servicePayload(form({ price_type: 'fixed', price: '15,000' }), care)).toMatchObject({ price_type: 'fixed', price_kobo: 1500000, price_min_kobo: null, price_max_kobo: null })
    expect(servicePayload(form({ price_type: 'starting_from', price: '9', price_min: '8000' }), care)).toMatchObject({ price_type: 'starting_from', price_kobo: null, price_min_kobo: 800000 })
    expect(servicePayload(form({ price_type: 'range', price_min: '5000', price_max: '20000' }), care)).toMatchObject({ price_min_kobo: 500000, price_max_kobo: 2000000 })
    expect(servicePayload(form({ price_type: 'requires_assessment', price: '100' }), care)).toMatchObject({ price_kobo: null, price_conditions: null })
  })
  it('asks for the amounts each shape needs, matching the database check', () => {
    expect(() => servicePayload(form({ price_type: 'fixed', price: '' }), care)).toThrow(/Enter the price/)
    expect(() => servicePayload(form({ price_type: 'starting_from' }), care)).toThrow(/starting price/)
    expect(() => servicePayload(form({ price_type: 'range', price_min: '10' }), care)).toThrow(/lowest and highest/)
    expect(() => servicePayload(form({ price_type: 'range', price_min: '10', price_max: '5' }), care)).toThrow(/must not be more/)
  })
  it('allows a fixed price of 0 for a free service', () => {
    expect(servicePayload(form({ price_type: 'fixed', price: '0' }), care).price_kobo).toBe(0)
  })
  it('keeps conditions and the "includes everything" flag only for a stated price', () => {
    const p = servicePayload(form({ price_type: 'fixed', price: '100', price_conditions: ' Excludes drugs ', price_includes_all_components: true }), care)
    expect(p).toMatchObject({ price_conditions: 'Excludes drugs', price_includes_all_components: true })
    expect(() => servicePayload(form({ price_type: 'fixed', price: '1', price_conditions: 'x'.repeat(501) }), care)).toThrow(/500/)
  })
  it('never sends "patient reported", and leaves it as it is', () => {
    expect(servicePayload(form({ availability_status: 'patient_reported' }), care)).not.toHaveProperty('availability_status')
  })
  it('confirms again only when asked, for a service already confirmed', () => {
    const prev = { availability_status: 'provider_confirmed' }
    expect(servicePayload(form({ availability_status: 'provider_confirmed', reconfirm: true }), { careFields: true, previous: prev })).toHaveProperty('availability_confirmed_at')
    expect(servicePayload(form({ availability_status: 'provider_confirmed' }), { careFields: true, previous: prev })).not.toHaveProperty('availability_confirmed_at')
    expect(servicePayload(form({ availability_status: 'provider_confirmed', reconfirm: true }), { careFields: true, previous: { availability_status: 'awaiting_confirmation' } })).not.toHaveProperty('availability_confirmed_at')
  })
  it('records the catalogue service, or none', () => {
    expect(servicePayload(form({ catalogue_service_id: 'c1' }), care).catalogue_service_id).toBe('c1')
    expect(servicePayload(form(), care).catalogue_service_id).toBeNull()
  })
})

describe('serviceFormFromRow', () => {
  it('reads an old row as fixed or contact, and a new row as stored', () => {
    expect(serviceFormFromRow({ name: 'A', price_kobo: 250000 })).toMatchObject({ price: '2500', price_type: 'fixed', availability_status: 'awaiting_confirmation' })
    expect(serviceFormFromRow({ name: 'A', price_kobo: null })).toMatchObject({ price: '', price_type: 'contact_provider' })
    expect(serviceFormFromRow({ name: 'A', price_type: 'range', price_min_kobo: 100000, price_max_kobo: 300000, availability_status: 'provider_confirmed' }))
      .toMatchObject({ price_min: '1000', price_max: '3000', availability_status: 'provider_confirmed' })
  })
  it('round-trips through servicePayload', () => {
    const row = { name: 'Scan', price_type: 'starting_from', price_min_kobo: 800000, price_kobo: null, duration_minutes: 20, is_active: true, catalogue_service_id: 'c9', availability_status: 'temporarily_unavailable' }
    expect(servicePayload(serviceFormFromRow(row), { careFields: true })).toMatchObject({ price_type: 'starting_from', price_min_kobo: 800000, duration_minutes: 20, catalogue_service_id: 'c9', availability_status: 'temporarily_unavailable' })
  })
})

describe('provider list wording', () => {
  it('never calls a blank price free', () => {
    expect(servicePriceText({ price_kobo: null })).toBe('Patients contact you for the price')
    expect(servicePriceText({ price_kobo: 0 })).toBe('₦0')
    expect(servicePriceText({ price_type: 'starting_from', price_min_kobo: 500000 })).toBe('From ₦5,000')
  })
  it('tells the provider when a confirmation has expired', () => {
    const now = Date.parse('2027-01-10T00:00:00Z')
    expect(serviceAvailabilityText({ availability_status: 'provider_confirmed', availability_review_due_at: '2027-01-01T00:00:00Z' }, now)).toMatch(/^Confirmation expired/)
    expect(serviceAvailabilityText({ availability_status: 'provider_confirmed', availability_review_due_at: '2027-03-01T00:00:00Z' }, now)).toMatch(/^Confirmed available, confirm again by/)
    expect(serviceAvailabilityText({ availability_status: 'awaiting_confirmation' })).toMatch(/patients are asked to call first/)
    expect(serviceAvailabilityText({ name: 'old row' })).toBeNull()
  })
})
