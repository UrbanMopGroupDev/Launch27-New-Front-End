# Time off in days (cleaner report › Reliability)

The Reliability card on a cleaner's report shows **Time off** in days for the period chosen, and
how much notice a cleaner gave in days once it is two days or more.

## What counts as time off

Only a cleaner's usual working days count (their weekly hours in Launch27).

| That day | Counts as |
| --- | --- |
| A day off in Launch27, or a day marked off in this app | 1 day |
| Hours cut to under half the usual hours (8 hours down to 3) | ½ day |
| A shorter day with half the usual hours or more | not time off |
| A day the business was closed | not time off |
| A day off on a day they don't usually work | not time off |

Each date counts once, however it was entered. The card lists the dates, newest first, with
"(½ day)" beside the half days.

Time off is not a penalty: it doesn't change the Reliability score, the raise panel or the counts
beside it. Sick days stay their own count (visits dropped because the cleaner was sick).

## Where the numbers come from

The planner's copy of each cleaner's hours: the weekly hours, the one-day changes (kept for the
last 91 days) and the days marked off in this app. So:

- the 4-week and 13-week views are complete;
- the 12-month view counts from the first date kept and says "since <date>";
- if the planner has no hours for a cleaner (Launch27 refused them, or the planner isn't running)
  the card shows "—", never 0.

The usual hours are today's weekly hours. If a cleaner's weekly hours changed during the period,
earlier days are still compared with today's.

## Notice

In the list of incidents, the notice a cleaner gave before being taken off a visit reads in hours
under 48 hours ("30 h notice") and in whole days from 48 hours ("3 days' notice"). Days are
rounded down. The rules behind the counts haven't changed: under 24 hours is last-minute, 24 to
72 hours is short notice.

## Code

- `server/src/reports/time-off.js`: the count (`timeOff`), tests in `server/test/time-off.test.js`.
- `server/src/reports/service.js` (`timeOffFor`): adds `reliability.time_off` to the cleaner report.
- `web/src/lib/timeOff.ts`: the wording (`daysText`, `noticeText`); the card is in
  `web/src/pages/CleanerReports2.tsx`.
