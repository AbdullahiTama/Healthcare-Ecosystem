# Affiliate email verification

How an affiliate or referral agent proves their email address, why links appeared to "expire immediately", and what
changed on 2026-12-25. Code: `packages/shared-email/src/authEmail.js`, `apps/carehub/api/_handlers/affiliate-signup.js`,
`auth-link.js`, `apps/carehub/src/lib/emailedLink.js`, `pages/auth/ResetPassword.jsx`, `modules/affiliate/AffiliatePortal.jsx`.

## The flow

1. The person enters their email on `/affiliate`. `POST /api/affiliate-signup {email}` creates one Supabase Auth account
   (or finds the existing one; never a second) and emails a link. The answer is the same whether or not the address
   already has an account.
2. The link is `https://carefindhub.com/reset-password?welcome=1&portal=affiliate&token_hash=…&type=recovery`.
3. The page moves the token to the URL fragment, asks `POST /api/auth-link` what state it is in, and shows the password
   form. Opening the page does not use the link up, so a mail scanner cannot spend it.
4. Saving the password calls `verifyOtp`. **Supabase Auth alone accepts or refuses the token.** Success confirms the
   email (`auth.users.email_confirmed_at`, the single source of verification) and leads to `/affiliate?mode=signin&verified=1`.
5. Signed in, the person applies. **A verified email is not an approved affiliate**: application, admin review and the
   signed agreement are unchanged, and the database still refuses an application from an unconfirmed address.

## Root cause

Not a short timer, a time zone or a template fault. Production auth logs showed three refusals (403 `otp_expired`,
"One-time token not found") within minutes of issue, while a newer token for the same person sat unused.

| Cause | Fix |
|---|---|
| **Replaced links.** Supabase holds one recovery token per account. Each join, resend or password reset replaces it at once. Nothing slowed repeated requests, every email had the same subject, and the page called a replaced link "expired". One person received four links in 133 seconds. | 60-second cooldown shared by sign-up and reset; the subject carries the request time; the page says "A newer link was sent" and when |
| **Token dropped on load.** The page removed the token from the address, so any reload (a phone reclaiming the tab, the "CareHub has been updated" reload, "Open in Chrome") showed an expired link while the token was still valid. | The token stays in the URL fragment until it is spent. A fragment is not sent to servers or in `Referer` |
| **False "sent".** Limited, failed and delayed sends were all reported as sent. | The answer names what happened: `sent`, `queued`, `cooldown`, `limited`, `failed` |
| **Every failure said "expired"**, including a dropped connection. | Separate states; a network failure keeps the form and the typed password |
| **Success led to the Join tab**, inviting another link. | Success opens Sign in with a confirmation |

## Rules

| | |
|---|---|
| Lifetime | 60 minutes (`LINK_LIFETIME_MINUTES`). Enforced by Supabase: **Auth → Sign In / Providers → Email → Email OTP expiration must be 3600 seconds**. The code only states it |
| Latest link only | Supabase replaces the token on each issue. Undelivered older emails are cancelled so they cannot arrive afterwards |
| Single use | Supabase deletes the token when it is used |
| Resend | One per 60 seconds, five per hour per address, plus the endpoint's existing per-IP limit. During the cooldown nothing is issued, so the link already sent keeps working |
| Resend from a dead link | `POST /api/affiliate-signup {token_hash}` sends to the address the old link was for. The page never shows or asks for it |

## What the person sees

Verification required · sent · resend available · resend in N seconds · hourly limit reached · checking the link · verified ·
expired · replaced by a newer link · already used · link incomplete or not recognised · could not connect (form kept) ·
then in the portal: apply, awaiting review, agreement to sign, active.

## The link record (`carehub_20270428_auth_link_issuances`)

`auth_link_issuances` records that a link was issued, for whom, when and whether it was handed to the email provider. It
exists to explain a refusal and to apply the cooldown. It never decides whether a token is valid.

- It stores the SHA-256 of the token hash, never the token or the link. RLS is on and no API role has any grant; its
  functions are for the service role only.
- `/api/auth-link` answers only to someone holding a full link and returns a state and a time, never an email address.
- Applied to production 2026-12-25. Without the migration links still work and all other fixes apply. Missing: the 60-second cooldown, the specific
  "replaced / used / expired" wording (a general sentence is shown) and resend from a dead link.

## Security

- **Closed: account takeover through the reset email.** The public `/api/auth-email` accepted any `redirectTo`. CareHub
  links carry the token themselves and so bypass Supabase's redirect allow-list; a genuine CareHub email could have been
  made to deliver someone's token to another site. `trustedRedirect()` now accepts only the app's own origin (and local
  development). Whether it was ever used has not been established.
- Tokens are not logged. Error monitoring scrubs them from URLs (`lib/scrubSecrets.js`) and keeps no session replay of a
  page opened with a one-time link.
- Join, resend and reset give the same answer for known and unknown addresses.

## Configuration to confirm

These cannot be read from the code or the database:

1. Email OTP expiration = 3600 seconds.
2. `CAREHUB_APP_URL` = `https://carefindhub.com` in Vercel (generated links in the logs already use it).
3. `https://carefindhub.com/**` on the Supabase redirect allow-list. Affiliate links do not need it; staff links opened
   through Supabase's own page do.

## Tests

`packages/shared-email/src/__tests__/authLinkLifecycle.test.js` (controlled clock), `apps/carehub/api/__tests__/authLink.test.js`,
`affiliateReferrals.test.js`, `pages/auth/__tests__/ResetPassword.tokenHash.test.jsx`,
`modules/affiliate/__tests__/signupVerification.test.jsx`, `scripts/db-tests/authLinkIssuances.pglite.mjs`.

**Still to do by hand after deployment**, with a real mailbox: sign up; open the link; reload the page; set a password; sign
in. Then ask twice, 60 seconds apart, and check that the first link says it was replaced and the second works.
