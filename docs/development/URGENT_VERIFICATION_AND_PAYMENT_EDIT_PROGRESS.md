# Affiliate verification and payment-method editing: progress

Owner brief, 2026-12-25. Details: [AFFILIATE_VERIFICATION_FLOW.md](AFFILIATE_VERIFICATION_FLOW.md),
[FINANCIAL_PAYMENT_CORRECTIONS.md](FINANCIAL_PAYMENT_CORRECTIONS.md). Audit: A168–A172 in `planning/CODE_AUDIT.md`.

| Work | State |
|---|---|
| Why links "expired immediately" | Found, from production auth logs and the code |
| Links, resend, page states, honest "sent" | Done in code, tested |
| Reset-email redirect hole (A168) | Closed in code, tested |
| `carehub_20270428_auth_link_issuances` | **Applied 2026-12-25** (version 20261225093250) |
| Real email, inbox to sign-in, in production | **Not done**: needs the deployed app and a mailbox |
| Edit Payment Method: database, form, audit, credit | Done in code, tested |
| `carehub_20270411`, then `carehub_20270429` | **Applied 2026-12-25** (versions 20261225093556, 20261225093820) |
| Financial Reports by real tender | Done in code, tested; works before the migrations |

## To finish, in order

1. Confirm in Supabase that Email OTP expiration is 3600 seconds.
2. Done 2026-12-25 with the owner's approval: `20270428`, `20270411`, `20270429`. Stored text equals the files as committed;
   the live functions they replaced differed from the repository in comments only; all 9,614 payments read the same through
   the new view; `anon` can execute none of the functions. No correction was made on real data.
3. Live email test (steps at the end of AFFILIATE_VERIFICATION_FLOW.md).
4. Correct one real sale from Financial Reports and compare the report, the customer's debt and the change history.

## Checks on 2026-12-25

- Database tests (PGlite, the real migration files): `correctSalePayment` 92, `salePaymentCorrections` 136,
  `authLinkIssuances` 33, plus `salesPermissions`, `refundConditions`, `salesCorrections`, `refundReturns`,
  `posAccounting`, `salesLedger`: all pass.
- CareHub: 6,101 passed; the two hospital result files that need CareFind's packages failed to start in that run and passed
  (20) once those were installed. Tests added afterwards (monitoring) pass. Undefined-name lint and production build pass.
- CareFind: 6,589 passed, 76 skipped by their own conditions. shared-email: 533 passed.
- Browser run (Chromium, the Financial Reports page, its calls answered by the real SQL in PGlite): 10 of 10. Cash to a
  part-paid split, the ₦5,000 debt, report totals, a stale screen refused, settling, a viewer without permission, phone width.
