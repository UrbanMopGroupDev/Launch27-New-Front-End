# Sales handoff ("Sales promised")

What Sales told the customer on the sales call, written down where the people doing and supporting
the clean will see it.

## What people see

A **Sales promised** card on:

| Page | Where |
| --- | --- |
| Customer profile (Customer 360, full page) | side column, above Money |
| Inbox side panel (Customer 360, beside a conversation) | under the Lifetime / Cleans / Last rating figures |
| Booking page | side column, under the Customer card |
| Complaint tracker | inside the Customer card of a complaint |

The card shows, for the sales call it leads with:

- when the sales call was and who took it;
- how many cleaners were promised (1, 2 or 3+);
- what was promised in scope: inside oven, inside fridge, inside cabinets, baseboards,
  windows / tracks, walls, basement, garage;
- one special arrangement: price locked, specific cleaner promised, specific arrival time promised,
  first-clean discount, other;
- notes, up to 500 characters;
- who added it and when, and who changed it last.

A customer can have more than one sales call written down. The booking page leads with the one
marked "About this booking", otherwise with the newest; the rest are under "other sales calls".

**Add**, **Edit** and **Delete** are open to everyone who can sign in. Delete hides the handoff; the
row is kept with who deleted it.

## What it does not do

- Nothing is sent to Launch27, and nothing is sent to the customer.
- It does not call the Sales Hub. `importSalesHandoffFromSalesHub` in
  `server/src/inbox/sales-handoffs.js` is a named stub for a later feed: it reads nothing, writes
  nothing and answers "not built". Rows from that feed would carry `source = 'sales_hub'` and the
  feed's own id in `source_id`, so a record is only ever added once.
- It does not change who is suggested or what is booked. It is there to be read.

## How it is stored

`sales_handoffs` (migration `0053_sales_handoffs.sql`): the customer (Launch27 customer id and/or
support contact, so it follows the person when a contact is linked later), an optional booking id,
the call time, the sales rep, cleaners promised, scope (a list), arrangement, notes, who and when.

Every add, change and delete is in the audit log (`sales_handoff.added`, `.updated`, `.deleted`);
a change records what each field was and what it became.

## Routes

Everyone signed in.

| Request | Does |
| --- | --- |
| `GET /api/sales-handoffs?customer=<Launch27 id>` or `?contact=<id>` | the customer's handoffs, newest sales call first, with the form's choices |
| `POST /api/sales-handoffs` | add one (at least one field filled in) |
| `PATCH /api/sales-handoffs/:id` | change the fields sent; the others stay |
| `DELETE /api/sales-handoffs/:id` | hide it |

The choices (scope, arrangements, cleaners, the 500-character limit) are defined once, in
`server/src/inbox/sales-handoffs.js`, and sent to the page with each read. A value that is not one
of them is refused, not guessed.

## Open questions

- **One special arrangement or several?** Built as one (a dropdown, as asked). If a customer can
  have, say, a locked price *and* a promised cleaner, the notes hold the second for now.
- **Sales rep** is typed in. It could become a list once the Sales Hub feed says who the reps are.
