// npm run check: the settings, the database and the locks, without claiming or submitting anything.
import { readConfig } from '../src/config.js'
import { createDatabase } from '../src/database.js'
import { NAFDAC_FORM } from '../src/formDefinition.js'
import { whyNotReady } from '../src/readiness.js'

try {
  const config = readConfig()
  console.log('Settings: complete')
  console.log('Queue:', JSON.stringify(await createDatabase(config).health()))
  const reasons = whyNotReady({ config, form: NAFDAC_FORM })
  console.log(reasons.length ? `Nothing will be submitted: ${reasons.join('; ')}` : 'Ready to submit')
} catch (e) { console.error(e.message); process.exitCode = 1 }
