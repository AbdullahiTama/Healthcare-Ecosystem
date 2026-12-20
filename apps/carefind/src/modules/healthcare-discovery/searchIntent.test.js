import { describe, it, expect } from 'vitest'
import { searchIntentUrl } from './searchIntent.js'

const parse = (url) => Object.fromEntries(new URL(url, 'https://carefind.test').searchParams)

describe('searchIntentUrl — one home search box, the right discovery tab', () => {
  it('treats an ordinary term as a medicine or product name, exactly as typed', () => {
    expect(parse(searchIntentUrl({ q: 'Amoxicillin 500mg' }))).toEqual({ tab: 'products', q: 'Amoxicillin 500mg' })
    expect(parse(searchIntentUrl({ q: 'Vitamin A' }))).toEqual({ tab: 'products', q: 'Vitamin A' })
    expect(parse(searchIntentUrl({ q: 'headache' }))).toEqual({ tab: 'products', q: 'headache' })
  })

  it('opens facilities of the named kind, keeping any other words as the search', () => {
    expect(parse(searchIntentUrl({ q: 'pharmacy near me' }))).toEqual({ tab: 'businesses', type: 'pharmacy' })
    expect(parse(searchIntentUrl({ q: 'find a hospital in Ikeja' }))).toEqual({ tab: 'businesses', type: 'hospital', q: 'Ikeja' })
    expect(parse(searchIntentUrl({ q: 'Lifeline Clinic' }))).toEqual({ tab: 'businesses', type: 'hospital', q: 'Lifeline' })
    expect(parse(searchIntentUrl({ q: 'diagnostic centre' }))).toEqual({ tab: 'businesses', type: 'laboratory' })
  })

  it('opens professionals for a profession or a title, keeping a name', () => {
    expect(parse(searchIntentUrl({ q: 'Dr Okafor' }))).toEqual({ tab: 'professionals', q: 'Okafor' })
    expect(parse(searchIntentUrl({ q: 'dentist' }))).toEqual({ tab: 'professionals' })
  })

  it('carries the place in ?state= and gives the same answer on every call', () => {
    const first = searchIntentUrl({ q: 'pharmacy', place: ' Kano ' })
    expect(parse(first)).toEqual({ tab: 'businesses', type: 'pharmacy', state: 'Kano' })
    expect(searchIntentUrl({ q: 'pharmacy', place: ' Kano ' })).toBe(first)
    expect(parse(searchIntentUrl({}))).toEqual({ tab: 'products' })
  })
})
