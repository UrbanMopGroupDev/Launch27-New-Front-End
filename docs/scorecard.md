# Team scorecard

Support › **Scorecard** (`/scorecard`, `server/src/inbox/scorecard.js`, `web/src/pages/Scorecard.tsx`).
Each person's week from what the inbox already records; nothing new is tracked and nothing is written.
Weeks run Monday to Sunday, Ottawa time. **This week** and **Last week**, each number beside the week
before (green ▲▼ better, red worse).

| Number | What it counts |
| --- | --- |
| Done | Conversations the person owned that were marked done in the week (merged ones left out) |
| Replies | Emails and texts they sent |
| Reply time | Median time from a customer's message to their reply, for replies that answered a customer (clock time, not business hours) |
| Time to done | Median time from the conversation reaching them (assigned to them, else created) to done |
| "Still on it?" | Times they were asked after an hour with nothing done (`held_nudge` lines, `held.js`) |
| Open now / Oldest open | What they hold right now (this week only) |

- **My week** at the top for everyone; **The team** below.
- **Shared:** everyone sees the whole team by default. Routing policies → "Everyone sees the team
  scorecard" off: agents see only their own week; supervisors and admins still see everyone
  (`scorecard_shared`).
- **Ranking:** by conversations done, then replies; ties share a rank; nothing done, no rank. Routing
  policies → "Rank the team on the scorecard" off: no ranks (`scorecard_ranking`).
- **Who's on it:** active agents, and anyone else (supervisors, admins) with something that week.
  Commercial staff are left out.
- **Calls** (pick-up time, missed calls) come once RingCentral's server credentials are in place.
- `GET /api/scorecard?weeks_ago=0|1` (up to 12).
