import { describe, it, expect } from 'vitest'
import { stepMessage } from './appointmentSteps'

describe('stepMessage (CODE_AUDIT A108)', () => {
  it('says nothing for ok', () => {
    expect(stepMessage('ok', 'confirm')).toBeNull()
    expect(stepMessage('ok', 'complete')).toBeNull()
  })

  it.each([
    ['not_pending', /Only a pending appointment/, 'warning'],
    ['not_confirmed', /Confirm the appointment before completing/, 'warning'],
    ['forbidden', /another business/, 'error'],
    ['hospital', /Care Coordination/, 'warning'],
    ['not_found', /no longer exists/, 'error'],
  ])('explains %s', (word, text, type) => {
    const m = stepMessage(word, 'complete')
    expect(m.text).toMatch(text)
    expect(m.type).toBe(type)
  })

  it('falls back to a step-specific sentence for an unexpected word, never the raw word', () => {
    expect(stepMessage('unknown', 'confirm')).toEqual({ text: 'Could not confirm the appointment. Please try again.', type: 'error' })
    expect(stepMessage('weird_word', 'complete').text).toBe('Could not complete the appointment. Please try again.')
  })
})
