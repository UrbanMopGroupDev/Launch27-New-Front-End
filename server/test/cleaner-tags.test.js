// A cleaner's tags changed from their profile (docs/cleaner-tags.md): the checks, the save through
// the planner against the test Launch27, and what happens when Launch27 refuses.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { applyTagChange, checkTagChange, sameTags, tagList } from '../src/schedule/cleaner-tags.js';
import { createSchedule } from '../src/schedule/service.js';
import { createWriteLog } from '../src/writes.js';
import { createMockLaunch27 } from '../src/mock/launch27.js';
import { openDb } from '../src/db/index.js';
import { loadConfig } from '../src/config.js';

const quiet = { info() {}, warn() {}, error() {} };
const NOW = Date.parse('2026-11-02T14:00:00Z');
const BEARER = 'mock-bearer';

async function planner({ allowWrites = true, intercept = null } = {}) {
  const mock = createMockLaunch27({ now: () => NOW });
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    if (['POST', 'DELETE'].includes(init.method) && /\/tags/.test(String(url))) sent.push([init.method, new URL(url).pathname, init.body && JSON.parse(init.body)]);
    return (intercept && (await intercept(String(url), init))) || mock(url, init);
  };
  const db = await openDb();
  const config = { ...loadConfig({ APP_ENV: 'development', L27_MODE: 'mock', MOCK_PASSWORD: 'demo' }), allowWrites };
  const writes = createWriteLog({ db });
  return { s: createSchedule({ db, config, fetchImpl, log: quiet, now: () => NOW, writes }), writes, sent };
}
const named = (list, name) => list.find((t) => t.name === name).id;

describe('cleaner tags: checks', () => {
  test('a change needs valid tags, each on one side only', () => {
    assert.deepEqual(checkTagChange({ add: [3, '3'], remove: [4] }), { add: [3], remove: [4] });
    assert.throws(() => checkTagChange({}), /which tags/);
    assert.throws(() => checkTagChange({ add: ['x'] }), /isn't valid/);
    assert.throws(() => checkTagChange({ add: 3 }), /as a list/);
    assert.throws(() => checkTagChange({ add: [1], remove: [1] }), /both added and removed/);
  });
  test('the change is applied to the tags as they are now', () => {
    const [a, b, c] = tagList([{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }]);
    const out = applyTagChange([a, b], [a, b, c], { add: [2, 3], remove: [1, 9] });
    assert.deepEqual(out, { tags: [b, c], added: [c], removed: [a] });
    assert.throws(() => applyTagChange([a], [a], { add: [7], remove: [] }), (e) => e.status === 409);
    assert.ok(sameTags([a, b], [b, a]) && !sameTags([a], [a, b]));
  });
});

describe('cleaner tags: saved through the planner', () => {
  test('the other tags stay, and the planner uses the new rules and pairs at once', async () => {
    const { s, writes, sent } = await planner();
    await s.sync();
    const { cleaners, pairs } = await s.cleaners();
    assert.equal(pairs.pairs.length, 1, 'Avery and Quinn');
    const avery = cleaners.find((c) => c.tags.includes('Do not pair with Quinn'));
    const { tags, all } = await s.cleanerTags(avery.id, BEARER);
    const out = await s.saveCleanerTags(avery.id, { add: [named(all, 'Pet allergy')], remove: [named(tags, 'Do not pair with Quinn')] }, BEARER, 'ops@example.com');
    const want = [...avery.tags.filter((t) => t !== 'Do not pair with Quinn'), 'Pet allergy'];
    assert.deepEqual(out.tags.map((t) => t.name), want);
    assert.deepEqual((await s.cleanerTags(avery.id, BEARER)).tags.map((t) => t.name), want, 'Launch27 holds them');
    const after = await s.cleaners();
    const now = after.cleaners.find((c) => c.id === avery.id);
    assert.deepEqual(now.tags, want);
    assert.equal(now.rules.avoids.pets, 'Pet allergy');
    assert.equal(after.pairs.pairs.length, 0);
    const path = `/v1/staff/teams/${avery.id}/tags`;
    assert.deepEqual(sent, [['POST', path, { id: named(all, 'Pet allergy') }], ['DELETE', `${path}/${named(tags, 'Do not pair with Quinn')}`, undefined]], 'one request per tag, as Launch27 sends them');
    const row = (await writes.list()).rows[0];
    assert.deepEqual([row.outcome, row.source], ['done', 'cleaner tags']);
  });

  test('nothing to change sends nothing', async () => {
    const { s, sent } = await planner();
    const { tags } = await s.cleanerTags(9000, BEARER);
    await s.saveCleanerTags(9000, { add: [tags[0].id], remove: [] }, BEARER);
    assert.deepEqual(sent, []);
  });

  test("tags that can't be read are never taken as none: nothing is sent", async () => {
    const { s, sent } = await planner({ intercept: (url, init) => (/teams\/9000\/tags$/.test(url) && init.method !== 'POST' ? new Response('{"oops":1}', { status: 200 }) : null) });
    await assert.rejects(() => s.saveCleanerTags(9000, { add: [701], remove: [] }, BEARER), (e) => e.status === 502 && /Couldn't read/.test(e.message));
    assert.deepEqual(sent, []);
  });

  test('a save Launch27 accepts but does not keep is reported', async () => {
    const { s } = await planner({ intercept: (url, init) => (init.method === 'DELETE' ? new Response('[]', { status: 200 }) : null) });
    const { tags } = await s.cleanerTags(9000, BEARER);
    const out = await s.saveCleanerTags(9000, { add: [], remove: [tags[0].id] }, BEARER);
    assert.match(out.error, /doesn't hold exactly what was asked/);
    assert.deepEqual([out.tags.length, out.removed], [tags.length, []]);
  });

  test('when Launch27 refuses part of it, what did change is returned and the planner follows Launch27', async () => {
    const { s, writes } = await planner({ intercept: (url, init) => (init.method === 'DELETE' ? new Response('{"error":"no"}', { status: 422 }) : null) });
    await s.sync();
    const { tags, all } = await s.cleanerTags(9000, BEARER);
    const out = await s.saveCleanerTags(9000, { add: [named(all, 'Afraid of dogs')], remove: [tags[0].id] }, BEARER).catch((e) => e);
    assert.match(out.error, /refused the change \(422\).*Tags in Launch27 now:/);
    assert.deepEqual([out.added.map((t) => t.name), out.removed], [['Afraid of dogs'], []]);
    assert.ok((await s.cleaners()).cleaners.find((c) => c.id === 9000).rules.afraidOfDogs);
    assert.deepEqual((await writes.list()).rows.map((r) => r.outcome), ['refused', 'done']);
  });

  test('service categories are not shown as tags', () => {
    assert.deepEqual(tagList([{ id: 1, name: 'Vehicle', type: 'regular' }, { id: 2, name: 'Commercial', type: 'service_category' }]), [{ id: 1, name: 'Vehicle' }]);
  });

  test('with Launch27 writes off nothing is sent, and the attempt is logged as blocked', async () => {
    const { s, writes, sent } = await planner({ allowWrites: false });
    const { tags } = await s.cleanerTags(9000, BEARER);
    await assert.rejects(() => s.saveCleanerTags(9000, { add: [], remove: [tags[0].id] }, BEARER), (e) => e.status === 403);
    assert.deepEqual(sent, []);
    assert.equal((await writes.list()).rows[0].outcome, 'blocked');
  });
});
