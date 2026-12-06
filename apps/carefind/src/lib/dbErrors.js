// Database errors the app handles on purpose, in one place.
//
// isMissingColumn: the query names a column a migration adds, and that migration is not applied yet. Postgres says
// 42703 ("column ... does not exist"); PostgREST passes the code on, and some paths only keep the message. Callers
// use it to read without the new column (or answer "none") so the app keeps working before the migration.
export const isMissingColumn = (error) =>
  String(error?.code ?? '') === '42703' || /column .* does not exist/i.test(String(error?.message ?? ''))
