// NAFDAC's e-Reporting form as the worker knows it: the one file to change when the form does.
//
// NOTHING HERE IS GUESSED. `verified` stays false, and the worker submits nothing, until somebody has inspected the live form,
// written down what is there and had NAFDAC's permission confirmed (NAFDAC_CHECKLIST in the shared package).
//
// Known on 2026-12-31: the options, the required fields and the conditions (in the mapping). Not known: the page itself, because it
// opens only after its terms are accepted. It is a form in steps (Next, Previous) that keeps unsent reports in the browser, so opening it
// and moving between steps still has to be added to form.js, and "Report added to queue" must never be taken for a confirmation.
//
// A definition:
//   version       must equal NAFDAC_FORM_VERSION of the mapping: a new form needs both looked at
//   landmarks     selectors that must all be on the page. One missing = the form changed: stop, for a person
//   fields        by the mapping's names: { selector | label, kind: 'text' | 'date' | 'choice' | 'radio' | 'check', options? }
//                   check: ticked for Yes, unticked for No and for no answer (a box can start ticked)
//                   radio: options maps the mapped value to its selector. `label` is the exact visible label.
//   repeats       reactions, medicines: { item: selector of one entry, add: selector of its "add" button, fields }
//   criteria      in reactions.fields: { kind: 'checks', options: { 'Death': selector, ... } }
//   dateFormat    (iso) => the text the form expects
//   barriers      selectors of a CAPTCHA or another request for a person. Never worked around: stop, for a person
//   submit        selector of the final button
//   errors        selector of the messages that say an answer was not accepted
//   confirmation  { selector, text: RegExp, reference: RegExp | null }: what only a successful submission shows
export const NAFDAC_FORM = {
  version: 'ng-adr-2026-12-31',
  verified: false,
  landmarks: [],
  fields: {},
  repeats: {},
  dateFormat: null,
  barriers: [],
  submit: null,
  errors: null,
  confirmation: null,
}

// Seen on any site: no knowledge of NAFDAC's form is needed to recognise them.
export const COMMON_BARRIERS = [
  'iframe[src*="recaptcha"]', 'iframe[src*="hcaptcha"]', 'iframe[src*="challenges.cloudflare.com"]', '.g-recaptcha', '.h-captcha', '.cf-turnstile', '#challenge-form', 'input[type="password"]',
]
