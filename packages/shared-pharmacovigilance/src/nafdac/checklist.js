// What has to be verified on NAFDAC's live form, or agreed with NAFDAC, before a report may be submitted by a program.
// status: 'open' (nobody has checked) or 'verified'. Shown to administrators; the worker refuses to submit while any is open.
//
// On 2026-12-31 the form was opened to its terms page and no further, and the definition it loads for itself was read
// (https://vigiflow-eforms.who-umc.org/formdata/form/b17615bf-3628-40d0-a816-c08eba51d2a0). Its terms were not accepted and nothing was submitted.
export const NAFDAC_FORM_URL = 'https://vigiflow-eforms.who-umc.org/ng/adr'

const open = (id, label, detail) => ({ id, label, detail, status: 'open' })
const verified = (id, label, detail) => ({ id, label, detail, status: 'verified', on: '2026-12-31' })
export const NAFDAC_CHECKLIST = [
  verified('countries', 'The complete country list', 'The 249 countries, by the same codes, and “European Union”. The form starts with a country already chosen.'),
  verified('routes', 'The complete list of routes, after choosing “ALL”', 'Twelve. “Topical”, on older reports, is not one of them and needs a person.'),
  verified('outcomes', 'The reaction outcome options', 'Six: Recovered/Resolved, Recovering/Resolving, Not Recovered/Not Resolved, Recovered with some lasting effects, Fatal, Unknown.'),
  verified('reaction_duration_units', 'All duration units for a reaction', 'Year, Month, Week, Day, Hour, Minute and Second.'),
  verified('medicine_duration_units', 'All duration units for a medicine', 'Year, Month, Week, Day, Hour and Minute.'),
  verified('required_fields', 'Which fields are required and which are optional', 'Required: initials, sex, date of birth or age, description, each reaction’s start date, profession, and a telephone number or an e-mail address.'),
  verified('conditional_questions', 'Questions that appear only after certain answers', 'Pregnant and Lactating after Female; the reasons after “Serious: Yes”; a description after “Other medically important condition”.'),
  verified('attachments', 'Whether files can be attached', 'No. The form has no place for a file.'),
  open('confirmation', 'What the form shows after a successful submission', 'Its texts include “Report successfully sent” and “Case number”, not yet seen after a real submission. “Report added to queue” is not a confirmation: the report is still in the browser.'),
  open('reference_format', 'Whether a reference is given, and its format', 'The form’s texts mention a case number. Its format has not been seen.'),
  open('acknowledgement', 'How and when NAFDAC acknowledges a report', ''),
  open('automation_permitted', 'NAFDAC’s permission for automated submission', 'Needed in writing, and who may accept the form’s terms for each report. NAFDAC’s and the UMC’s terms of use and the transfer of personal data must be reviewed.'),
]
export const openChecks = () => NAFDAC_CHECKLIST.filter((c) => c.status !== 'verified')
