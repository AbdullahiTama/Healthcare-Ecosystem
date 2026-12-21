// English: the source text. Keys are grouped by screen. Emergency and safety text: change it only with care, and
// every translation of it needs a named reviewer. `ui.*` keys are interface text (see ../index.js).
//
// The home page's text is written once, in landingContent.js, and read from there.
import { HOME, HOME_TASKS } from '../../modules/marketing/landing/data/landingContent.js'

const SAFETY_TASKS = new Set(['emergency']) // a task tile whose description is safety text

const home = {
  'ui.home.title': HOME.title,
  'ui.home.body': HOME.body,
  'ui.home.searchLabel': HOME.searchLabel,
  'ui.home.searchPlaceholder': HOME.searchPlaceholder,
  'ui.home.placeLabel': HOME.placeLabel,
  'ui.home.placePlaceholder': HOME.placePlaceholder,
  'ui.home.submit': HOME.submit,
  'ui.home.tasksTitle': HOME.tasksTitle,
  'safety.home.emergencyNote': HOME.emergency,
  ...Object.fromEntries(HOME_TASKS.flatMap((task) => [
    [`ui.task.${task.id}.title`, task.title],
    [SAFETY_TASKS.has(task.id) ? `safety.task.${task.id}.body` : `ui.task.${task.id}.body`, task.body],
  ])),
}

export default {
  ...home,

  // Navigation (bottom bar, desktop sidebar, Account).
  'ui.nav.home': 'Home',
  'ui.nav.discover': 'Discover',
  'ui.nav.appointments': 'Appointments',
  'ui.nav.community': 'Community',
  'ui.nav.account': 'Account',
  'ui.nav.navigate': 'Navigate',
  'ui.nav.care': 'Care',
  'ui.nav.personal': 'Personal',
  'ui.nav.healthNews': 'Health news',
  'ui.nav.wallet': 'Wallet',
  'ui.nav.saved': 'Saved',
  'ui.nav.notifications': 'Notifications',
  'ui.nav.findService': 'Find a health service',
  'ui.nav.findServiceShort': 'Find a service',
  'ui.nav.savedPlaces': 'Saved places',
  'ui.nav.referrals': 'Referrals',
  'ui.nav.yourCare': 'Your care',
  'ui.nav.create': 'Create',
  'ui.nav.createPost': 'Create post',
  'ui.nav.logIn': 'Log in',
  'ui.nav.myProfile': 'My profile',

  // The language picker. {name} is the chosen language's name.
  'ui.language.label': 'Language',
  'ui.language.notTranslated': 'not translated yet',
  'ui.language.partly': 'partly translated',
  'ui.language.noneShort': '{name} is not translated yet, so CareFind is in English.',
  'ui.language.partShort': 'CareFind is only partly in {name} so far. Health and emergency text stays in English until a named reviewer checks it.',
  'ui.language.noneLong': '{name} translations are not ready yet, so this page is in English. Health and emergency text is translated only by people and checked by a named reviewer before it appears.',
  'ui.language.partLong': 'Only part of CareFind is in {name} so far. Health and emergency text stays in English until a named reviewer checks it.',

  // Emergency help (safety text: reviewed translations only).
  'emergency.title': 'Emergency help',
  'emergency.lead': "If you think someone's life is in danger, call 112 now. It is free from any phone in Nigeria.",
  'emergency.call': 'Call 112',
  'emergency.noDispatch': 'CareFind does not send an ambulance or contact anyone for you. Calling 112 connects you to the emergency services directly.',
  'emergency.findHeading': 'Find emergency care',
  'emergency.departments': 'Emergency departments near you',
  'emergency.obstetric': 'Emergency care in pregnancy and childbirth',
  'emergency.listingNote': 'These lists show facilities that list the service, and whether the provider has confirmed it and when. A listing does not mean the facility can take a patient right now: call ahead if you can, and if you cannot, go to the nearest hospital.',
}
