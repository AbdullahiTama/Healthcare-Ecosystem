import { chromium } from 'playwright'
import { createAlerts } from './alerts.js'
import { readConfig } from './config.js'
import { createDatabase } from './database.js'
import { NAFDAC_FORM } from './formDefinition.js'
import { startHealthServer } from './health.js'
import { createLog } from './log.js'
import { createWorker } from './worker.js'

let config
try { config = readConfig() } catch (e) { console.error(e.message); process.exit(1) }
const log = createLog({ level: config.logLevel, name: config.workerName })
const alerts = createAlerts({ url: config.alertUrl, log })
const worker = createWorker({ config, database: createDatabase(config), form: NAFDAC_FORM, launch: () => chromium.launch({ headless: config.headless }), log, alerts })
const server = await startHealthServer({ port: config.healthPort, worker, log })

for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { log.info({ signal }, 'stopping after the report in hand'); worker.stop() })
// A state nobody planned for: leave, and let the host start again. The database settles a report that was in hand.
for (const event of ['uncaughtException', 'unhandledRejection']) process.once(event, (e) => { log.fatal({ err: e }, event); process.exitCode = 1; setTimeout(() => process.exit(1), 200) })

log.info({ mode: config.mode, form: NAFDAC_FORM.version }, 'started')
await worker.start()
server.close()
log.info('stopped')
