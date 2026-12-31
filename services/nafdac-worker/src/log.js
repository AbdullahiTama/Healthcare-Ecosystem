// Structured logs. What a report says never belongs in one: Playwright's messages quote what was typed and the database's can
// quote a row, so an error is logged by its kind only (see errorKind), and the serializer below drops the rest if one slips in.
import pino from 'pino'

export const errorKind = (e) => ({ kind: e?.name || 'Error', category: e?.category, code: e?.code })
export const createLog = ({ level = 'info', name } = {}, destination) => pino({
  level, base: { worker: name }, timestamp: pino.stdTimeFunctions.isoTime,
  serializers: { err: errorKind, error: errorKind },
  redact: { paths: ['serviceKey', 'payload', 'report', 'mapping', '*.serviceKey', '*.payload', '*.report', '*.mapping'], remove: true },
}, destination)
