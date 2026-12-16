// Reading Kustomer for the migration through the complaint engine's read-only client (it
// already retries 429s and 5xx with backoff), paced to a request rate so the export never
// competes with day-to-day Kustomer use. GET requests, plus Kustomer's customer search (a POST
// that only reads; the client refuses any other POST).

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;
const PAGE = { page: 1, pageSize: 100 };

export function createKustomerSource(client, { rpm = 300, sleep = sleepMs, now = () => Date.now(), maxPages = 2000 } = {}) {
  const gap = Math.max(0, Math.floor(60_000 / Math.max(1, rpm)));
  let nextAt = 0;
  let requests = 0;

  async function pace() {
    const wait = nextAt - now();
    if (wait > 0) await sleep(wait);
    nextAt = Math.max(now(), nextAt) + gap;
    requests++;
  }
  async function get(pathOrLink, query) {
    await pace();
    return client.get(pathOrLink, query);
  }
  async function search(pathOrLink, body, query) {
    if (typeof client.search !== 'function') throw Object.assign(new Error('This Kustomer connection cannot search'), { status: 501 });
    await pace();
    return client.search(pathOrLink, body, query);
  }

  /** Every record of a JSON:API list, following links.next. */
  async function all(path, query = PAGE) {
    const out = [];
    let body = await get(path, query);
    for (let page = 1; page <= maxPages; page++) {
      const data = Array.isArray(body?.data) ? body.data : [];
      out.push(...data);
      const next = body?.links?.next;
      if (!next || !data.length) break;
      body = await get(next);
    }
    return out;
  }

  async function check(name, fn) {
    try {
      return { result: await fn(), row: { name, ok: true } };
    } catch (err) {
      const denied = err.status === 401 || err.status === 403;
      return { result: null, row: { name, ok: false, status: err.status || null, error: String(err.message).slice(0, 300), hint: denied ? 'The API key is missing a read role for this (see docs/kustomer-migration.md).' : null } };
    }
  }

  return {
    requests: () => requests,
    /** One page of the customer list; pass the previous page's next link to continue. */
    async customersPage(link) {
      const body = link ? await get(link) : await get('/v1/customers', PAGE);
      return { records: Array.isArray(body?.data) ? body.data : [], next: body?.links?.next || null, meta: body?.meta || null };
    },
    customer: async (id) => (await get(`/v1/customers/${enc(id)}`))?.data || null,
    conversations: (customerId) => all(`/v1/customers/${enc(customerId)}/conversations`),
    messages: (conversationId) => all(`/v1/conversations/${enc(conversationId)}/messages`),
    notes: (conversationId) => all(`/v1/conversations/${enc(conversationId)}/notes`),
    // One message asked for by itself, the whole answer (the message-shape check reads its fields).
    messageBody: (id) => get(`/v1/messages/${enc(id)}`),
    attachment: async (id) => (await get(`/v1/attachments/${enc(id)}`))?.data || null,
    // For the cutover: who Kustomer's user ids and queue ids are (names, and users' emails).
    // One conversation as it is now: the cutover asks again for each one it would keep open.
    conversation: async (id) => (await get(`/v1/conversations/${enc(id)}`))?.data || null,
    users: () => all('/v1/users'),
    queues: () => all('/v1/routing/queues'),
    // Saved replies (Kustomer's shortcuts), for the Saved replies step (saved-replies.js).
    shortcuts: () => all('/v1/shortcuts'),
    /**
     * Every customer a Kustomer customer search finds (whole records), following links.next with
     * the same criteria. criteria: { and: [...], or: [...] } as Kustomer's saved searches hold it.
     */
    async searchCustomers(criteria) {
      const body = { queryContext: 'customer', sort: [{ customer_created_at: 'asc' }], timeZone: 'America/Toronto', ...criteria };
      const out = [];
      let page = await search('/v1/customers/search', body, PAGE);
      const total = page?.meta?.total ?? page?.meta?.totalCount ?? null;
      for (let n = 1; n <= maxPages; n++) {
        const data = Array.isArray(page?.data) ? page.data : [];
        out.push(...data);
        const next = page?.links?.next;
        if (!next || !data.length) break;
        page = await search(next, body);
      }
      return { records: out, total };
    },

    /**
     * Which endpoints the export uses this key can read, tried on the first customer that has
     * a conversation. Each is reported as ok, or with the reason (a 403 means a missing role).
     */
    async testConnection() {
      const rows = [];
      const list = await check('List customers', async () => {
        const body = await get('/v1/customers', { page: 1, pageSize: 25 });
        return { records: body?.data || [], meta: body?.meta || null, next: body?.links?.next || null };
      });
      rows.push(list.row);
      let conv = null;
      let convRow = null;
      for (const c of (list.result?.records || []).slice(0, 25)) {
        const r = await check('Customer conversations', () => get(`/v1/customers/${enc(c.id)}/conversations`, { page: 1, pageSize: 5 }).then((b) => b?.data || []));
        convRow = r.row;
        if (!r.result) break; // refused: no point trying more customers
        if (r.result.length) {
          conv = r.result[0];
          break;
        }
      }
      if (convRow) rows.push(convRow);
      if (conv) {
        const msgs = await check('Conversation messages', () => get(`/v1/conversations/${enc(conv.id)}/messages`, { page: 1, pageSize: 25 }).then((b) => b?.data || []));
        rows.push(msgs.row);
        rows.push((await check('Conversation notes', () => get(`/v1/conversations/${enc(conv.id)}/notes`, { page: 1, pageSize: 5 }))).row);
        const att = (msgs.result || []).flatMap((m) => m.relationships?.attachments?.data || [])[0];
        if (att) rows.push((await check('Attachment details', () => get(`/v1/attachments/${enc(att.id)}`))).row);
      }
      // Only the cutover needs these two (to name each open conversation's owner and queue);
      // without them the owners and queues are picked by hand on the page.
      for (const [name, path] of [['List users (cutover: who owns each open conversation)', '/v1/users'], ['List queues (cutover: which queue each open conversation is in)', '/v1/routing/queues']]) {
        const r = await check(name, () => get(path, { page: 1, pageSize: 5 }));
        rows.push({ ...r.row, optional: true, hint: r.row.ok ? null : 'Not needed for the export. Without it, owners and queues are picked by hand at the cutover.' });
      }
      // Only the Saved replies step needs this (Kustomer's shortcuts).
      {
        const r = await check('List shortcuts (saved replies)', () => get('/v1/shortcuts', { page: 1, pageSize: 5 }));
        rows.push({ ...r.row, optional: true, hint: r.row.ok ? null : 'Needed only to bring over saved replies. A 403 means the key is missing the shortcut read role.' });
      }
      // Only the Google review statuses step needs this (Kustomer's customer search).
      {
        const r = await check('Search customers (Google review statuses)', () => search('/v1/customers/search', { queryContext: 'customer', and: [{ customer_custom_googleReviewStr: { equals: 'Received Already' } }] }, { page: 1, pageSize: 1 }));
        rows.push({ ...r.row, optional: true, hint: r.row.ok ? null : 'Needed only to bring over Google review statuses. A 403 means the key is missing the search role.' });
      }
      const meta = list.result?.meta || {};
      return {
        ok: rows.every((r) => r.ok || r.optional),
        checks: rows,
        sample: { customers_on_first_page: list.result?.records?.length ?? 0, more_pages: !!list.result?.next, total_reported: meta.totalCount ?? meta.total ?? null },
      };
    },
  };
}
