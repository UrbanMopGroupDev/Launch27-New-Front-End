# Late / not checked in (Dispatch, Time tracking)

A live panel at the top of **Dispatch** (when the board shows today) and **Time tracking**. It
lists today's visits where the cleaner looks late, so the office can call before the client does.

## What is flagged

For each cleaner on each of today's visits, using that booking's own arrival window (8 to 9 and
1 to 2 for most visits):

| When | Shown as |
| --- | --- |
| The window has **started** and the cleaner has neither tapped "en route" nor checked in | **Not on the way** (amber), with how long ago the window started |
| The window has **ended** with no check-in | **Not checked in** (red), with how far past the window, and "On the way since 8:41 AM" when they tapped en route |
| They checked in after the end of the window | **Arrived late** (kept for the day, under "Show … arrived late") |

A flag clears itself when the cleaner checks in. **Mark handled** keeps the row, greyed, with who
handled it and when, and takes it out of the count; Undo puts it back. Cancelled visits and visits
with no cleaner are not flagged (Dispatch already shows "Needs a cleaner").

Each row links to the cleaner and to the booking. The panel shows when check-ins were last read
("As of 9:07 AM"); the minutes keep counting between reads.

## How it works

- A server job in the background worker (the same loop that runs the planner, reports and KPI
  refreshes) reads **today's time tracking from Launch27 every 3 minutes**, 6 am to 9 pm Toronto,
  with the background login. One read-only request (`GET /v1/staff/bookings/time_tracking`).
  Nothing is written to Launch27.
- `late_alerts` (migration 0054) records each flag for the day: first seen, cleared, handled by,
  and whether Slack was told.
- The panel asks the server once a minute (`GET /api/alerts/late`, narrowed to the business being
  viewed using the planner's copy of the visits; a visit the planner doesn't know yet is shown,
  not hidden). The client's name comes from the planner, so a partner's booking shows the client.
- **Nothing is sent to clients or cleaners.** No SMS, no email, no call.

## Slack (optional, off by default)

Set `LATE_ALERTS_SLACK_CHANNEL` to a channel ID (or name) to get one line per visit when a
cleaner has **not checked in by the end of the window**:

> ⚠️ Ada Example has not checked in (8:00 AM – 9:00 AM window, Test Client). On the way since 8:41 AM. https://…/bookings/123

- Off unless the variable is set. Production only (it uses `SLACK_BOT_TOKEN`, which dev and QA
  never read) and only when notifications are live.
- The Slack app needs the `chat:write` scope and must be a member of the channel. Today's token
  was set up for reading (the complaint engine); add `chat:write` before turning this on.
- One post per visit and cleaner, never repeated, also after a restart. "Not on the way" is not
  posted: about half of visits are never marked en route, so it would flood the channel.
- The line names the cleaner, the window and the client. No phone number, no address.
- A refused post is logged ("late alerts: Slack post failed") and does not stop the panel.

## Code

- `server/src/alerts/late.js`: the flags (`lateStatus`, `lateList`), the job (`createLateAlerts`),
  the routes. Tests: `server/test/late-alerts.test.js`.
- `web/src/components/LatePanel.tsx`, `web/src/lib/lateAlerts.ts` (wording; tests beside it).
- The mock Launch27 shows "en route" before check-in for visits under way and makes about 1 in 6
  of them run late, so the panel has something to show in dev.
