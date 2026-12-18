# Schedule send

Write an email or a text now and have it go at a time you pick. For the message that should arrive later than
the shift it is written on: the Monday cleaning reminders written on Saturday and sent on Sunday.

It is built on [Undo send](inbox-undo-send.md): a scheduled message is held the same way, until the picked time
instead of 60 seconds. Nothing here touches Launch27.

## What the team sees

- **Reply box**: **Schedule send** beside **Send**, for texts and emails (not internal notes). It opens a small
  panel: one-click times (**Tomorrow 9:00 AM**, **Sunday 10:00 AM**, **Monday 8:00 AM**, and **Same as last** after
  the first one, so a run of reminders for the same morning is one click each), or a date and a time.
- **Toronto time**, always: the panel says so, and the times are the office's whatever the computer's clock or
  time zone is set to.
- **A time that has passed can't be picked.** The button is off and says why; the server refuses it too. The
  furthest ahead is 90 days.
- **In the conversation** the message shows at once, in a dashed blue bubble: **Scheduled for Sun, Dec 20,
  10:00 a.m. · by Kim**, with:
  - **Reschedule**: pick another time.
  - **Send now**: it joins the usual 60-second wait, with the countdown and Unsend.
  - **Edit**: the message is cancelled and its text goes back in the reply box (its time is offered as "Same as
    last"). Files and Cc are not put back: add them again.
  - **Cancel**: asks first, then it is never sent. It stays in the conversation, greyed and struck through:
    "scheduled for …, cancelled by Kim: never sent".

  Anyone who can open the conversation can do these, as with Unsend.
- **Inbox › Scheduled**: a pill beside Searches, shown when something is scheduled, with the count. It lists every
  scheduled message you may see, soonest first: when it goes, who to, what it says, who scheduled it. A row opens
  the conversation.
- **When it goes**: at its time (the outbox looks every 2 seconds). No extra 60 seconds: it could be cancelled all
  along. The message then says "scheduled by Kim: went Sun, Dec 20, 10:00 a.m.".
- **If it fails** (the provider refuses it, or the number texted STOP in the meantime): the message says "not sent"
  with the reason and **Try again**, which puts the text back in the reply box, and the person who scheduled it
  gets a bell notification ("Your scheduled text to … was not sent: …"). It is never tried again by itself.

## What stays as it was

- **Send** is unchanged: every message still waits 60 seconds and can be unsent.
- Until a scheduled message actually goes, nothing counts it as a reply: the conversation still shows as waiting
  for our reply, and its reply target keeps running. Scheduling a message does not close the conversation or
  change who owns it.
- Forward and the hand-off email to the Commercial team are not scheduled (they are not held either).
- Dev and QA: the same, and when its time comes the message is recorded as sandbox (nothing is sent).

## How it works

| Part | Code | What happens |
| --- | --- | --- |
| Schedule | `reply()` in `server/src/inbox/service.js` with `send_at` (`scheduledTime` checks it) | Saved as `scheduled`, like a held message, with `meta.send_at` the picked time, `meta.scheduled_for`, `meta.scheduled_by` and `meta.scheduled_at`. What will be sent is kept in `outbound_holds` with that `send_at`. No new table and no migration |
| Send | `createOutbox()` in `server/src/inbox/outbox.js` | The same release as Undo send. The claim checks the time again on the message itself, so a message moved a moment ago is not sent at its old time |
| Reschedule | `reschedule()`, `POST /api/conversations/:id/messages/:mid/reschedule` `{ send_at }` | One UPDATE, only while it is still waiting for a picked time |
| Send now | `sendNow()`, `POST …/send-now` | Moves it to now + 60 s and marks it `send_now`: from there it is an ordinary held message |
| Cancel, Edit | `unsend()`, `POST …/unsend` | As Undo send |
| List | `listScheduled()`, `GET /api/scheduled-messages` | Messages still waiting for a picked time, in conversations the person may see |

**Audit log** (`audit_log`, on the conversation): `message.scheduled` (who, when, the picked time, `picked: true`),
`message.rescheduled` (who, the old and new time), `message.send_now`, `message.unsent` (who cancelled,
`was_scheduled_for`), `message.sent` when it goes.

States are Undo send's: `scheduled` → `sending` → `sent` / `queued` / `delivered` / `failed` / `sandbox` /
`not_connected`; `scheduled` → `cancelled`.

**Restarts and deploys** lose nothing: scheduled messages are in the database, and one that came due while the
server was down goes as soon as it is back.

## Good to know

- An email is put together when it is scheduled (signature, the thread it answers), not when it goes.
- A conversation left open with a scheduled message is still an open conversation: mark it done if nothing else
  is needed. The message still goes at its time.
- The message keeps its place in the conversation where it was written; the line under it says when it went.

## Tests

`server/test/inbox-scheduled-send.test.js` (the picked time, sending once at that time, email, past / invalid /
too-far times, the 60-second hold unchanged, reschedule, a time moved while being picked up, send now, cancel,
failure and the bell, STOP, restart, the list, the routes); `web/src/inbox/scheduleSend.test.ts` (Toronto time
from any computer, clock-change days, the one-click times, what can be picked).
