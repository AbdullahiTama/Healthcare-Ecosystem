# Financial Reports: day, month, year and custom range

Business feedback 2026-12 (Al-Jazeera Pharmacy and Cosmetics), item 6.

App only, no migration: `modules/reports/Reports.jsx`,
`modules/reports/periodFilter.js`, `lib/businessDay.js`,
`modules/expenses/repositories/index.js` (`getInPeriod`).

## Choices

*Today*, *This week*, **Day** (a date), **Month** (a month), **Year** (a
four-digit year), **Custom range** (from / to, inclusive dates), *All time*.

Every choice becomes half-open bounds `[start, end)` in the business timezone
(Africa/Lagos) through `businessPeriod` — a day is
`[00:00 that day, 00:00 next day)` Lagos time; a custom range ends at 00:00
after the *to* date. `sales.created_at` is UTC, so the bounds are converted, not
compared as local text.

## Validation (`validatePeriod`)

Nothing is fetched while the selection is invalid; the reason is shown with
`role="alert"` and the cards read *"Choose a valid period to see the report."*

* Day: required, a real date, not in the future.
* Month: required, valid.
* Year: four digits, from 2000 (`EARLIEST_REPORT_YEAR`), not in the future.
* Custom: both dates, start ≤ end, start not in the future.

## Applied to every dataset, on the server

The query key includes the selection, so each period is its own cache entry.

| Dataset | Filter |
|---|---|
| Sales, transactions, profit (and its return lines) | `created_at` within `[start, end)` in the query |
| Expenses | `expenseRepository.getInPeriod` — `date` in `[from, to)` or, for expenses without a date, `created_at` with a one-day margin, paged by 1000; the exact business-day test then runs in `inPeriod` |
| Unpaid expenses | `getUnpaid` (balance, not a period figure) |
| ADR / other report reads | `from` / `to` passed to the repository |

The period shown above the report reads *"Showing 1 October 2026"*, *"Showing
October 2026"*, *"Showing 2025"*, *"Showing 1 October 2026 to 3 October 2026"*.
CSV exports carry the same label, and the file name the period slug.

Refunds stay in the original sale's period (see
[CAREHUB_REFUND_ACCOUNTING.md](CAREHUB_REFUND_ACCOUNTING.md)).

## Accessibility

The period choices form a group labelled *Report period*; each date / month /
year input has a visible label; the error is announced.

## Tests

`periodFilter.test.js` (bounds across midnight Lagos time, year and month
edges, validation messages, labels, slugs), `lib/businessDay.test.js`,
`Reports.period.test.jsx` (each choice sends the right bounds, invalid input
fetches nothing), `expenses/repositories/index.test.js` (`getInPeriod` query
and paging), and the existing Reports suites updated for the expense reads.

## Limits

* *All time* reads everything, as before.
* Expenses with neither `date` nor `created_at` in range are not shown in a
  period (they never were).
