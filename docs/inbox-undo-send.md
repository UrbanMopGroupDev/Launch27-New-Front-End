# Undo send (60-second hold)

Every email and text the team sends to a customer, cleaner or contact from the platform waits **60 seconds**
before it goes. In that time anyone with the conversation open can **Unsend** it: it is cancelled for good and
never reaches Gmail or Twilio. After 60 seconds it has gone and can't be recalled. Always on; there is no setting.

It is there for the message sent by mistake: Ctrl+Enter pressed too early, the wrong conversation, a typo.

A message can also be held until a time someone picks: see [Schedule send](inbox-scheduled-send.md).

## What the team sees

- Under **Send**: "Waits 60 s before sending: you can unsend it."
- In the conversation, a message waiting to go has a dashed amber border, **Sending in 0:42** and an **Unsend**
  button. The countdown follows the server's clock (`server_time` on the conversation), so a computer whose
  clock is off still shows the right time.
- **Unsend**: the message turns grey and struck through, "unsent by <name>: never delivered", and the typed text
  goes back in the reply box (after anything typed since). Files and Cc are not put back: add them again.
- When the time is up: "Sending this text now: it can't be unsent", then the usual sent / queued / delivered.
- **Forward** is not offered on an email that is waiting or was unsent.
- If it fails when it goes (Twilio or Gmail refuses it, or the number texted STOP in the meantime), the message
  says "not sent" with the reason and the sender gets a bell notification.

## What is held

| From | Held |
| --- | --- |
| Inbox reply box (text and email, with files and Cc) | Yes |
| Text / Email from New conversation, a customer's page, a booking, Customer 360, contacts | Yes (`POST /api/conversations` with a body, and the first reply typed after it) |
| Forward an email (two steps: preview, then Send) | No: sends at once as before |
| Hand-off email to the Commercial team (internal) | No: sends at once as before |

## How it works

| Part | Code | What happens |
| --- | --- | --- |
| Hold | `reply()` in `server/src/inbox/service.js` with `holdMs` | The message is saved as `scheduled` with `meta.send_at` and `meta.typed` (what was typed, for Unsend); what will be sent (recipients, subject, HTML, thread, files as base64) is kept in `outbound_holds` (migration 0070). The reply box's draft is cleared. Nothing counts it as a reply yet (SLA, reply target, last message) |
| Idempotency | same | A repeated Send with the same key (double click, retry) returns the held message; nothing is held twice |
| Unsend | `unsend()` in `outbox.js`, `POST /api/conversations/:id/messages/:mid/unsend` | One UPDATE moves it from `scheduled` to `cancelled`, only while it is still scheduled and its time is not up. Refused (409) once it has gone or was already unsent. Audited (`message.unsent`) |
| Release | `createOutbox()` in `outbox.js`, started in `index.js`, every 2 s | Claims each due message (`scheduled` → `sending`, one UPDATE), re-checks STOP (`contact_identities.opted_out` and `sms_opt_outs`), calls `sendOutbound` with the same guarded connectors as before, saves the result and then counts it as a reply (`afterReplySent`, the same bookkeeping as an immediate send; whatever was typed since stays in the box) |
| Exactly one wins | | Send and Unsend each only change a message that is still `scheduled`, so a cancelled message is never handed to a provider and a sent one is never marked unsent |
| Restart | | Held messages are in the database: after a restart the outbox sends the ones that came due. A message the server stopped in the middle of sending (`sending` for 5 minutes) is marked "not sent: may or may not have gone, check before sending again", never sent twice |

States: `scheduled` → `sending` → `sent` / `queued` / `delivered` / `failed` / `sandbox` / `not_connected`;
`scheduled` → `cancelled` (unsent). In dev and QA the hold works the same and the message is then recorded as
sandbox (nothing is sent).

The server log's `server started` line says `sendHold: "60 s, undo on"`.

## Tests

`server/test/inbox-undo-send.test.js` (hold, release, Unsend, the race both ways, STOP, provider refusal, files,
idempotency, restart, routes); `web/src/inbox/heldSend.test.ts` (countdown). Tests about sending itself build the
app with `sendHoldMs: 0`; `reply()` without `holdMs` sends at once.
