# Draft translations (not shown in the app)

These files hold **unreviewed, machine-assisted drafts** of the safety and health messages in `../messages/en.js`
(every key that does not start with `ui.`; interface text is in `../messages/<code>.js` and is shown). Nothing in
the app imports this folder (`../i18n.test.js` checks), so a draft is never shown to anyone.

Emergency and clinical text is never shown machine-translated. To publish a message in a language:

1. A fluent speaker with health-communication experience reviews the draft against the English, using
   `docs/carefind/TRANSLATION_REVIEW.md`, and corrects it.
2. Copy the corrected entry into `../messages/<code>.js` as
   `{ text: '…', reviewedBy: 'Full name, role', reviewedOn: 'YYYY-MM-DD' }`.
3. Run `npx vitest run src/i18n` (in `apps/carefind`). After changing a draft, regenerate the review sheet with
   `node scripts/translation-review-sheet.mjs`. Once every message in a language is reviewed, the picker stops saying
   "not translated yet" and the page's `lang` becomes that language.
