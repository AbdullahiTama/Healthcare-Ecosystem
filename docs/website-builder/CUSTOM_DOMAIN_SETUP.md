# Custom domains and website addresses

Website builder, Phase 5 (domains) and Phase 6 (canonical URLs, sitemaps, robots). Status on 2026-12-21: implemented
and tested against fakes of the Vercel REST API and of the database. **Not connected to a live Vercel project, and no
real domain has been attached or verified.** Migration `carehub_20270416_website_domain_hosting.sql` was **applied to production on
2026-12-21** (version 20261221221835).

## 1. Addresses a website has

| Address | When | Canonical? |
|---|---|---|
| `<CareFind>/site/<slug>` | always, once published | yes, unless a custom domain is verified |
| `<slug>.<WEBSITE_BASE_DOMAIN>` | only if the wildcard domain is configured | never (an alias) |
| `https://<custom domain>` | only once the hosting provider verified it | yes, once verified |

- The default address is always shown in CareHub (Domain and publishing, then Default web address). It has **Copy URL**
  and **Open website** buttons. Open is offered only once the site is published.
- The canonical rule lives in one place, `apps/carefind/src/modules/business-website/siteCanonical.js`. Both the browser
  (`siteMeta.js`) and the crawler pages (`api/_handlers/website-seo.js`) use it.

## 2. How a custom domain is connected

```
CareHub (DomainPanel) ──POST /api/website-domain──▶ CareHub server (website-domain.js)
                                                     │ 1. as the USER: request_website_domain / website_can_manage
                                                     │ 2. Vercel REST (server-side token): add / get / verify / config / remove
                                                     │ 3. as service_role: website_domain_record(answer)
                                                     ▼
                                              business_websites.custom_domain_status
                                                     │ 'verified' only when Vercel says attached + verified + not misconfigured
                                                     ▼
CareFind (HostSiteApp / website_resolve_host) serves the site on that host
```

### Vercel endpoints used

The paths and response fields come from the generated models of the official `@vercel/sdk` 1.28.79. vercel.com could not
be reached from the build environment, so the SDK models were the official source. Every call carries `teamId` when
`VERCEL_TEAM_ID` is set.

| Action | Call |
|---|---|
| Attach | `POST /v10/projects/{VERCEL_PROJECT_ID}/domains` `{ name }`, which returns `verified` and `verification[]` (`type`, `domain`, `value`, `reason`) |
| Read | `GET /v9/projects/{id}/domains/{domain}` |
| Verify ownership | `POST /v9/projects/{id}/domains/{domain}/verify` |
| DNS configuration | `GET /v6/domains/{domain}/config?projectIdOrName={id}`, which returns `misconfigured`, `configuredBy`, `recommendedIPv4[]` and `recommendedCNAME[]` |
| Detach | `DELETE /v9/projects/{id}/domains/{domain}` |

### DNS records shown to the owner

Every record value comes from Vercel's answer; none is hard-coded.

- **Ownership**: the `verification[]` challenges (normally a TXT record at `_vercel.<apex>`). Vercel lists them when the
  domain is in use elsewhere and ownership must be proven.
- **Pointing**: for an apex domain (`kemi.ng`), one `A` record named `@` with the rank-1 value of `recommendedIPv4`. For a
  subdomain (`www.kemi.ng`), one `CNAME` named `www` with the rank-1 value of `recommendedCNAME`. If Vercel recommends
  nothing yet, no record is shown, and the owner is told to check again.
- Owners add records at their own DNS provider. They are **never** told to change nameservers or move the domain.

### States

The states come from `apps/carehub/src/modules/website/services/domainState.js`. The handler and the UI share that module.

| State | Meaning | Served? |
|---|---|---|
| Not configured | no domain saved | – |
| Pending verification | saved; not attached yet, or Vercel still needs the ownership record | no |
| DNS configuration required | ownership verified; DNS does not point at the project yet (`misconfigured`) | no |
| Verifying | a check is in progress (UI only) | – |
| Verified | Vercel verified and configured; the website is not published | no (nothing to serve) |
| Active | verified, configured, website published | **yes** |
| Misconfigured | was active; Vercel now reports a DNS problem. It keeps serving, and the owner is told to restore the records | yes |
| Could not be connected | a definite refusal (for example, the domain is already on another Vercel project or account) | no |
| Removed | just disconnected (UI message and history entry) | no |

"Active" means Vercel reported the domain verified and `misconfigured: false`. Vercel uses that to say the domain is
configured and a TLS certificate can be issued. CareHub does not claim the certificate exists. It says the hosting provider
issues it once the records are in place.

## 3. Safety rules (enforced in code)

1. **Tokens stay on the server.** `VERCEL_TOKEN` is read only in `apps/carehub/api/_lib/vercelDomains.js`. It is never logged,
   returned or stored, and a test asserts it is absent from responses and logs.
2. **Permissions are checked by the database, as the user.** The handler calls `request_website_domain` or
   `website_can_manage` with the user's own JWT on a publishable-key client. Only then does the service role record
   Vercel's answer through `website_domain_record`, which is `service_role` only. No client can set
   `custom_domain_status` (business_websites has no client write grants).
3. **Verification is never faked.** `custom_domain_status = 'verified'`, the only status `website_resolve_host` serves, is
   set only from Vercel's answer `attached && verified && !misconfigured`. Without credentials, a domain stays `pending`.
4. **No production domain is adopted or removed.**
   - A domain that Vercel reports as already on a project (409) is marked "Could not be connected". It is never adopted.
   - Only a domain this flow attached (`custom_domain_attached_at`) is ever sent to `DELETE`.
   - The platform's own domains are refused before anything is called: `WEBSITE_BASE_DOMAIN` and its subdomains,
     `SITE_URL`, `VITE_CAREFIND_URL`, `APP_URL`, `WEBSITE_RESERVED_DOMAINS`, and any carefind, carehub or vercel domain.
     The database refuses carefind, carehub and vercel again.
5. **Nothing is forgotten.**
   - The attachment is recorded as soon as Vercel accepts the domain, before anything else is read.
   - While a domain is attached, `request_website_domain` refuses to change or clear it. The server must detach it from
     Vercel first.
   - If the detach fails, the domain and its attachment stay recorded, so the owner can retry.
6. **Answers about an old domain are ignored.** If the domain changed while Vercel was being asked,
   `website_domain_record` ignores the answer (`stale`).
7. **Provider outages and limits are not failures.** 5xx responses, timeouts, 402/403/429 and "limit" codes are reported to
   the owner and not recorded. The domain stays as it was.
8. **Checks are throttled** to one every 15 seconds per website, to protect the Vercel API rate limits.
9. **No DNS is changed by CareHub.** It only reads Vercel's view and shows the records. It never edits a DNS zone, and it
   never transfers a domain.

## 4. Configuration

All of these variables are server-side and are set in the **CareHub** Vercel project. The values point at the **CareFind**
project, because CareFind serves the websites.

| Variable | Purpose |
|---|---|
| `VERCEL_TOKEN` | access token for the team that owns the CareFind project |
| `VERCEL_PROJECT_ID` | the CareFind project's ID |
| `VERCEL_TEAM_ID` | that team's ID (leave empty for a personal account) |
| `SUPABASE_ANON_KEY` | publishable key for the user-scoped permission check (falls back to `VITE_SUPABASE_ANON_KEY`) |
| `WEBSITE_BASE_DOMAIN` | refused as a custom domain, together with its subdomains |
| `WEBSITE_RESERVED_DOMAINS` | any other platform domains, comma separated |

On **CareFind**, set `VITE_WEBSITE_CUSTOM_DOMAINS=on` so the app and the crawler pages answer on verified custom hosts.
While it is off, every unknown host serves CareFind. That is the safe default before Vercel is configured.

Sign-in on a custom domain (guest checkout does not need it) also needs the domain in Supabase Auth's redirect URLs. That
is an operational step and is not automated.

### Plan limits

Do not assume the project is on Pro or Enterprise. The brief states that Vercel Hobby allows **50 domains per project**.
This could not be confirmed against vercel.com from the build environment; check the current limits on Vercel's pricing
and limits pages before onboarding businesses.

Each connected website uses one project domain. A `www` and apex pair would use two; today one domain is connected per
website. When the limit is reached, Vercel refuses the add. CareHub shows "The platform cannot add more custom domains
right now. Your domain is saved; please contact support". Nothing is marked failed, and nothing else changes.

## 5. Platform-admin fallback

`set_website_domain_status(website, status)`, from carehub_20270335, is unchanged and remains platform-admin only. It
exists for a domain verified by hand while the Vercel integration is not configured. Prefer the integration: a manual
"verified" status serves the site without Vercel's confirmation that the domain reaches the project.

## 6. Search engines (Phase 6)

- **Per page:**
  - title, description, canonical URL, Open Graph and Twitter tags;
  - on product pages, `product:price:*` and `product:availability`, plus schema.org `Product` and `Offer` data on the
    server;
  - on the home page, `Pharmacy`, `MedicalOrganization` or `LocalBusiness` data;
  - the logo as favicon and default image.
  - The browser sets these in `siteMeta.js`; crawlers get the same tags in server-rendered HTML from `website-seo.js`.
- **No duplicates across addresses:**
  - A crawler on a non-canonical address gets a **301** to the canonical one, with path and query kept. That covers the
    `/site/<slug>` path or the subdomain when a custom domain is verified, and the subdomain alias when there is none.
  - People are never redirected. Only crawlers are routed to the server, so carts and payments in progress are never
    interrupted. Their pages carry the canonical link instead.
- **Drafts and private pages:**
  - Draft pages never reach the public read.
  - Unknown pages, products and categories return **404 with noindex** and no canonical.
  - Cart, checkout and order pages are `noindex, nofollow`.
- **robots.txt:**
  - It is served by the router (`vercel.json` rewrites `/robots.txt`), so each host gets its own.
  - CareFind's hosts get exactly the former `public/robots.txt` (`src/lib/seo/robotsTxt.js`; a test checks it is unchanged).
  - A website host gets a robots.txt that closes `/cart`, `/checkout`, `/order-success/`, `/login` and `/api/`. It
    advertises its sitemap only on the canonical (verified custom) host.
- **Sitemaps:**
  - A verified custom domain serves `/sitemap.xml` with its published pages, shop, categories and products.
  - CareFind's sitemap index adds `/sitemaps/websites.xml`, listing only sites **without** a verified domain, at
    `/site/<slug>`.
  - The subdomain alias has no sitemap.

## 7. Tests

| File | What it covers |
|---|---|
| `apps/carefind/src/test/carehub-platform/websiteDomainHosting.db.test.js` (14) | the migration on PGlite: who may request; only the service role records; `verified` only from a verified and configured answer; misconfigured keeps serving; a lost verification stops serving; refusals become `failed`; sanitised storage; stale answers; detach before change or remove; public canonical domain; sitemap rows |
| `apps/carehub/api/__tests__/websiteDomain.test.js` (19) | the handler against Vercel faked at the fetch level: auth, exact paths, team id and token header, the token never echoed, TXT, CNAME and A records from the API, pending to DNS required to active, no adoption on 409, reserved domains, plan limits not recorded, throttling, not-configured mode, detach order, failure keeps state |
| `apps/carehub/src/modules/website/__tests__/domainPanel.test.jsx` (12) | states, records, Copy and Open, connect, refusing platform domains, not configured, remove confirmation, loading and error states, API client |
| `apps/carefind/api/__tests__/websiteSeo.test.js` (20) | host detection, canonical URLs, 301s, pages, products, 404s, noindex, robots and sitemaps per host, no duplicate listing, people never redirected |
| `apps/carefind/src/modules/business-website/businessWebsite.test.jsx` (+2) | canonical, Open Graph and product tags in the browser; no canonical on a 404 |

## 8. Needs live verification (not done)

- Attaching a real domain to the CareFind Vercel project with a real token, and seeing the real `verification[]` and
  config answers.
- DNS propagation, the move from pending to Active, and certificate issuance on a real domain.
- `VITE_WEBSITE_CUSTOM_DOMAINS=on` in production, together with Supabase Auth redirect URLs for sign-in on custom hosts.
- The exact Vercel error codes for the limit and "in use" cases. The handler classifies by HTTP status and treats any
  code containing "limit" as a limit.

## 9. Rollback

- Turn `VITE_WEBSITE_CUSTOM_DOMAINS` off. Custom hosts then serve CareFind and no business site.
- Unset `VERCEL_TOKEN`. CareHub stops attaching domains.
- The migration's rollback steps are in its header.
