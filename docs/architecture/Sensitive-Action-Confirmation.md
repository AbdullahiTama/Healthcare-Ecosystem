# Confirming Sensitive Actions

When a screen asks before acting, and when it asks the person to type a word. Introduced 2026-12-14 after a pharmacy's
staff member was deactivated by one accidental tap ([CODE_AUDIT A109](../../planning/CODE_AUDIT.md)).

## The rule

| The action | How it is confirmed |
|---|---|
| Can be undone in the app (a delete with **Undo** and **Recently deleted**, discarding a local draft, archiving) | `ConfirmDialog`, no typing. The Undo is the protection; typing would only slow people down |
| Cannot be undone, or cuts a person off (Remove staff, Deactivate staff, a permanent delete) | `ConfirmDialog` with `confirmWord`: the confirm button stays off until the word is typed |
| Gives access back (Activate staff) | `ConfirmDialog`, no typing |

No sensitive action runs from a single tap.

## `ConfirmDialog` with `confirmWord`

`packages/design-system/src/components/ui/ConfirmDialog.jsx`, shared by CareHub and CareFind. The prop is optional;
without it the dialog behaves exactly as before.

- The dialog states the consequence (who is affected, what they lose, what is kept), then shows **Type WORD to confirm**.
- The confirm button is disabled until the field matches. Case and surrounding spaces are ignored, so a phone keyboard
  that capitalises or adds a space still works, but a different word does not.
- The field takes the initial focus, so the destructive button is never the default. Enter confirms once the word matches.
- The field is cleared every time the dialog opens, so a word typed for one record never carries over to the next.
- `busy` disables both buttons and the field while the action runs, and the confirm button shows `busyLabel`.
- Accessibility: the field has a visible label; the hint under it ("The Deactivate button stays off until you type
  DEACTIVATE.") is its description and is announced politely as it changes; the wrong word sets `aria-invalid`.

```jsx
<ConfirmDialog show={!!target} onClose={close} onConfirm={run}
  title={`Deactivate ${target?.full_name}?`}
  consequence='… loses access straight away …'
  confirmLabel='Deactivate' confirmWord='DEACTIVATE' busy={saving} busyLabel='Deactivating…' />
```

## Where it is used

| Screen | Action | Word |
|---|---|---|
| Staff | Deactivate | DEACTIVATE |
| Staff | Remove a staff member (not revoking an invitation, which can be sent again) | REMOVE |
| Staff › Roles and Permissions | Delete a role | DELETE |
| Appointments | Delete an appointment | DELETE |
| Demand | Delete an out-of-stock entry, customer request or requisition | DELETE |
| Stock | Delete a batch | DELETE |
| Territories | Delete a territory | DELETE |
| Warehouses | Delete a location | DELETE |
| Admin console › Businesses | Delete a business (soft or hard) | DELETE |
| Admin console › Trust › Moderation | Permanently delete a post | DELETE |
| Admin console › Money › Plan Catalog | Delete a plan | DELETE |

Confirmed without typing because they can be undone: deleting products, expenses, clients, debts and purchases (Undo
and Recently deleted), revoking an invitation, discarding drafts, archiving.

## Not covered yet

- The platform admin console's team screen still uses the browser's `confirm()` for **Delete role** and **Remove
  member**, and business approval **Revoke** likewise. They ask before acting, but without the consequence or a
  typed word. Moving them to `ConfirmDialog` is a separate change.
- Hard delete of a business now needs DELETE typed; [CODE_AUDIT A7](../../planning/CODE_AUDIT.md) still asks for a reason
  and an audit entry, or for the option to be removed.

## Test plan

Automated (CareHub):
- `src/components/ui/__tests__/confirmDialog.typed.test.jsx`: off until typed; a tap or a wrong word does nothing; case
  and spaces ignored; Enter only after a match; focus on the field; cleared on reopening; busy; unchanged without the prop.
- `src/modules/staff/Staff.status.test.jsx` and `Staff.remove.test.jsx`: Deactivate needs DEACTIVATE, Activate is
  confirmed, Remove needs REMOVE, Revoke does not.
- `src/modules/demand/Demand.editDelete.test.jsx`: Delete needs DELETE.
- `src/test/confirmWord.js`: the helpers tests use to type the word.

By hand, on a phone and a laptop: for Appointments, Stock, Territories, Warehouses and the three admin console screens
(which have no component tests), open the delete, check that a tap on the button does nothing, type the word, and
check that the record goes and the list refreshes.
