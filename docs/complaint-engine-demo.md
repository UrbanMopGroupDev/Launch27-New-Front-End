# Complaint engine (demo for dev and QA)

A mock of where the Complaint playbook is heading, to show the team: open a complaint in
**Complaint tracking** and the engine already says how to answer it. The agent reads the
options, picks one, checks the email that is already written, and clicks Send.

**It is a demo.** The order of the replies and every number on the card are written by hand
(`SCENARIOS` in `server/src/tracker/engine.js`). Nothing is read from the Complaint playbook
yet, and the card says so ("Demo: sample numbers"). It is on in dev and QA, and **never in
production**: `config.complaintEngineDemo` is false there whatever the variables say, the routes
are not registered, and the engine only ever gets the sandbox email stand-in, so nothing it sends
can reach a client. `COMPLAINT_ENGINE_DEMO=0` hides it in dev or QA.

## Where it sits and how it is laid out

At the top of every open complaint, above the Customer card, because the reply is the first thing
an agent does. The usual way in is the Inbox: a client emails, texts or calls, the agent clicks
**Complaint** on the conversation, and lands on the new complaint with the card already filled in.

Laid out for a small laptop first (1366 × 768 and 1280 × 720), so the whole card, Send included,
is on screen without scrolling:

- **One line about the client** beside the title (first complaint or repeat, tone, value, how often
  they book). The Customer card below has the rest.
- **What the client wrote**: their own message from the linked conversation (two lines, "Show all"
  for the rest). With no conversation linked, the complaint's notes.
- **The replies on the left**, one under the other, the recommended one already picked.
- **The email on the right** for the reply picked: who it goes to, why this reply, the subject, the
  wording (it scrolls inside its box) and **Send** at the bottom of the box, always in view.

A wide screen gets the same two columns with more of the email showing. A narrow window (the card
under 600px wide) stacks them, replies first, and Send stays at the bottom of the window while the
email is on screen. The card measures itself (a container query), so the sidebars don't matter.

## What the card shows

| State | Meaning | Can it be sent? |
| --- | --- | --- |
| **Recommended** | The reply with the best record for this kind of complaint. Picked when the card opens | Yes, one click |
| **Alternative** | The next best, with when to use it | Yes, one click |
| **Not recommended** | It may keep as many clients, but costs more or fixes nothing, so a cheaper reply comes first; the card says why | Yes, after "Send it anyway?" |
| **Not allowed here** | Greyed out, with the reason. No email | No (the server refuses it too) |

Each reply shows the share of clients kept, x of y, what it costs on average and a confidence
grade. The one line on why is shown beside the email for the reply picked. Three or four replies,
depending on the kind of complaint.

The kind of complaint comes from **Complaint Type** (through the playbook's category for that
type, `TYPE_TO_PLAYBOOK`), else from the title and notes, else from what the client wrote (a
complaint flagged from the Inbox has no type yet; the card says "read from what the client wrote").
When none of them says, the card asks **What is it about?** and saves the answer as the Complaint
Type:

| Kind | Complaint Types | Recommended | Alternative | Not recommended | Not allowed here |
| --- | --- | --- | --- | --- | --- |
| Late arrival | Punctuality | Apology | Re-clean | Partial refund | Full refund |
| Quality: missed areas | Quality of Cleaning, Not following Client's Instruction, Lack of Equipment/Supplies, Duration Conflict | Re-clean of the missed areas | Discount on the next clean | Partial refund | Full refund |
| Damage, conduct, safety | Damage/Broken Item, Behavior of the Cleaner, Due to Health/Safety Risks, Personal Hygiene | none: "goes to the Office Manager" | | | |
| Anything else | | none: "no suggestion yet" | | | |

The sample numbers follow the playbook's own idea, the cheapest reply that still keeps the client:
a refund keeps about as many clients as the recommended reply (sometimes a few more), and is "Not
recommended" because it costs more or leaves the problem unfixed, not because clients leave.

The one rule that greys a reply out is the playbook's own (`complaints/settings.js`): a refund
above 50% needs the owner's approval, so a full refund is never a one-click send.

## The email

Each reply that can be sent has its email written: the client's first name and the visit's date
are filled in ("Hi there" and "recently" when the complaint has neither). It is shown as it will
be sent, to read and send as written; **Edit** opens the wording for the rare change ("Put the
wording back" undoes it). The agent's Inbox signature is added at the end. **The wording is a first
draft for Derek to edit**, in `SCENARIOS`.

Where it goes:

- The complaint has an email conversation: a reply in that thread, under the client's subject.
- Otherwise: a new email conversation to the client's address (the linked contact's), from
  customersuccess@, and the complaint is linked to it.
- No address: Send is off, and the card says to pick the customer on the complaint.

## Send

The button says what it does and to whom ("Send the apology to Ada", "Offer the re-clean to Ben").
One click starts a 6-second countdown with **Undo** and **Send now**; nothing is sent until it ends,
so a wrong click costs nothing. Leaving the page during the countdown sends it. A reply that is not
recommended asks "Send it anyway?" first. Then (`POST /api/tracker/complaints/:id/engine/send`):

1. The email goes into the client's Inbox conversation through the Inbox's own reply, as a
   sandbox message: recorded, never emailed.
2. The send is kept (`complaint_engine_sends`, migration 0062): the replies shown at that moment,
   the one sent and its state, the email as it went, whether the wording was changed, who sent it.
3. The complaint moves on: status (Apology and Discount → Awaiting client response; Re-clean → To
   schedule a reclean; Partial refund → For refund), Proposed Solution when it is empty, and an
   internal comment.

The card then shows "Sent: Apology · who · when" with a link to the conversation. **Send another
reply** opens the options again (an apology first, then a re-clean); every send is kept.

Sending a refund email does not refund anything: it moves the complaint to For refund, as today.

## Demo complaints

Dev and QA get two invented complaints, once per database (`DEMO_COMPLAINTS`), each with its own
client (an example.com address) and that client's email in the Inbox:

- **Late arrival (Complaint engine demo)**: four replies, one greyed out.
- **Missed areas (Complaint engine demo)**: a different recommendation for a different complaint.

The tracker's older sample complaints show the card too, by their Complaint Type.

## From demo to real

- The ranking is already built for real complaints (`complaints/rank.js`, "What's worked
  before", off with the rest of the tracker extras). Each demo reply keeps that shape (response
  key, kept of decided, average cost, confidence), so the real ranking can take the place of
  `SCENARIOS`.
- Still to decide before production: the wording of each email, what greys a reply out besides
  the 50% rule, whether "Not recommended" needs a manager, and how a send joins "What we did"
  (the decision log) and the credits list.

| Part | Where |
| --- | --- |
| Scenarios, emails, sending, demo complaints | `server/src/tracker/engine.js` |
| Routes (`GET …/engine`, `POST …/engine/send`) | `server/src/tracker/api.js` |
| Card | `web/src/tracker/ComplaintEngine.tsx`, `engineView.ts` (wording helpers, the undo time), `.ce` in `web/src/styles.css` |
| Table | `server/migrations/0062_complaint_engine_sends.sql` |
| Tests | `server/test/complaint-engine.test.js`, `web/src/tracker/engineView.test.ts` |
