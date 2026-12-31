// Fills and submits the form in a browser, from a form definition. It knows nothing about NAFDAC's form itself.
import { COMMON_BARRIERS } from './formDefinition.js'
import { browserProblem, forAPerson, passing } from './problem.js'

const ACTION_MS = 15000
const empty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)
// Yes and No are both answers: No unticks a box that starts ticked.
const inWords = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v !== 'boolean' ? v : v ? 'Yes' : 'No']))

// `where`: the page, or one entry of a repeated section.
const find = (where, f) => (f.selector ? where.locator(f.selector) : where.getByLabel(f.label, { exact: true }))

async function onlyOne(where, f, name) {
  const el = find(where, f)
  // Give a field that appears after another answer a moment to be there.
  await el.first().waitFor({ state: 'attached', timeout: ACTION_MS }).catch(() => {})
  const n = await el.count()
  if (n !== 1) throw forAPerson('form_changed', `${name}: found ${n}`)
  return el
}

// Puts one answer in and reads it back. A form that changed what was typed is not submitted.
async function answer(where, form, f, name, value) {
  if (f.kind === 'checks') {
    for (const v of value) {
      if (!f.options[v]) throw forAPerson('mapping', `${name}: option not on the form`)
      const box = await onlyOne(where, { selector: f.options[v] }, name)
      await box.check({ timeout: ACTION_MS })
    }
    return
  }
  if (f.kind === 'radio') {
    const selector = f.options[value]
    if (!selector) throw forAPerson('mapping', `${name}: option not on the form`)
    await (await onlyOne(where, { selector }, name)).check({ timeout: ACTION_MS })
    return
  }
  const el = await onlyOne(where, f, name)
  if (f.kind === 'check') { await el.setChecked(value === 'Yes', { timeout: ACTION_MS }); return }
  if (f.kind === 'choice') {
    const labels = await el.locator('option').allTextContents()
    if (!labels.some((l) => l.trim() === value)) throw forAPerson('mapping', `${name}: option not on the form`)
    await el.selectOption({ label: value }, { timeout: ACTION_MS })
    if ((await el.locator('option:checked').textContent())?.trim() !== value) throw forAPerson('form_changed', `${name}: not kept as chosen`)
    return
  }
  const text = f.kind === 'date' ? form.dateFormat(value) : String(value)
  await el.fill(text, { timeout: ACTION_MS })
  // A page may keep line breaks its own way; nothing else may differ (a length limit would cut a story short).
  const norm = (s) => s.replace(/\r\n/g, '\n')
  if (norm(await el.inputValue()) !== norm(text)) throw forAPerson('form_changed', `${name}: not kept as written`)
}

async function answers(where, form, fields, values, prefix) {
  for (const [key, value] of Object.entries(values)) {
    if (empty(value)) continue
    if (!fields?.[key]) throw forAPerson('mapping', `${prefix}${key}: no place on the form`)
  }
  // In the definition's order: a question that opens another comes first.
  for (const [key, f] of Object.entries(fields || {})) if (!empty(values[key])) await answer(where, form, f, prefix + key, values[key])
}

const visible = async (page, selectors) => {
  for (const s of selectors) if (await page.locator(s).first().isVisible().catch(() => false)) return s
  return null
}
export async function stopAtBarrier(page, form) {
  if (await visible(page, [...COMMON_BARRIERS, ...form.barriers])) throw forAPerson('captcha', 'the form asked for a person')
}

export async function openForm(page, form, url) {
  let res
  try { res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }) } catch (e) { throw browserProblem(e, 'open') }
  const status = res?.status() ?? 0
  if ([401, 403, 407, 429, 451].includes(status)) throw forAPerson('access_denied', `status ${status}`)
  if (status >= 500) throw passing('form_unavailable', `status ${status}`)
  if (status >= 400) throw forAPerson('form_changed', `status ${status}`)
  await page.locator(form.landmarks[0]).first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => {})
  await stopAtBarrier(page, form)
  if (new URL(page.url()).host !== new URL(url).host) throw forAPerson('form_changed', 'moved to another site')
  const lost = []
  for (const s of form.landmarks) if (!(await page.locator(s).count())) lost.push(s)
  if (lost.length) throw forAPerson('form_changed', `missing: ${lost.join(' ')}`)
}

// `mapping`: the result of mapToNafdac().
export async function fillForm(page, form, mapping) {
  try {
    const { patient, reporter, description, history, comments } = mapping
    const flat = (prefix, o) => Object.fromEntries(Object.entries(inWords(o)).map(([k, v]) => [`${prefix}.${k}`, v]))
    await answers(page, form, form.fields, { ...flat('patient', patient), description, history, comments, ...flat('reporter', reporter) }, '')
    for (const section of ['reactions', 'medicines']) {
      const def = form.repeats[section]
      if (!def) throw forAPerson('mapping', `${section}: no place on the form`)
      for (const [i, values] of mapping[section].entries()) {
        if (i >= await page.locator(def.item).count()) {
          await page.locator(def.add).click({ timeout: ACTION_MS })
          await page.locator(def.item).nth(i).waitFor({ state: 'visible', timeout: ACTION_MS }).catch(() => { throw forAPerson('form_changed', `${section}[${i}]: not added`) })
        }
        await answers(page.locator(def.item).nth(i), form, def.fields, inWords(values), `${section}[${i}].`)
      }
      if (await page.locator(def.item).count() !== mapping[section].length) throw forAPerson('form_changed', `${section}: another number of entries than the report`)
    }
  } catch (e) { throw browserProblem(e, 'fill') }
}

export async function checkForm(page, form) {
  await stopAtBarrier(page, form)
  const shown = form.errors ? await page.locator(form.errors).filter({ visible: true }).count() : 0
  if (shown) throw forAPerson('rejected_by_form', `${shown} answers not accepted before submitting`)
  const button = page.locator(form.submit)
  if (await button.count() !== 1) throw forAPerson('form_changed', 'the submit button')
  if (!(await button.isEnabled())) throw forAPerson('rejected_by_form', 'the submit button is not available')
}

// Presses Submit once and says what was seen. It never throws: after the click, not knowing is an answer of its own.
//   { outcome: 'submitted', evidence, reference } | { outcome: 'requires_attention' | 'unconfirmed', category, diagnostic }
export async function submitForm(page, form, { waitMs = 60000 } = {}) {
  const { selector, text, reference } = form.confirmation
  try {
    await page.locator(form.submit).click({ timeout: ACTION_MS, noWaitAfter: true })
  } catch (e) { return { outcome: 'unconfirmed', category: browserProblem(e).category, diagnostic: 'while pressing Submit' } }
  const until = Date.now() + waitMs
  while (Date.now() < until) {
    try {
      const said = (await page.locator(selector).filter({ visible: true }).allInnerTexts()).join('\n')
      const hit = text.exec(said)
      // Only the words of the confirmation are kept: the rest of the page can repeat what was reported.
      if (hit) return { outcome: 'submitted', evidence: `The form showed: “${hit[0].trim().slice(0, 300)}”`, reference: (reference && reference.exec(said)?.[1]?.slice(0, 200)) || null }
      const refused = form.errors ? await page.locator(form.errors).filter({ visible: true }).count() : 0
      if (refused && await page.locator(form.submit).isVisible()) return { outcome: 'requires_attention', category: 'rejected_by_form', diagnostic: `${refused} answers not accepted` }
      await page.waitForTimeout(250)
    } catch (e) {
      if (page.isClosed()) return { outcome: 'unconfirmed', category: 'browser', diagnostic: 'the browser closed after Submit' }
      // The page is changing. Look again.
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  return { outcome: 'unconfirmed', category: 'no_confirmation', diagnostic: `nothing seen in ${Math.round(waitMs / 1000)} s` }
}
