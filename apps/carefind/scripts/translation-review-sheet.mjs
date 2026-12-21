// Writes docs/carefind/TRANSLATION_REVIEW.md from src/i18n/messages/en.js and src/i18n/drafts/*.js.
// Run from apps/carefind: node scripts/translation-review-sheet.mjs
import { fileURLToPath, pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
const here = dirname(fileURLToPath(import.meta.url))
const base = pathToFileURL(resolve(here, '../src/i18n')).href
const en = (await import(`${base}/messages/en.js`)).default
const langs = [['ha','Hausa'],['yo','Yoruba'],['ig','Igbo'],['pcm','Nigerian Pidgin']]
let out = `# CareFind translation review sheet

Status: **drafts, not reviewed, not shown in the app.** Written 2026-12-21 as machine-assisted drafts of the English
messages in \`apps/carefind/src/i18n/messages/en.js\`. The drafts live in \`apps/carefind/src/i18n/drafts/\`, which the
app never imports.

Every message here is emergency-safety text on the Emergency help page (\`/emergency\`). CareFind shows none of it in
another language until a named person has reviewed it (rule: \`apps/carefind/src/i18n/index.js\`). A draft may be wrong
in ways that matter, for example by sounding as if CareFind sends an ambulance, or by softening "call 112 now".

## What a reviewer checks, for each message

1. The meaning matches the English exactly: nothing added, nothing softened, nothing left out.
2. "112" stays as written, and the instruction to call it is as direct as in English.
3. It never suggests that CareFind sends an ambulance, contacts anyone or confirms a facility can take a patient.
4. The words are the ones people in the language community use for these things: emergency, ambulance, pregnancy,
   childbirth, hospital. Prefer clear everyday words to formal ones.
5. Spelling and tone marks are correct (Yoruba and Igbo diacritics; Hausa hooked letters ɓ ɗ ƙ).

## How to publish a reviewed language

Copy each corrected message into \`apps/carefind/src/i18n/messages/<code>.js\` as
\`{ text: '…', reviewedBy: 'Full name, role', reviewedOn: 'YYYY-MM-DD' }\`, then run \`npx vitest run src/i18n\` in
\`apps/carefind\`. A language is switched on, message by message, as entries are added.

This sheet is generated: after a draft changes, run \`node scripts/translation-review-sheet.mjs\` in \`apps/carefind\`.
`
for (const [code, name] of langs) {
  const d = (await import(`${base}/drafts/${code}.js`)).default
  out += `\n## ${name} (\`${code}\`)\n\nReviewer: ______________________  Role: ______________________  Date: ____________\n\n| Key | English | Draft | Approved / correction |\n|---|---|---|---|\n`
  for (const k of Object.keys(en)) out += `| \`${k}\` | ${en[k].replace(/\|/g,'\\|')} | ${d[k].replace(/\|/g,'\\|')} |  |\n`
}
writeFileSync(resolve(here, "../../../docs/carefind/TRANSLATION_REVIEW.md"), out)
console.log("Wrote docs/carefind/TRANSLATION_REVIEW.md")
