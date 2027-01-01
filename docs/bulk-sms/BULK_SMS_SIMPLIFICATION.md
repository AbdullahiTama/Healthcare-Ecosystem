# Bulk SMS: simpler workflow and automatic access (2027-01-01)

Migration: `supabase/migrations/carehub_20270463_sms_automatic_access.sql`. **Applied to production 2027-01-01,
with *Sending* switched off first. *Sending* was switched on later that day at the owner's request** (audit entry 18), for every approved
business with a current plan. The open items under "Before turning sending on" were not confirmed as done.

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

When nobody in a message's audience can receive it, *Send Now* says why (permission, number, opted out) and opens *Record permission*.

## Statuses

*Sent* means the provider took it. *Delivered* means the networks confirmed every recipient. *Partially delivered* means at least one is
confirmed. Also: Scheduled, Queued, Sending, Failed, Cancelled, Paused, On hold (held for review), Being checked (no answer from the provider).

## Staff

The existing switches cover the list: *View Bulk SMS* (history and balance together), *Send SMS campaigns*, *Manage SMS contacts*,
*Buy SMS credit*, *Export*, *Send refill reminders*. The owner has all; every other role has none until given.

## Before turning sending on

Production, read on 2027-01-01: provider **live**, sending and buying on, limited to one pilot business, 41 approved businesses.
Of those, 17 have a current plan and 24 have a plan that ended, so 17 have Bulk SMS. Buying with Paystack was paused later on 2027-01-01; buying from the business wallet is open to those 17;
it has its own switches (*Recharges*, *Payments from the business wallet*). Turning *Sending* on opens sending to them, so first:
- [x] Real prices: ₦12 a part, VAT included, for both routes, approved by the owner 2027-01-01.
- [ ] Check the recorded provider cost (₦7 plus 7.5% VAT, Sendozi's published price) against the account, and the VAT treatment with an accountant.
- [x] Shared sender "CareHub": was a test entry. Approved for both routes on 2027-01-01 on the owner's word that Sendozi confirmed it, with no expiry date.
- [ ] Record what Sendozi confirmed for it: message types, networks, expiry date and reference.
- [ ] Legal review ([compliance](BULK_SMS_COMPLIANCE.md)).
- [ ] Confirm `SMS_LIVE_SENDING` on the server, and that the provider account holds enough credit.

To stop all sending again: turn *Sending* off.

Checked after applying: the functions match this file, strangers cannot call them, an owner who was never on the pilot list has access and
can buy, is refused another business and the administrator's figures, and the SMS wallets agree with their ledger (rolled-back trial).

## Tests

`smsAccess.db.test.js` (access, no approval, holds, one-business stop, saved messages, permission, uploaded lists, usage, isolation), the earlier
SMS database suites, and `bulkSms.test.jsx`, `smsServices.test.js`. By hand once sending is on: send one message from a business that was never
on the pilot list, and read it on a phone. Not tested: real delivery through the provider.
