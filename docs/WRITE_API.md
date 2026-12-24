# Launch27 write API (verified)

Tested on 2026-10-30 against the live tenant with a throwaway customer
(`zz-test-claude-api@example.com`, customer #53951) and booking #129993 (since cancelled).
Request bodies mirror what the admin app sends (`SerializeBookingService` in
`/admin/js/app-*.min.js`). Validation errors come back as `422` with a field-keyed
body, e.g. `{"custom_field":[{"type":"invalid","message":"value required: id 267"}]}`.

All calls: `Authorization: Bearer <token>`, `content-type: application/json`.

## Create a booking: `POST /v1/staff/bookings` ✅

```json
{
  "user": { "first_name": "ZZ Test", "last_name": "Claude API", "email": "zz-test-claude-api@example.com" },
  "address": "100 Test Street", "city": "Ottawa", "state": "ON", "zip": "K1N 1H7", "phone": "613-555-0100",
  "location_id": 1,
  "frequency_id": 171,
  "service_date": "2026-12-28T08:00:00",
  "arrival_window": 60,
  "services": [
    { "id": 1180, "pricing_parameters": [{ "id": 137, "quantity": 1 }, { "id": 138, "quantity": 0 }] }
  ],
  "discount_code": null, "tip": null, "tip_recurring": false,
  "payment_method": "check",
  "customer_notes": null,
  "staff_notes": "…",
  "custom_fields": [
    { "id": 256, "value": "true" },
    { "id": 267, "values": [{ "id": 16, "other": null }] },
    { "id": 269, "values": [{ "id": 24, "other": null }] },
    { "id": 270, "values": [{ "id": 36, "other": null }] },
    { "id": 271, "value": "true" }
  ],
  "teams": [],
  "sms_notifications": false
}
```

Response: `{"id": 129993, "ga_transaction": {...}, "ga_item": {...}}`.

Rules learned from the validator:

- `user`: new customer = `{first_name, last_name, email}` (created on the fly);
  existing customer = `{id}`.
- `service_date` is **local time with no zone** (`2026-12-28T08:00:00`); reads return UTC
  (`2026-12-28T13:00:00Z`).
- Every pricing parameter of a service must be sent, including zero quantities.
- Required custom fields (`GET /v1/staff/booking_form/custom_fields`, `value_required: true`)
  must be present. Drop-downs/radios/checkbox lists use `values: [{id, other}]`; a single
  checkbox uses `value: "true"` / `"false"` (**strings**); text fields use `value`.
- `payment_method`: `check`, `stripe` (+ `stripe_payment_method_id`) or `fspay`.
- `teams`: list of team ids to assign; empty = unassigned.
- Pricing is computed by Launch27 from services/frequency/discount; you don't send a price
  (unless overriding with `price_adjustment` / `final_price`).

## Edit a booking: `PUT /v1/staff/bookings/:id` ✅

Same body as create, plus `"id": <booking id>`, `"user": {"id": <customer id>}` and
`"is_mass_update": false` (only this booking; `true` also updates the recurring series).
Send the full booking, not just changed fields. Launch27 re-prices it: adding a half
bathroom took the test booking from $186.45 to $207.16. Returns the full booking.

## Cancel a booking: `POST /v1/staff/bookings/:id/cancel` ✅

```json
{ "confirmed_recurring": { "cancel_future": false }, "reason": "…" }
```

Returns `{}`; the booking then reads `active: false`. `cancel_future: true` cancels the rest
of a recurring series. `POST /v1/staff/bookings/:id/restore` undoes it (not yet tested).

## Edit a customer: `PUT /v1/staff/customers/:id` ✅

```json
{
  "first_name": "ZZ Test", "last_name": "Claude API", "email": "zz-test-claude-api@example.com",
  "phone": "613-555-0100", "address": "100 Test Street", "city": "Ottawa", "state": "ON",
  "zip": "K1N 1H7", "company_name": null, "notes": "…"
}
```

Returns the full customer.

## Tip: `PUT /v1/staff/bookings/:id/tip`

Body `{ "tip": 15 }` (dollars; 0 removes the tip), as Launch27's staff app sends it (`SaveTipService`:
the amount must be a number 0 or more). Answers with the booking (`summary.tip`). Used by the
booking page's Tip, which reads the booking back to check the amount (docs/booking-changes.md › Tips).
Built from Launch27's own code; the first live save is the first live test, and the read-back says
plainly if Launch27 holds another amount.

## Not yet tested

Defined in the admin app, same pattern (see `docs/API.md` for the read side):

| Purpose | Call |
| --- | --- |
| Assign cleaners | `POST /v1/staff/bookings/assign/teams` |
| Complete, restore | `POST /v1/staff/bookings/:id/complete`, `/restore` |
| Charge, late-cancel fee | `POST /v1/staff/bookings/:id/charges`, `PUT …/cancellation_fee` |
| Edit this and future bookings in a series | `POST /v1/staff/bookings/:id/future` |
| Cleaner availability (a date, time off) | `POST /v1/staff/teams/:id/availability` with dated rows |
| Cleaner usual weekly hours (Default availability) | `POST /v1/staff/teams/:id/availability` with weekly rows (`date: null`). **Guarded**: refused against the live Launch27 until checked against a recording; see below |
| Exclude a cleaner from the schedule / put back | `PUT /v1/staff/teams/:id` `{ options: { excluded_from_spots } }`. **Guarded**, same rule |
| Cleaner time-off notes | `POST/PUT/DELETE /v1/staff/teams/:team_id/availability/notes/:id` |
| Cleaner profile | `PUT /v1/staff/teams/:id` |
| Cleaner tags | `POST /v1/staff/teams/:id/tags` `{ id }` adds one, `DELETE …/tags/:tag_id` removes one. From Launch27's own code; read back after each save ([cleaner-tags.md](cleaner-tags.md)) |
| Customer phones, addresses, tags | `/v1/staff/customers/:id/phones`, `/addresses/:id`, `/tags` |
| Slot setup per location | `PUT /v1/staff/locations/setup`, `PUT /v1/staff/locations/:id` |
| Settings | `PUT /v1/staff/{services,frequencies,discounts,sales_taxes,tags,checklists,wage_methods,tasks,staff}/:id` |

## Guarded: usual weekly hours and Exclude from schedule

These two requests are built in one place (`weeklyRequest`, `excludeRequest` in
`server/src/schedule/availability.js`) and were **not** recorded from Launch27's own screens. They go
through the same write log and audit log as every other write. Against the live Launch27 they are
refused before anything is sent (409 `needs_recording`, logged as `blocked`) until `VERIFIED.weekly`
/ `VERIFIED.exclude` are set after a recording matches. The payloads sent to the test Launch27, and
the exact recordings needed, are in [availability.md](availability.md) › Waiting for a recording.

## Booking length (`duration`)

Every create and edit sends the booking's length in minutes as `duration`. Launch27 makes a booking
saved without one 0 minutes long. The booking form's **Duration** works like Launch27's: "(recommended)"
(an hourly service's hours, else Launch27's recommended length from the service, extras and rooms) or
**Manual**, typed as hh:mm with half-hour suggestions. An edit opens on Manual with the booking's own
length unless it is the recommended one. Changing an hourly service's hours goes back to recommended.
The booking page's Duration box has **Change duration**, which opens the form at Duration; like Edit,
it shows when Launch27 allows changing that booking. While saving to Launch27 is off (`L27_ALLOW_WRITES`),
Edit and Change duration show locked (greyed out, "Editing is off for now. Make changes in Launch27.").

## Cleaners (`teams`) and what an edit keeps

Cleaners go as objects `{ id, share, hours }` (`web/src/lib/l27Booking.ts`, shared with the Commercial
portal on the same Launch27 account); Launch27 refuses a bare id, and a cleaner sent without hours is
paid nothing. Hours: the hourly service's, else the visit's length shared between the cleaners. A
cleaner already on the booking keeps their share and hours unless the length changed; a replacement
takes over the hours of the cleaner they replace. An edit sends the booking's recurring tip, recurring
price adjustment and checklist back as they are (sending `tip_recurring: false` switched the tip off).
