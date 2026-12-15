# Reschedule a visit

When a client calls to move a visit ("can we do the 11th instead of the 4th?"), the person on the phone gets
there in one click and has the questions to ask on screen.

## Where it is

- **Booking page:** **Reschedule** next to Edit.
- **Customer page, Next visit:** "Client wants another day or time?" with **Reschedule**.
- **Incoming call card:** **Reschedule** next to the client's next visit.

All three open the slot finder (Scheduling planner › Find a slot) for that booking, with its length and rhythm.

## The questions (in order)

1. **Cleaner:** keep their usual cleaner, or is someone else fine?
2. **Time:** morning, afternoon, or either?
3. **Days:** does it have to be the same weekday, or are other days OK? (Or pick days.)
4. **Which visits** (recurring bookings only): this visit only, or this and all future visits?

Plus the date they asked for and the length.

## What each slot shows

- **This visit only:** the next visits keep their dates (Launch27's own next dates). If the next one is
  closer than usual, it says so ("the next one is 3 weeks later, not 4 weeks").
- **This and all future:** the rhythm restarts from the new date, with the next three dates.
- **Stat holidays:** any Ottawa (Ontario) statutory holiday that the new date or either choice lands on, and
  the nearest working day (Monday to Saturday, not a holiday; Sundays are off; the earlier day on a tie). If the new date itself
  is a holiday, "Find slots from …" searches from the nearest working day.

Holidays: New Year's Day, Family Day, Good Friday, Victoria Day, Canada Day, Labour Day, Thanksgiving,
Christmas Day, Boxing Day (`web/src/lib/moveVisit.ts`). The Civic Holiday, Easter Monday, Remembrance Day and
Sept 30 aren't Ontario stat holidays: we work them, so they are not flagged.

Nothing is saved on this screen. **Move to this slot** opens the booking's edit form with the new date, time
and cleaner filled in ("this and future visits" ticked for the second choice); the person saves it there, so
Launch27 gets the same request as any edit.

## Callers saved without a name

A caller whose number is on an inbox contact that was never linked to Launch27 (e.g. saved from an email,
with no name) used to open a bare "Unnamed contact" page. Now the call lookup also searches Launch27 by that
contact's emails. When it finds one customer, the call opens the customer's page, and the contact is linked
and takes the customer's name (a name someone typed is never replaced; "Unnamed" and the like count as no
name). Linking only happens where calls are saved (production).
