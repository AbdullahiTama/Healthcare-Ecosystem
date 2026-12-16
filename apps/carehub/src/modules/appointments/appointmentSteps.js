// What staff see when Confirm or Complete does not go through. The database functions answer with one word
// (confirm_appointment / complete_appointment_and_release, carehub_20270315); each word gets a sentence that says what
// happened and, where there is one, what to do. Kept apart from the page so it can be tested on its own.
const MESSAGES = {
  not_pending: { text: 'Only a pending appointment can be confirmed. Refresh to see its current status.', type: 'warning' },
  not_confirmed: { text: 'Confirm the appointment before completing it. Refresh to see its current status.', type: 'warning' },
  forbidden: { text: 'This appointment belongs to another business.', type: 'error' },
  hospital: { text: 'Hospital appointments are confirmed and completed in Care Coordination.', type: 'warning' },
  not_found: { text: 'This appointment no longer exists. Refresh the list.', type: 'error' },
}

const FALLBACK = {
  confirm: 'Could not confirm the appointment. Please try again.',
  complete: 'Could not complete the appointment. Please try again.',
}

// word: the function's answer. step: 'confirm' | 'complete'. Returns null for 'ok'.
export function stepMessage(word, step) {
  if (word === 'ok') return null
  return MESSAGES[word] || { text: FALLBACK[step] || FALLBACK.confirm, type: 'error' }
}
