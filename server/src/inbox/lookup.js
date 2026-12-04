// Who is this number or email in Launch27? Used when a message arrives from someone the
// workspace hasn't seen before, and when an agent opens a Launch27 customer or cleaner.
import { normalizeEmail, normalizePhone } from './normalize.js';

const TEAM_TTL = 10 * 60_000;

export function createL27Client({ baseUrl, fetchImpl = fetch }) {
  let teamCache = null;
  const get = async (bearer, path, params = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '')).toString();
    const res = await fetchImpl(`${baseUrl}${path}${qs ? `?${qs}` : ''}`, {
      headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Launch27 ${path} returned ${res.status}`);
    return res.json();
  };

  async function teams(bearer) {
    if (teamCache && teamCache.at > Date.now() - TEAM_TTL) return teamCache.list;
    const list = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const page = await get(bearer, '/v1/staff/teams', { limit: 100, offset });
      list.push(...page);
      if (page.length < 100) break;
    }
    teamCache = { at: Date.now(), list };
    return list;
  }

  // name: the person, else the company; null when Launch27 has neither (the contact then keeps
  // the name it has, or shows their email or number).
  const customerToContact = (c, phones = []) => ({
    name: [c.first_name, c.last_name].map((s) => String(s ?? '').trim()).filter(Boolean).join(' ') || String(c.company_name ?? '').trim() || null,
    roles: ['customer'],
    l27_customer_id: c.id,
    identities: [
      c.email && { kind: 'email', value: c.email },
      c.phone && { kind: 'phone', value: c.phone },
      ...phones.map((p) => ({ kind: 'phone', value: p.phone, label: p.label })),
    ].filter(Boolean),
  });

  const teamToContact = (t) => ({
    name: [t.first_name, t.last_name].filter(Boolean).join(' ') || t.title,
    roles: ['cleaner'],
    l27_team_id: t.id,
    identities: [t.email && { kind: 'email', value: t.email }, t.phone && { kind: 'phone', value: t.phone }].filter(Boolean),
  });

  return {
    // Find the Launch27 cleaner or customer behind an email or phone. Cleaners win:
    // a cleaner who once booked a clean is still a cleaner when they text the ops line.
    async identify(bearer, kind, value) {
      return (await this.match(bearer, kind, value)).contact;
    },
    /**
     * Like identify, and also says when several Launch27 customers share the address or number
     * (ambiguous: their ids) so the inbox can ask an agent instead of guessing.
     */
    async match(bearer, kind, value) {
      const none = { contact: null, ambiguous: null };
      if (!bearer) return none;
      const norm = kind === 'email' ? normalizeEmail : normalizePhone;
      const target = norm(value);
      if (!target) return none;
      try {
        const team = (await teams(bearer)).find((t) => norm(kind === 'email' ? t.email : t.phone) === target);
        if (team) return { contact: teamToContact(team), ambiguous: null };
        const query = kind === 'email' ? target : target.slice(-10);
        const found = await get(bearer, '/v1/staff/customers', { query, limit: 10 });
        const exact = (found || []).filter((c) => norm(kind === 'email' ? c.email : c.phone) === target);
        if (exact.length === 1) return { contact: customerToContact(exact[0]), ambiguous: null };
        if (exact.length > 1) return { contact: null, ambiguous: exact.map((c) => Number(c.id)) };
      } catch {
        // Launch27 being slow or down never blocks a message from landing.
      }
      return none;
    },
    teams,
    /** Every Launch27 customer (active and inactive), for building an identity directory. */
    async allCustomers(bearer, { pageSize = 100, max = 200_000 } = {}) {
      const list = [];
      for (let offset = 0; offset < max; offset += pageSize) {
        const page = await get(bearer, '/v1/staff/customers', { limit: pageSize, offset });
        list.push(...page);
        if (page.length < pageSize) break;
      }
      return list;
    },
    async customer(bearer, id) {
      const [c, phones] = await Promise.all([get(bearer, `/v1/staff/customers/${id}`), get(bearer, `/v1/staff/customers/${id}/phones`).catch(() => [])]);
      return customerToContact(c, phones || []);
    },
    async team(bearer, id) {
      return teamToContact(await get(bearer, `/v1/staff/teams/${id}`));
    },
    // One booking as Launch27 has it (read-only): the complaint case's subtotal and cleaner pay.
    async booking(bearer, id) {
      return get(bearer, `/v1/staff/bookings/${Number(id)}`);
    },
  };
}

// Background Launch27 login (no agent is signed in when the mailbox sync runs): the
// synthetic Launch27 in dev/QA, or the read-only L27_SYNC_EMAIL staff user in production.
// The token is reused for 30 minutes.
export function createSyncBearer({ config, fetchImpl = fetch, ttlMs = 30 * 60_000 }) {
  let cached = null;
  return async function syncBearer() {
    if (cached && cached.at > Date.now() - ttlMs) return cached.bearer;
    const creds = config.l27Mode === 'mock' ? { email: 'inbox-sync@example.com', password: config.mockPassword || 'demo' } : config.l27SyncEmail && config.l27SyncPassword ? { email: config.l27SyncEmail, password: config.l27SyncPassword } : null;
    if (!creds) return null;
    const res = await fetchImpl(`${config.l27BaseUrl}/latest/login`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(creds), signal: AbortSignal.timeout(30_000) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.bearer) throw new Error(`Launch27 login for the inbox sync failed (${res.status})`);
    cached = { bearer: body.bearer, at: Date.now() };
    return cached.bearer;
  };
}
