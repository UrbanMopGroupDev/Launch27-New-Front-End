// /api/tracker/*: the complaints tracker, and /api/adjustments: the Cleaner Adjustment form.
// Open to everyone on the team who is signed in, as Kustomer's were; loading from Kustomer
// is for admins.
import { cleanerTitle } from './service.js';

export function registerTrackerRoutes(r, { tracker, adjustments, needRole, wrap, l27 = null }) {
  const admin = needRole('admin');
  const h = (fn) =>
    wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        // fix: what an admin changes when the cause is outside the portal (e.g. the Sheets API off).
        if (err.status) return res.status(err.status).json({ error: err.message, ...(err.fix ? { fix: err.fix } : {}) });
        throw err;
      }
    });
  const id = (req, name = 'id') => {
    const n = Number(req.params[name]);
    if (!Number.isInteger(n) || n <= 0) throw Object.assign(new Error('Bad id'), { status: 400 });
    return n;
  };
  // Launch27's cleaners, read with the signed-in user's session (cached by the client).
  const teamsFor = (req) => (l27?.teams && req.bearer ? () => l27.teams(req.bearer) : null);
  // A cleaner picked by id: the name stored is Launch27's, never one sent by the browser.
  // Several cleaners come as `cleaners`: [{ id }] for a Launch27 cleaner, [{ name }] for a name
  // typed in that nobody linked yet.
  async function withCleaner(req, body) {
    const picked = Array.isArray(body.cleaners);
    if (body.cleaners !== undefined && body.cleaners !== null && !picked) throw Object.assign(new Error('Cleaner: send a list'), { status: 400 });
    const single = !picked && !(body.cleaner_id === undefined || body.cleaner_id === null || body.cleaner_id === '');
    const needsTeams = single || (picked && body.cleaners.some((c) => c?.id != null && c.id !== ''));
    if (!picked && !single) return body;
    let list = [];
    if (needsTeams) {
      const teams = teamsFor(req);
      if (!teams) throw Object.assign(new Error('Launch27 cleaners are not available right now'), { status: 503 });
      list = await teams();
    }
    const find = (id) => {
      const t = list.find((x) => Number(x.id) === Number(id));
      if (!t) throw Object.assign(new Error('Cleaner: not found in Launch27'), { status: 400 });
      return { id: Number(t.id), name: cleanerTitle(t) };
    };
    if (single) {
      const t = find(body.cleaner_id);
      return { ...body, cleaner_id: t.id, cleaner_name: t.name };
    }
    const { cleaner_id: _id, cleaner_name: _name, ...rest } = body;
    return { ...rest, cleaners: body.cleaners.map((c) => (c?.id != null && c.id !== '' ? find(c.id) : { id: null, name: String(c?.name ?? '') })) };
  }
  const found = (res, value) => (value ? res.json(value) : res.status(404).json({ error: 'Not found' }));

  if (tracker) {
    r.get('/tracker/meta', h(async (req, res) => res.json(await tracker.meta())));
    r.get('/tracker/counts', h(async (req, res) => res.json(await tracker.counts())));
    r.get('/tracker/complaints', h(async (req, res) => res.json(await tracker.list({ view: req.query.view || 'overview', sort: req.query.sort || null, dir: req.query.dir || null, q: req.query.q || '' }))));
    r.post('/tracker/complaints', h(async (req, res) => {
      const out = await tracker.create(req.user, await withCleaner(req, req.body || {}), { bearer: req.bearer });
      res.status(out.existing ? 200 : 201).json(out);
    }));
    r.post('/tracker/complaints/bulk', h(async (req, res) => res.json(await tracker.bulk(req.user, req.body?.ids, await withCleaner(req, req.body?.patch || {})))));
    if (tracker.extras) r.get('/tracker/complaints/:id/decisions', h(async (req, res) => found(res, await tracker.decisions.forRecord(id(req)))));
    if (tracker.extras) r.post('/tracker/complaints/:id/decisions', h(async (req, res) => found(res, await tracker.decisions.log(req.user, id(req), req.body || {}))));
    if (tracker.extras) r.get('/tracker/credits', h(async (req, res) => res.json(await tracker.decisions.credits({ status: req.query.status || null }))));
    if (tracker.extras) r.post('/tracker/credits/:id', h(async (req, res) => found(res, await tracker.decisions.setCredit(req.user, id(req), req.body || {}))));
    if (tracker.extras) r.get('/tracker/complaints/:id/guidance', h(async (req, res) => found(res, await tracker.guidance(id(req)))));
    // The Complaint engine demo (dev and QA): the replies to choose from, and sending one.
    if (tracker.engine?.on) r.get('/tracker/complaints/:id/engine', h(async (req, res) => found(res, await tracker.engine.forRecord(id(req)))));
    if (tracker.engine?.on) r.post('/tracker/complaints/:id/engine/send', h(async (req, res) => found(res, await tracker.engine.send(req.user, id(req), req.body || {}))));
    // Complaint Case v2 (case.js). Registered only when it is on.
    const kase = tracker.kase?.on ? tracker.kase : null;
    if (kase) {
      const n = (v) => (v === undefined || v === '' ? null : Number(v) || null);
      // The booking picker: the client's last 5 completed bookings, or one booking by its number.
      r.get('/tracker/case/bookings', h(async (req, res) => res.json(await kase.bookings({ contactId: n(req.query.contact_id), l27CustomerId: n(req.query.l27_customer_id), conversationId: n(req.query.conversation_id), bookingId: n(req.query.booking_id) }, req.bearer))));
      r.get('/tracker/case/settings', h(async (req, res) => {
        const { roles: _roles, ...s } = await kase.settings();
        res.json({ settings: s, can_edit: req.user.role === 'admin' });
      }));
      r.put('/tracker/case/settings', admin, h(async (req, res) => {
        const { roles: _roles, ...s } = await kase.saveSettings(req.user, req.body || {});
        res.json({ settings: s, can_edit: true });
      }));
      r.post('/tracker/complaints/:id/resolution', h(async (req, res) => {
        try {
          await kase.setResolution(req.user, id(req), req.body || {});
        } catch (err) {
          // The red band: the screen asks "are you sure?" and sends the reason.
          if (err.needs_confirm) return res.status(409).json({ error: err.message, needs_confirm: true, over_by: err.over_by });
          throw err;
        }
        found(res, await tracker.get(id(req)));
      }));
      r.post('/tracker/complaints/:id/escalation', h(async (req, res) => {
        await kase.decide(req.user, id(req), req.body || {});
        found(res, await tracker.get(id(req)));
      }));
      r.post('/tracker/complaints/:id/photos', h(async (req, res) => res.status(201).json({ photos: await kase.addPhotos(req.user, id(req), req.body?.images) })));
      r.get('/tracker/photos/:id', h(async (req, res) => {
        const f = await kase.photoFile(id(req));
        if (!f) return res.status(404).json({ error: 'Not found' });
        res.set({ 'content-type': f.content_type, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' }).send(Buffer.from(f.data));
      }));
      r.delete('/tracker/photos/:id', h(async (req, res) => res.json(await kase.removePhoto(req.user, id(req)))));
      // The credit ledger, for the client profile and the booking page.
      r.get('/tracker/case/credits', h(async (req, res) => res.json(await kase.credits({ l27CustomerId: n(req.query.l27_customer_id), contactId: n(req.query.contact_id) }))));
      r.post('/tracker/case/credits/:id', h(async (req, res) => res.json(await kase.redeemCredit(req.user, id(req), req.body || {}))));
      // "This looks like a client complaint" on a conversation.
      r.get('/tracker/case/flags/:id', h(async (req, res) => res.json({ flag: await kase.flagFor(id(req)) })));
      r.post('/tracker/case/flags/:id/dismiss', h(async (req, res) => res.json(await kase.dismissFlag(req.user, id(req), req.body || {}))));
      r.get('/tracker/case/unlogged', h(async (req, res) => res.json(await kase.unlogged())));
    }
    r.get('/tracker/high-complainers', h(async (req, res) => res.json(await tracker.highComplainers({ include: req.query.include === 'all' ? 'all' : 'high' }))));
    r.get('/tracker/complaints/:id/customer', h(async (req, res) => found(res, await tracker.customerProfile(id(req)))));
    r.get('/tracker/complaints/:id', h(async (req, res) => found(res, await tracker.get(id(req)))));
    r.patch('/tracker/complaints/:id', h(async (req, res) => found(res, await tracker.patch(req.user, id(req), await withCleaner(req, req.body || {}), { bearer: req.bearer }))));
    r.post('/tracker/complaints/:id/comments', h(async (req, res) => res.status(201).json(await tracker.comment(req.user, id(req), req.body?.body))));
    // Delete a complaint made by mistake, and restore it (the person who deleted it, or a lead).
    r.delete('/tracker/complaints/:id', h(async (req, res) => res.json(await tracker.remove(req.user, id(req)))));
    r.post('/tracker/complaints/:id/restore', h(async (req, res) => found(res, await tracker.restore(req.user, id(req)))));
    r.get('/tracker/conversations/:id', h(async (req, res) => res.json({ complaints: await tracker.forConversation(id(req)), positive: await tracker.positiveFor(id(req)) })));
    r.get('/tracker/contacts/:id/complaints', h(async (req, res) => res.json(await tracker.forContact(id(req)))));
    r.get('/tracker/positive-feedback', h(async (req, res) => res.json(await tracker.positiveList())));
    r.post('/tracker/positive-feedback/:id', h(async (req, res) => res.json({ positive: await tracker.positiveSet(req.user, id(req), req.body?.action) })));
    // Match names to records: staff names to logins, cleaner names to Launch27 cleaners.
    r.post('/tracker/link-names', admin, h(async (req, res) => {
      const teams = teamsFor(req);
      res.json(await tracker.linkNames(teams ? await teams() : null));
    }));
    r.get('/tracker/kustomer/load', h(async (req, res) => res.json(tracker.loadStatus())));
    r.post('/tracker/kustomer/load', admin, h(async (req, res) => res.status(202).json(tracker.startLoad(req.user, { days: req.body?.days, teams: teamsFor(req) }))));
  }
  if (adjustments) {
    r.get('/adjustments/meta', h(async (req, res) => res.json(adjustments.meta())));
    r.post('/adjustments', h(async (req, res) => res.status(201).json(await adjustments.submit(req.user, req.body || {}))));
  }
}
