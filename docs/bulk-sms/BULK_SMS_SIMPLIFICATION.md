# Bulk SMS: simpler workflow and automatic access (2027-01-01)

Migration: `supabase/migrations/carehub_20270463_sms_automatic_access.sql`. **Not applied to production.** The app works before it is
applied, as it did before. Read "Before applying it" first: applying it opens Bulk SMS to every approved business.

## Audit: what was found

| Question | Finding |
|---|---|
| The journey before | Be added to a pilot list by an administrator; then, across eight tabs: type of message, campaign name, recipients, sender ID, a name for people without one, message, review, when to send |
| Approval stages that were not needed | One: the pilot list (`pilot_only`), checked before sending, buying credit and paying from the wallet. Campaigns themselves never needed an administrator |
| Technical detail shown | Routes, message types, sender ID choice, "accepted by provider" |
| Kept as it was | Provider adapter and worker, queue, wallet and ledger, server pricing, consent and opt-outs, sender approval, delivery reports, alerts, role switches |
| Changed in the database | The one access rule, buying credit, holding unusual campaigns; new saved messages, permission for an audience, usage for administrators |
| Changed in the API | Only the words of refusals |
| Changed on screen | Six tabs, one-page composer, cost while writing, honest statuses, admin overview |

## Who has Bulk SMS

`_sms_access(business)` reads the business each time. Nothing is copied, so nothing can be out of date and nobody switches it on.

| Business | Bulk SMS |
|---|---|
| Approved (`active`) | On, including businesses approved earlier |
| Waiting (`pending`) or not approved (`revoked`) | Not available |
| Suspended | Stopped. A campaign on its way stops before its next batch and its money stays held. History stays open |
| Plan ended | Stopped until renewed |
| SMS stopped by CareHub (Admin, Bulk SMS, Businesses) | Sending and buying stop; the rest of the account is untouched |

While the provider is in test mode only the named *test businesses* can send or buy, because a test message costs credit and reaches nobody.

Sender names are a one-time registration with the networks, not an approval of a campaign. The business's own approved name is chosen
automatically, then the one CareHub shares.

## When a campaign waits for a person

Nobody approves routine campaigns. One is held, with its money, only if:
1. it seems to ask people for a PIN, OTP, BVN, CVV, password or card detail;
2. at least 60% of 200 or more of the business's finished messages in 7 days failed for a reason about the numbers or the wording;
3. it takes the business over the daily limit (10,000 messages in 24 hours; Admin, Switches and health).

It raises a warning alert and appears in Admin, Overview, with its text. Releasing and refusing need a reason and are audited. Refusing
returns the money. The business can cancel or change it, but cannot resume it. These rules catch simple abuse, not all abuse.

## Sending, step by step

Who (all, chosen, a group, an uploaded list, or a reminder), the message, the cost. *Send Now* or *Schedule Message* shows the exact cost
once, then it is queued. The kind of message follows from the audience. The name is optional and is never made from the message, because
people who may not read messages can see names.

An uploaded list selects everyone in the file, including people who were already customers.

## Permission (consent)

Still required. Most customers have none on record, so most businesses will first see few or no valid recipients.
*Record permission* now works for a whole audience, for a business that holds the proof. It asks how and where the record is kept, needs a
declaration, keeps the person's name and is audited. It never includes anyone who withdrew or opted out. **It relies on the business telling
the truth**, as the one-by-one version did.

## Statuses

*Sent* means the provider took it. *Delivered* means the networks confirmed every recipient. *Partially delivered* means at least one is
confirmed. Also: Scheduled, Queued, Sending, Failed, Cancelled, Paused, On hold (held for review), Being checked (no answer from the provider).

## Staff

The existing switches cover the list: *View Bulk SMS* (history and balance together), *Send SMS campaigns*, *Manage SMS contacts*,
*Buy SMS credit*, *Export*, *Send refill reminders*. The owner has all; every other role has none until given.

## Before applying it

Production, read on 2027-01-01: provider **live**, sending and buying on, limited to one pilot business, 41 approved businesses.
Applying the migration opens sending and buying to all 41 at once, so first:
- [ ] Set real prices. Both are ₦10 a part with the note "Test only. Not an approved selling price."
- [ ] Renew the shared sender "CareHub" for both routes. It expires 2027-01-01 23:00 UTC; after that nobody without their own name can send.
- [ ] Legal review ([compliance](BULK_SMS_COMPLIANCE.md)).
- [ ] Confirm `SMS_LIVE_SENDING` on the server, and that the provider account holds enough credit.

To open it more slowly: turn *Sending* off in Admin first, apply, check, then turn it on. To stop everything: turn *Sending* off.

## Tests

`smsAccess.db.test.js` (access, no approval, holds, one-business stop, saved messages, permission, uploaded lists, usage, isolation), the earlier
SMS database suites, and `bulkSms.test.jsx`, `smsServices.test.js`. By hand after applying: send one message from a business that was never
on the pilot list, and read it on a phone. Not tested: real delivery through the provider.
