// /api/admin/kustomer/*: the Kustomer migration page. Open to everyone on the team who is signed
// in (agents, supervisors and admins), whatever their queue access: exported records hold
// customers' messages, so the router's sign-in check still applies. The import routes write
// Kustomer history into the inbox (historical, closed conversations; nothing is sent).
export function registerKustomerRoutes(r, { migration, needRole, wrap }) {
  const team = needRole('agent', 'supervisor', 'admin'); // everyone on the team
  const lead = needRole('supervisor', 'admin'); // the cutover changes what everyone's inbox shows
  const h = (fn) =>
    wrap(async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    });
  const id = (req) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n <= 0) throw Object.assign(new Error('Bad id'), { status: 400 });
    return n;
  };
  r.get('/admin/kustomer', team, h(async (req, res) => res.json(await migration.overview())));
  r.post('/admin/kustomer/test', team, h(async (req, res) => res.json(await migration.testConnection())));
  r.post('/admin/kustomer/message-shape', team, h(async (req, res) => res.json(await migration.messageShape())));
  r.get('/admin/kustomer/scope', team, h(async (req, res) => res.json(await migration.scope())));
  r.post('/admin/kustomer/exports', team, h(async (req, res) => {
    const { kind = 'full', since = null, attachments = true } = req.body || {};
    res.status(201).json(await migration.startExport(req.user, { kind, since, attachments }));
  }));
  r.post('/admin/kustomer/exports/:id/:action', team, h(async (req, res) => res.json(await migration.exportAction(id(req), req.params.action))));
  r.post('/admin/kustomer/dry-runs', team, h(async (req, res) => res.status(201).json(await migration.startDryRun(req.user))));
  r.get('/admin/kustomer/matches', team, h(async (req, res) => res.json(await migration.matches({ match: req.query.match || null, limit: Number(req.query.limit) || 100, offset: Number(req.query.offset) || 0 }))));
  r.get('/admin/kustomer/customers/:kid/conversations', team, h(async (req, res) => res.json(await migration.conversations(String(req.params.kid)))));
  r.get('/admin/kustomer/report.csv', team, h(async (req, res) => {
    const rep = await migration.report();
    res.set('Content-Disposition', `attachment; filename="${rep.filename}"`).type('text/csv').send(rep.csv);
  }));
  r.post('/admin/kustomer/imports', team, h(async (req, res) => res.status(201).json(await migration.startImport(req.user))));
  r.post('/admin/kustomer/imports/:id/:action', team, h(async (req, res) => res.json(await migration.importAction(req.user, id(req), req.params.action))));
  // Pinned notes (onto customer and cleaner profiles): count first, then import; a run can be rolled back.
  r.post('/admin/kustomer/pinned-notes/check', team, h(async (req, res) => res.json(await migration.pinnedNotesCheck())));
  r.post('/admin/kustomer/pinned-notes/import', team, h(async (req, res) => res.status(201).json(await migration.pinnedNotesImport(req.user))));
  r.post('/admin/kustomer/pinned-notes/:id/rollback', team, h(async (req, res) => res.json(await migration.pinnedNotesRollback(req.user, id(req)))));
  // Google review statuses (Kustomer's "Google Review" customer field) onto customers here: check, import, roll back.
  r.post('/admin/kustomer/google-reviews/check', team, h(async (req, res) => res.json(await migration.reviewStatusCheck())));
  r.post('/admin/kustomer/google-reviews/import', team, h(async (req, res) => res.status(201).json(await migration.reviewStatusImport(req.user))));
  r.post('/admin/kustomer/google-reviews/:id/rollback', team, h(async (req, res) => res.json(await migration.reviewStatusRollback(req.user, id(req)))));
  // Saved replies (Kustomer's shortcuts): check, then import (updates the same replies when run again).
  r.post('/admin/kustomer/saved-replies/check', team, h(async (req, res) => res.json(await migration.savedRepliesCheck())));
  r.post('/admin/kustomer/saved-replies/import', team, h(async (req, res) => res.status(201).json(await migration.savedRepliesImport(req.user))));
  // The cutover: anyone can check what it would do; a supervisor or admin applies or undoes it.
  const ids = (v) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);
  // Check and Apply read Kustomer for minutes on a real account, so each answers with its result
  // when that comes quickly and otherwise with 202 { running, job }; the page then watches the job.
  const settled = (res, ok, out) => (out.running ? res.status(202).json(out) : res.status(ok).json(out.result));
  r.post('/admin/kustomer/cutover/check', team, h(async (req, res) => settled(res, 200, await migration.cutoverCheck({ cutoff_at: req.body?.cutoff_at || null, exclude: ids(req.body?.exclude), keep_days: req.body?.keep_days ?? null }))));
  r.get('/admin/kustomer/cutover/job', team, h(async (req, res) => res.json(migration.cutoverJob())));
  r.post('/admin/kustomer/cutover/map', lead, h(async (req, res) => res.json(await migration.cutoverMap(req.user, req.body || {}))));
  r.post('/admin/kustomer/cutover/apply', lead, h(async (req, res) => settled(res, 201, await migration.cutoverApply(req.user, { cutoff_at: req.body?.cutoff_at || null, exclude: ids(req.body?.exclude), keep_days: req.body?.keep_days ?? null, force: req.body?.force === true }))));
  r.post('/admin/kustomer/cutover/:id/undo', lead, h(async (req, res) => res.json(await migration.cutoverUndo(req.user, id(req)))));
  r.post('/admin/kustomer/purge', team, h(async (req, res) => res.json(await migration.purge())));
}
