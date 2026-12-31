import { SERIOUSNESS_LABELS, answersForChoice, seriousnessChoice } from '@care-ecosystem/shared-pharmacovigilance'
import { SERIOUSNESS_HELP, SERIOUSNESS_KEYS, SEVERITIES, OUTCOMES } from '../constants.js'
import { blankReaction } from '../useSafetyDraft.js'
import { CheckRow, DurationField, Field, TextInput, TextArea, SelectInput, RadioRow, s } from '../ui.jsx'

const SERIOUS_OPTIONS = [
  { value: 'yes', label: 'Yes', help: 'It led to death, danger to life, hospital, lasting harm, a birth defect, or was medically important.' },
  { value: 'no', label: 'No' },
  { value: 'not_sure', label: 'Not sure', help: 'Recorded as unknown, never as “No”.' },
]

export default function ReactionsStep({ value, onChange, extended = false, narrative = '', onNarrative }) {
  const list = value && value.length > 0 ? value : [{ ...blankReaction() }]

  const patch = (index, next) => {
    onChange(list.map((r, i) => (i === index ? { ...r, ...next } : r)))
  }
  const seriousOf = (r) => r.serious || seriousnessChoice(r.seriousness)
  const add = () => onChange([...list, { ...blankReaction() }])
  const remove = (index) => {
    if (list.length <= 1) return
    onChange(list.filter((_, i) => i !== index))
  }

  return (
    <section aria-labelledby="sr-reactions-h">
      <h2 id="sr-reactions-h" style={s.h2}>What happened</h2>
      <p style={s.muted}>Describe the suspected side effect. Answer each question as best you can. “Not sure” is a valid answer and is never treated as “No”.</p>

      {extended && (
        <Field label="Tell us what happened, in your own words" htmlFor="sr-narrative" help="The whole story: what was taken, what happened and when, any treatment or tests, and how it went on. It is kept exactly as you write it.">
          <TextArea id="sr-narrative" rows={7} value={narrative} onChange={(e) => onNarrative(e.target.value)} maxLength={10000} />
        </Field>
      )}

      {list.map((r, i) => (
        <div key={r.reaction_id || `new-${i}`} style={s.card}>
          <div style={{ ...s.row, justifyContent: 'space-between' }}>
            <strong style={{ fontSize: 14 }}>Reaction {list.length > 1 ? i + 1 : ''}</strong>
            {list.length > 1 && (
              <button type="button" onClick={() => remove(i)} style={s.btnGhost} aria-label={`Remove reaction ${i + 1}`}>Remove</button>
            )}
          </div>

          <Field label="Describe the reaction" required htmlFor={`sr-desc-${i}`} help={extended ? 'One reaction, in a few words, for example “itchy rash”. Add each other reaction separately.' : 'What happened, in your own words.'}>
            <TextArea id={`sr-desc-${i}`} value={r.description} onChange={(e) => patch(i, { description: e.target.value })} maxLength={2000} />
          </Field>

          <Field label="How severe was it?" required htmlFor={`sr-sev-${i}`}>
            <SelectInput id={`sr-sev-${i}`} value={r.severity} onChange={(e) => patch(i, { severity: e.target.value })} options={SEVERITIES} />
          </Field>

          <Field label="What was the outcome?" required htmlFor={`sr-out-${i}`}>
            <SelectInput id={`sr-out-${i}`} value={r.outcome} onChange={(e) => patch(i, { outcome: e.target.value })} options={OUTCOMES} />
          </Field>

          <RadioRow
            name={`sr-serious-${i}`}
            legend="Was it serious? (required)"
            value={seriousOf(r)}
            onChange={(serious) => patch(i, { serious, seriousness: answersForChoice(serious, r.seriousness) })}
            options={SERIOUS_OPTIONS}
          />
          {seriousOf(r) === 'yes' && (
            <fieldset style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12, margin: '8px 0 0' }}>
              <legend style={{ fontSize: 13, fontWeight: 800, padding: '0 6px' }}>What made it serious? Choose all that apply.</legend>
              {SERIOUSNESS_KEYS.map((k) => (
                <CheckRow key={k} id={`sr-ser-${i}-${k}`} checked={r.seriousness[k] === 'yes'} label={SERIOUSNESS_LABELS[k]} help={SERIOUSNESS_HELP[k]}
                  onChange={(on) => patch(i, { serious: 'yes', seriousness: { ...r.seriousness, [k]: on ? 'yes' : 'no' } })} />
              ))}
              {extended && r.seriousness.other_medically_important === 'yes' && (
                <Field label="Describe the medically important condition" htmlFor={`sr-other-${i}`}>
                  <TextInput id={`sr-other-${i}`} value={r.otherDetail} onChange={(e) => patch(i, { otherDetail: e.target.value })} maxLength={500} autoComplete="off" />
                </Field>
              )}
            </fieldset>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, marginTop: 8 }}>
            <Field label="When it started" htmlFor={`sr-onset-${i}`}>
              <TextInput id={`sr-onset-${i}`} type="date" value={r.onsetDate} onChange={(e) => patch(i, { onsetDate: e.target.value })} max={new Date().toISOString().slice(0, 10)} />
            </Field>
            {extended ? <>
              <Field label="When it ended" htmlFor={`sr-end-${i}`} help="Leave empty if it has not ended.">
                <TextInput id={`sr-end-${i}`} type="date" value={r.endDate} onChange={(e) => patch(i, { endDate: e.target.value })} max={new Date().toISOString().slice(0, 10)} />
              </Field>
              <DurationField id={`sr-dur-${i}`} label="How long it lasted" value={r.durationValue} unit={r.durationUnit} recorded={r.duration} onChange={(next) => patch(i, next)} />
            </> : <Field label="How long it lasted" htmlFor={`sr-dur-${i}`}>
              <TextInput id={`sr-dur-${i}`} value={r.duration} onChange={(e) => patch(i, { duration: e.target.value })} maxLength={64} placeholder="e.g. 3 days" autoComplete="off" />
            </Field>}
          </div>
        </div>
      ))}

      <button type="button" onClick={add} style={s.btnGhost}>+ Add another reaction</button>
    </section>
  )
}

