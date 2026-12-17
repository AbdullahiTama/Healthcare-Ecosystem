# Dependency upgrades (October 2026)

Status: implemented. Both apps' `npm audit` report **0 vulnerabilities**; the shared packages too.

CI's "Security audit" step (`npm audit --audit-level=high`) had been failing in both apps, which stopped CI before the tests and the build. This page records what was upgraded, why, and what to watch for.

## What was found

| Package | Severity | Where it runs | Issue |
|---|---|---|---|
| vitest ≤4.1.10, tinypool, @vitest/mocker, vite-node | critical | developer machines and CI | file read / code execution through the test runner and its UI server |
| vite ≤6.4.3, esbuild ≤0.24.2 | high / moderate | developer machines and CI | dev-server path traversal; any website can query the dev server |
| xlsx 0.18.5 (CareFind) | high, **no fix on npm** | CareFind API server | prototype pollution and ReDoS while parsing uploaded spreadsheets |
| react-router 6.0–7.17 | moderate | users' browsers | open redirect through backslashes in links |
| uuid <11.1.1 (via exceljs, CareHub) | moderate | users' browsers (Excel export) | missing bounds check |

## What changed

| | Before | After |
|---|---|---|
| vite (both apps) | 5.4 | 7.3.7 |
| vitest, @vitest/coverage-v8 (apps and shared packages) | 2.1 | 4.1.12 |
| react-router-dom (both apps) | 6.30 | 7.18.4 |
| uuid (through exceljs) | 8.3 | ^11.1.1, forced with `overrides` in each app's `package.json` |
| xlsx (CareFind API) | 0.18.5 | removed; replaced by exceljs (`apps/carefind/api/_lib/spreadsheet.js`) |
| Node in CI | 20 (end of life since April 2026) | 22 |

Not changed: `@vitejs/plugin-react` 4.7 already supports Vite 7. Vite 8 and Vitest 5 need Node 22.12+ everywhere (including Vercel), so they are a later step.

### Behaviour that changed

* **CareFind directory import accepts `.xlsx` and `.csv` only.** Old binary `.xls` (Excel 97–2003) is refused with: "Old .xls files are not supported. In Excel, use File > Save As > Excel Workbook (.xlsx)". The file picker limit is now 5 MB, matching the server (it said 10 MB, so 5–10 MB files used to fail after upload).
* **Zip-bomb guard.** An `.xlsx` is a zip. Before decompressing, the parser reads the zip's directory and refuses more than 50 MB uncompressed, more than 2,000 entries, ZIP64 or a forged size (HTTP 413). The 5 MB upload cap alone did not bound what a file expands to.
* **Export file names** are restricted to letters, digits, space, `.`, `-` and `_` (they were written into the `Content-Disposition` header unescaped).

Nothing changes for users of CareHub, or for old browsers: both apps set `build.target: 'es2015'`, so Vite 7's newer default target does not apply.

### Test-runner notes (Vitest 2 → 4)

* All existing tests passed unchanged except one: since Vitest 3, `vi.restoreAllMocks()` no longer resets plain `vi.fn()` mocks, so `packages/shared-email/src/__tests__/authEmail.test.js` now calls `mockReset()` on its mock in `beforeEach`. Use `mockReset()` / `vi.resetAllMocks()` where a test relies on call counts starting at zero.

## How to install dependencies

npm 10 crashes when resolving these apps (`Cannot read properties of null (reading 'edgesOut')`, an arborist bug triggered by the `file:` links to `packages/*`). Use npm 11 to add or change dependencies:

```
npx -y npm@11 install <package>
```

The lockfile format (v3) is unchanged, so `npm ci` in CI (npm 10) reads it as before.

The app lockfiles also record the linked packages' own `node_modules`. When a shared package changes its dependencies, those entries can go stale (this is how Vitest 2 stayed in CareHub's audit after the upgrade): re-run `npm install` in the app, or remove the `../../packages/*/node_modules/*` entries from `package-lock.json` and install again.

## Verification

* CareHub: 2,545 tests, coverage run, build; `npm audit`: 0.
* CareFind: 2,901 tests (72 real-Postgres tests skip locally; CI runs them), lint, `lint:undef`, build; `npm audit`: 0. New `api/_lib/__tests__/spreadsheet.test.js` covers the parser, the zip guard and the export round trip.
* Both apps and every shared package install with CI's npm 10 (`npm ci`) from the new lockfiles.

### Tests that had been hidden behind the audit

CI stopped at the audit step before the tests ran, so some CareFind tests had gone stale unnoticed. They were fixed with the upgrade (no app code changed):

* `SafetyReport.test.jsx`: the `useAuth` mock returned a new `user` object on every call, so the page's `[user]` effect re-ran forever; three tests hung and crashed their worker. The real `AuthContext` keeps `user` in state, so the app was never affected. Four more assertions were updated to the current page (text split by `<strong>`, a duplicated Edit button, the controlled company picker, a prefilled name).
* `Login.test.jsx`, `PublicProfile.subscribe.test.jsx`: wording follows the current copy.
* `moneyNotifications.test.js`: spies restored after each test (Vitest 3+ reuses an existing spy).
* Shared packages: 1,170 tests; `npm audit`: 0.

Manual checks before release: sign in, make a POS sale, export Inventory to Excel (CareHub), import a directory `.xlsx` and try an `.xls` (CareFind), open a deep link, reload while offline.

## Security audit gate (2026-11-18)

GHSA-fc5q-39xc-vjpf (picomatch ReDoS, high) made `npm audit --audit-level=high` fail in both apps with no way out: picomatch 4.0.7 is the latest release and is affected, and npm's only suggested fix downgrades vite or vitest, which would bring back older advisories. picomatch is reached only through vite, vitest, `@vitest/coverage-v8`, tinyglobby and fdir (build and test tools); `npm audit --omit=dev` is clean in both apps.

Both app workflows now run `scripts/audit-gate.mjs` instead (tests: `node --test scripts/audit-gate.test.mjs`, run in CareHub CI):

* A high or critical advisory in a **production** dependency always fails. There are no exceptions for these.
* A high or critical advisory in a **development** dependency fails unless `.github/audit-exceptions.json` lists it with a reason and an expiry date. An expired entry fails, so it is looked at again.
* Moderate advisories do not fail, as before.

Current exception: GHSA-fc5q-39xc-vjpf, until **2026-12-18**. When picomatch ships a fix, update the lockfiles and delete the entry. If it has not shipped by then, check again and renew the date on purpose.

Security implications: the bar for production code is unchanged and now explicit. For build and test tools, one named advisory is waived for a limited time instead of the whole gate being red, which had hidden the tests and the build behind it. Shared packages keep `npm audit --omit=dev --audit-level=high`.

## December 2026: new advisories (CI's security audit failing since 2026-12-01)

New advisories made the security audit fail in CareHub, CareFind and `shared-email` CI on every commit (not caused by
any change in the repository).

| Package | Severity | Where | Fix |
|---|---|---|---|
| react-router 7.0–7.18.4 (GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj) | high | both apps, production | `react-router-dom` **7.18.6** (fixed in 7.18.5; 7.18.6 chosen as released two weeks before, not the newest) |
| cross-spawn ≤7.0.6 (GHSA-ghv9-86vm-4v8m) | critical, Windows only | `shared-email` **production**, through the `resend` SDK → @react-email/render → pretty → js-beautify → glob → foreground-child | **`resend` removed** from `shared-email`, CareHub and CareFind: the SDK was never imported (the provider and CareFind's API call `https://api.resend.com/emails` with `fetch`). The moderate glob / minimatch / editorconfig findings on that chain go with it |
| cross-spawn (same advisory) | critical, Windows only | both apps, **development only** (eslint, cross-env) | **dated exception, approved by the owner 2026-12-02, expires 2027-01-02** (`.github/audit-exceptions.json`): no 7.x fix exists (the advisory's 7.1.0 was never published); 8.0.0 (2026-11-29) is ESM-only, needs Node ≥ 22.13 and every dependent requires ^7, so forcing it would likely break eslint. Recheck when eslint / cross-env accept cross-spawn 8. **Superseded 2026-12-07:** fixed by cross-spawn 7.1.2 and the exception removed (below) |
| ws 8.0–8.22 (GHSA-37g9-w4hg-h9qr) | high | CareFind, development (jsdom, the test environment) | lockfile-only update to ws 8.23.1 (within jsdom's range) |

Still reported, not blocking (moderate, production): glob and minimatch through `@sentry/vite-plugin` (build time) and
exceljs's archiver (directory globbing exceljs does not use for workbooks).

## 2026-12-07: DOMPurify and cross-spawn (CI's security audit failing since 2026-12-06)

Three new high advisories stopped both apps' CI at the security audit, before the tests and the build (not caused by
any change in the repository; Vercel deploys without waiting for CI, so production deploys continued).

| Package | Severity | Where | Fix |
|---|---|---|---|
| dompurify <3.5.0 (GHSA-hrxw-jjj6-2g2j; also moderate GHSA-qm7q-q8h9-jg8q) | high | CareFind, **production**: an optional dependency of jspdf 4.2.1 (`^3.3.1`) | lockfile-only update to **3.5.1** (same publisher, cure53). Exposure was negligible: CareFind uses jsPDF only for table exports (`exportService.js`), never `html()`, the only path that runs DOMPurify; production advisories are not excused, so it is updated anyway |
| cross-spawn <7.1.0 / <7.1.1 (GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f; and GHSA-ghv9-86vm-4v8m, the excused one) | high (critical), Windows only | both apps, development (eslint, cross-env) | lockfile-only update to **7.1.2** (within `^7`; 7.1.0–7.1.2 were published 2026-11-28/29 after all). The published code was compared with 7.0.6 before adopting it: same sole maintainer, same three dependencies and Node ≥ 8 engine, unchanged `index.js` and `lib/enoent.js`; the changes are the Windows quoting and batch-file hardening the advisories describe, with no network, `eval` or install script. The cross-spawn exception is **removed** from `.github/audit-exceptions.json`; only the picomatch one remains |

The lockfile update also marked Rollup's platform binaries and fsevents as `"dev": true` (npm's own correction: they
are reached only through Vite, a development dependency). Vercel's `npm install` still installs development
dependencies, so the build is unaffected. Shared packages: `npm audit --omit=dev --audit-level=high` passes, and none
of them uses either package.

## 2026-12-17: Vite dev-server advisory (CI's security audit failing since 2026-12-16)

A new critical advisory stopped CareHub CI and CareFind CI at the security audit on every commit to `main` from
822da33 (2026-12-16 21:29 UTC), before the tests and the build (CODE_AUDIT A131). It was not caused by any change in the
repository. Vercel deploys without waiting for CI, so CareHub production kept deploying untested commits.

| Package | Severity | Where | Fix |
|---|---|---|---|
| vite 7.0.0–7.3.7 (GHSA-p4f5-76q4-ffq7) | critical | both apps, development (the dev server; `npm run dev`) | **7.3.8**: `vite` raised to `^7.3.8` in both apps' `package.json` (as `react-router-dom` was), so a fresh install cannot resolve an affected version |

**Exposure.** The advisory is remote code execution through the development server when it is reachable over the
network. Production serves the output of `vite build`, which does not contain that server, so users were not exposed.

**Code comparison, 7.3.7 → 7.3.8.** Compared before adopting it:
- Both versions have the same two maintainers, the same six dependencies and the same Node engine.
- 7.3.8 has no install script. It was published 2026-11-09, five weeks before the advisory reached CI, and it is the
  last 7.x release.
- The published code differs in one file, `dist/node/chunks/config.js` (12 lines replaced by 11), and in the version
  number.
- In four places, module paths and package names were written raw into generated JavaScript; they are now written
  through `JSON.stringify`. That is the code-injection fix the advisory describes.
- No network call, `eval` or new behaviour was added.

**Lockfiles.** Apart from `vite`, npm 11 removed `"dev": true` from Rollup's platform binaries and fsevents (26
entries in each app).
- This is correct. Rollup is a production dependency here: `@sentry/vite-plugin` is in `dependencies` in both apps
  and pulls it in. `rollup` itself was already unflagged, so its optional binaries now match it.
- The note in the 2026-12-07 section ("reached only through Vite") was wrong on that point.
- Nothing changes for Vercel, which installs everything; or for CI, which uses `npm ci`.

**Not changed.**
- **Shared packages.** Their lockfiles resolve `vite` 8.3.5 through Vitest, which is also affected (fixed in 8.3.7).
  Their CI audits production dependencies only (`--omit=dev`), so it passes. Their lockfiles still need the same update.
- **picomatch exception.** The dated exception for GHSA-fc5q-39xc-vjpf expires on **2026-12-18**: the gate fails it from
  2026-12-19 UTC. No fix has shipped (4.0.7, of 2026-08-24, is still the latest release). Renewing it is an owner
  decision, made on purpose (section above).

**Verification (2026-12-17, local, Node 22 and CI's npm 10).** Each app was installed fresh with `npm ci` from the new
lockfile (`vite` resolves to 7.3.8). Then CI's steps:

| Step | CareHub | CareFind |
|---|---|---|
| Lint, `lint:undef` | pass | pass |
| Security audit gate (`scripts/audit-gate.mjs`) | pass | pass |
| Tests | 511 files, 5,358 tests pass | 401 files, 5,734 tests pass (10 files, 72 real-Postgres tests skip locally; CI runs them) |
| Build | pass | pass |

The audit gate's own tests pass too. The coverage run was not repeated, because it runs the same tests.
