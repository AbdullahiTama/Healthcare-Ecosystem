// Database errors the app handles on purpose, in one place.
//
// isMissingColumn: the query names a column a migration adds, and that migration is not applied yet. Postgres says
// 42703 ("column ... does not exist"); PostgREST passes the code on, and some paths only keep the message. Callers
// use it to read without the new column (or answer "none") so the app keeps working before the migration.
// PostgREST answers a write naming an unknown column with PGRST204 ("Could not find the '...' column").
// isMissingFunction: a function a migration adds is not there yet (PostgREST PGRST202, Postgres 42883).
export const isMissingFunction = (error) =>
  ['PGRST202', '42883'].includes(String(error?.code ?? ''))
  || /could not find the function|function .* does not exist/i.test(String(error?.message ?? ''))

export const isMissingColumn = (error) =>
  ['42703', 'PGRST204'].includes(String(error?.code ?? ''))
  || /column .* does not exist|could not find the '.*' column/i.test(String(error?.message ?? ''))
