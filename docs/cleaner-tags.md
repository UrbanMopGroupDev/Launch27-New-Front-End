# Cleaner tags: edit them from the profile

**Edit tags** on a cleaner's page (Operations › Teams › the cleaner) shows their tags as Launch27
has them right now. Remove one with ×, find one to add, then **Save tags**. Nothing is sent before that.

- **Who:** anyone signed in. The save uses the person's own Launch27 login, so Launch27 still decides
  whether they may change it.
- **Which cleaners:** those in the planner's list (active in Launch27).
- **Which tags:** the ones already in Launch27. New tags are made in Launch27, under Tags.

## How it is saved

`PUT /api/schedule/cleaner/:id/tags` `{ add: [ids], remove: [ids] }`. The server reads the cleaner's
tags from Launch27, applies only what was added or removed (so two people editing at once don't undo
each other's work), and reads them back. If only part of it went through, the person is told and shown
what Launch27 holds.
If the tags can't be read, nothing is sent.

The planner uses the new tags at once: pet and smoking rules, "Do not pair with …", and the rest.
Each save is in the Launch27 write log, and the audit log keeps who changed what, with the tags before.
The `/l27` pass-through refuses tag writes: only this screen changes them. With Launch27 writes off
(`L27_ALLOW_WRITES`), nothing is sent.

## The Launch27 requests

One per tag, as Launch27's own team page sends them (`TeamTag` and the `suiTags` directive in its admin
app's code, read on 2026-12-22). Both answer with the cleaner's tags.

| Change | Request |
| --- | --- |
| Add a tag | `POST /v1/staff/teams/:id/tags` `{ "id": <tag id> }` |
| Remove a tag | `DELETE /v1/staff/teams/:id/tags/:tag_id` |

Each request touches one tag, so the others can't be cleared by a save. Tags are added before others
are removed. Service categories come in the same list (`type: service_category`) and are left out.

**Built from Launch27's own code, not yet tried on the live Launch27:** the first live save is the first
live test, and the read-back says plainly if Launch27 holds something else.
