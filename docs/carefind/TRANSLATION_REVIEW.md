# CareFind translation review sheet

Status: **drafts, not reviewed, not shown in the app.** Written 2026-12-21 as machine-assisted drafts of the English
messages in `apps/carefind/src/i18n/messages/en.js`. The drafts live in `apps/carefind/src/i18n/drafts/`, which the
app never imports.

Every message here is emergency-safety text on the Emergency help page (`/emergency`). CareFind shows none of it in
another language until a named person has reviewed it (rule: `apps/carefind/src/i18n/index.js`). A draft may be wrong
in ways that matter, for example by sounding as if CareFind sends an ambulance, or by softening "call 112 now".

## What a reviewer checks, for each message

1. The meaning matches the English exactly: nothing added, nothing softened, nothing left out.
2. "112" stays as written, and the instruction to call it is as direct as in English.
3. It never suggests that CareFind sends an ambulance, contacts anyone or confirms a facility can take a patient.
4. The words are the ones people in the language community use for these things: emergency, ambulance, pregnancy,
   childbirth, hospital. Prefer clear everyday words to formal ones.
5. Spelling and tone marks are correct (Yoruba and Igbo diacritics; Hausa hooked letters ɓ ɗ ƙ).

## How to publish a reviewed language

Copy each corrected message into `apps/carefind/src/i18n/messages/<code>.js` as
`{ text: '…', reviewedBy: 'Full name, role', reviewedOn: 'YYYY-MM-DD' }`, then run `npx vitest run src/i18n` in
`apps/carefind`. A language is switched on, message by message, as entries are added.

This sheet is generated: after a draft changes, run `node scripts/translation-review-sheet.mjs` in `apps/carefind`.

## Hausa (`ha`)

Reviewer: ______________________  Role: ______________________  Date: ____________

| Key | English | Draft | Approved / correction |
|---|---|---|---|
| `emergency.title` | Emergency help | Taimakon gaggawa |  |
| `emergency.lead` | If you think someone's life is in danger, call 112 now. It is free from any phone in Nigeria. | Idan kana tunanin rayuwar wani na cikin haɗari, ka kira 112 yanzu. Kiran kyauta ne daga kowace waya a Najeriya. |  |
| `emergency.call` | Call 112 | Kira 112 |  |
| `emergency.noDispatch` | CareFind does not send an ambulance or contact anyone for you. Calling 112 connects you to the emergency services directly. | CareFind ba ya aika motar asibiti ko tuntuɓar kowa a madadinka. Kiran 112 yana haɗa ka kai tsaye da hukumomin agajin gaggawa. |  |
| `emergency.findHeading` | Find emergency care | Nemi kulawar gaggawa |  |
| `emergency.departments` | Emergency departments near you | Sassan agajin gaggawa na asibitoci kusa da kai |  |
| `emergency.obstetric` | Emergency care in pregnancy and childbirth | Kulawar gaggawa a lokacin ciki da haihuwa |  |
| `emergency.listingNote` | These lists show facilities that list the service, and whether the provider has confirmed it and when. A listing does not mean the facility can take a patient right now: call ahead if you can, and if you cannot, go to the nearest hospital. | Waɗannan jerin suna nuna cibiyoyin lafiya da suka lissafa wannan sabis, da kuma ko mai bayar da sabis ɗin ya tabbatar da shi da lokacin da ya tabbatar. Kasancewa a jerin ba yana nufin cibiyar za ta iya karɓar mara lafiya a yanzu ba: ka kira su kafin ka je idan za ka iya, idan kuma ba za ka iya ba, ka je asibiti mafi kusa. |  |

## Yoruba (`yo`)

Reviewer: ______________________  Role: ______________________  Date: ____________

| Key | English | Draft | Approved / correction |
|---|---|---|---|
| `emergency.title` | Emergency help | Ìrànlọ́wọ́ pàjáwìrì |  |
| `emergency.lead` | If you think someone's life is in danger, call 112 now. It is free from any phone in Nigeria. | Tí o bá rò pé ẹ̀mí ẹnìkan wà nínú ewu, pe 112 ní báyìí. Ọ̀fẹ́ ni láti orí fóònù èyíkéyìí ní Nàìjíríà. |  |
| `emergency.call` | Call 112 | Pe 112 |  |
| `emergency.noDispatch` | CareFind does not send an ambulance or contact anyone for you. Calling 112 connects you to the emergency services directly. | CareFind kì í rán ọkọ̀ aláìsàn (ambulance) tàbí kàn sí ẹnikẹ́ni fún ọ. Pípe 112 máa so ọ́ pọ̀ tààrà mọ́ àwọn iṣẹ́ pàjáwìrì. |  |
| `emergency.findHeading` | Find emergency care | Wá ìtọ́jú pàjáwìrì |  |
| `emergency.departments` | Emergency departments near you | Ẹ̀ka pàjáwìrì ilé ìwòsàn tó wà nítòsí rẹ |  |
| `emergency.obstetric` | Emergency care in pregnancy and childbirth | Ìtọ́jú pàjáwìrì nígbà oyún àti ìbímọ |  |
| `emergency.listingNote` | These lists show facilities that list the service, and whether the provider has confirmed it and when. A listing does not mean the facility can take a patient right now: call ahead if you can, and if you cannot, go to the nearest hospital. | Àwọn àkójọ yìí ń fi àwọn ilé ìwòsàn tí wọ́n kọ iṣẹ́ yìí sílẹ̀ hàn, àti bóyá olùpèsè ti fìdí rẹ̀ múlẹ̀ àti ìgbà tí ó ṣe bẹ́ẹ̀. Wíwà nínú àkójọ kò túmọ̀ sí pé ilé ìwòsàn náà lè gba aláìsàn ní báyìí: pè wọ́n ṣáájú tí o bá lè ṣe é, tí o kò bá sì lè ṣe é, lọ sí ilé ìwòsàn tó sún mọ́ ọ jù. |  |

## Igbo (`ig`)

Reviewer: ______________________  Role: ______________________  Date: ____________

| Key | English | Draft | Approved / correction |
|---|---|---|---|
| `emergency.title` | Emergency help | Enyemaka mberede |  |
| `emergency.lead` | If you think someone's life is in danger, call 112 now. It is free from any phone in Nigeria. | Ọ bụrụ na i chere na ndụ mmadụ nọ n'ihe ize ndụ, kpọọ 112 ugbu a. Ọ bụ n'efu site na ekwentị ọ bụla na Naịjirịa. |  |
| `emergency.call` | Call 112 | Kpọọ 112 |  |
| `emergency.noDispatch` | CareFind does not send an ambulance or contact anyone for you. Calling 112 connects you to the emergency services directly. | CareFind anaghị ezipu ụgbọ ala ndị ọrịa (ambulance) ma ọ bụ kpọtụrụ onye ọ bụla n'aha gị. Ịkpọ 112 na-ejikọ gị ozugbo na ndị ọrụ mberede. |  |
| `emergency.findHeading` | Find emergency care | Chọta nlekọta mberede |  |
| `emergency.departments` | Emergency departments near you | Ngalaba mberede dị gị nso |  |
| `emergency.obstetric` | Emergency care in pregnancy and childbirth | Nlekọta mberede n'oge afọ ime na ịmụ nwa |  |
| `emergency.listingNote` | These lists show facilities that list the service, and whether the provider has confirmed it and when. A listing does not mean the facility can take a patient right now: call ahead if you can, and if you cannot, go to the nearest hospital. | Ndepụta ndị a na-egosi ụlọ ọgwụ ndị depụtara ọrụ a, na ma onye na-enye ọrụ ahụ akwadoola ya na mgbe o kwadoro ya. Ịnọ na ndepụta apụtaghị na ụlọ ọgwụ ahụ nwere ike ịnabata onye ọrịa ugbu a: kpọọ ha tupu ị gaa ma ọ bụrụ na ị nwere ike, ma ọ bụrụ na ị nweghị ike, gaa n'ụlọ ọgwụ kacha gị nso. |  |

## Nigerian Pidgin (`pcm`)

Reviewer: ______________________  Role: ______________________  Date: ____________

| Key | English | Draft | Approved / correction |
|---|---|---|---|
| `emergency.title` | Emergency help | Emergency help |  |
| `emergency.lead` | If you think someone's life is in danger, call 112 now. It is free from any phone in Nigeria. | If you think say person life dey for danger, call 112 now now. E free from any phone for Naija. |  |
| `emergency.call` | Call 112 | Call 112 |  |
| `emergency.noDispatch` | CareFind does not send an ambulance or contact anyone for you. Calling 112 connects you to the emergency services directly. | CareFind no dey send ambulance or contact anybody for you. When you call 112, e go connect you straight to emergency services. |  |
| `emergency.findHeading` | Find emergency care | Find emergency care |  |
| `emergency.departments` | Emergency departments near you | Emergency department wey dey near you |  |
| `emergency.obstetric` | Emergency care in pregnancy and childbirth | Emergency care for belle and when woman dey born pikin |  |
| `emergency.listingNote` | These lists show facilities that list the service, and whether the provider has confirmed it and when. A listing does not mean the facility can take a patient right now: call ahead if you can, and if you cannot, go to the nearest hospital. | These lists dey show hospital and clinic wey list this service, and whether the owner don confirm am and when. Say place dey for list no mean say dem fit collect patient now now: call dem before you go if you fit, and if you no fit, go the hospital wey near you pass. |  |
