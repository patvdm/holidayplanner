// Runs the Worker's backend (POST /api and the connector's tools) against a real SQLite database,
// standing in for D1, so the SQL itself is exercised. Run with
// `node --test tools/mcp/backend.test.mjs`; the app's unit test task runs it too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/** The few D1 calls the Worker makes, over node:sqlite. D1's `?1` parameters work as they are. */
function fakeD1() {
  const sqlite = new DatabaseSync(':memory:');
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => {
      sqlite.prepare(sql).run(...args);
      return { success: true };
    },
    first: async (column) => {
      const row = sqlite.prepare(sql).get(...args);
      if (!row) return null;
      return column ? row[column] : row;
    },
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => Promise.all(statements.map((s) => s.run())),
  };
}

/** Google, as far as the Worker asks it: one place with hours, and a geocoder that knows Bled. */
function fakeGoogle(calls) {
  return async (address) => {
    const url = String(address);
    calls.push(url);
    if (url.startsWith('https://places.googleapis.com/v1/places/')) {
      return Response.json({
        regularOpeningHours: {
          periods: [
            { open: { day: 1, hour: 9, minute: 0 }, close: { day: 1, hour: 17, minute: 30 } },
            { open: { day: 0, hour: 22, minute: 0 }, close: { day: 1, hour: 2, minute: 0 } },
          ],
        },
      });
    }
    if (url.startsWith('https://maps.googleapis.com/maps/api/geocode/')) {
      return Response.json({
        status: 'OK',
        results: [{
          geometry: { location: { lat: 46.36, lng: 14.09 } },
          formatted_address: 'Bled, Slovenia',
          address_components: [
            { long_name: 'Bled', short_name: 'Bled', types: ['locality'] },
            { long_name: 'Slovenia', short_name: 'SI', types: ['country'] },
          ],
        }],
      });
    }
    throw new Error(`unexpected fetch of ${url}`);
  };
}

function start(extraEnv = {}) {
  const calls = [];
  const sandbox = {
    crypto, console, Response, Request, URL, Headers, Intl, atob, fetch: fakeGoogle(calls),
  };
  vm.createContext(sandbox);
  const source = readFileSync(here('./worker.js'), 'utf8').replace(/^export default /m, 'var __default = ');
  vm.runInContext(`${source}\nglobalThis.encodeHours = encodeHours;`, sandbox);
  const env = { DB: fakeD1(), SHEETS_SECRET: 's3cret', ACCESS_TOKEN: 'tok', GOOGLE_KEY: 'key', ...extraEnv };
  const api = async (body) => {
    const request = new Request('https://worker.test/api', { method: 'POST', body: JSON.stringify({ secret: 's3cret', ...body }) });
    return (await sandbox.__default.fetch(request, env)).json();
  };
  const tool = async (name, args) => {
    const request = new Request('https://worker.test/tok/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const answer = await (await sandbox.__default.fetch(request, env)).json();
    return answer.result.content[0].text;
  };
  return { api, tool, calls, sandbox, env };
}

const row = (id, updatedAt, fields = {}) => ({
  id, createdAt: '1', createdBy: 'u', updatedAt: String(updatedAt), updatedBy: 'u', deleted: 'false', ...fields,
});

test('the password is needed', async () => {
  const { api } = start();
  assert.deepEqual(await api({ secret: 'wrong', action: 'ping' }), { ok: false, error: 'unauthorized' });
  assert.equal((await api({ action: 'ping' })).ok, true);
  assert.equal((await api({ action: 'nonsense' })).error, 'unknown_action');
});

test('a pushed row comes back on a pull, as strings', async () => {
  const { api } = start();
  const pushed = await api({ action: 'push', rows: { Countries: [row('c1', 10, { name: '=1+1', isoCode: 'SI', sortKey: 'V' })] } });
  assert.equal(pushed.accepted, 1);
  assert.deepEqual(pushed.errors, []);
  const pulled = await api({ action: 'pull', since: 0 });
  const [country] = pulled.changes.Countries;
  assert.equal(country.name, '=1+1');
  assert.equal(country.updatedAt, '10');
  assert.equal(typeof country.syncedAt, 'string');
  assert.ok(Number(country.syncedAt) >= pushed.serverTime);
});

test('the newest write wins, and an older one is skipped', async () => {
  const { api } = start();
  await api({ action: 'push', rows: { Spots: [row('s1', 20, { name: 'new' })] } });
  const stale = await api({ action: 'push', rows: { Spots: [row('s1', 20, { name: 'same age' }), row('s1', 5, { name: 'old' })] } });
  assert.equal(stale.accepted, 0);
  assert.deepEqual(stale.skipped, ['s1', 's1']);
  const fresh = await api({ action: 'push', rows: { Spots: [row('s1', 30, { name: 'newest' })] } });
  assert.equal(fresh.accepted, 1);
  assert.equal((await api({ action: 'pull', since: 0 })).changes.Spots[0].name, 'newest');
});

test('a row with only some columns leaves the others as they were', async () => {
  const { api } = start();
  await api({ action: 'push', rows: { Spots: [row('s1', 10, { name: 'Bled Castle', notes: 'go early' })] } });
  await api({ action: 'push', rows: { Spots: [{ id: 's1', updatedAt: '11', updatedBy: 'claude', status: 'VISITED' }] } });
  const [spot] = (await api({ action: 'pull', since: 0 })).changes.Spots;
  assert.equal(spot.name, 'Bled Castle');
  assert.equal(spot.notes, 'go early');
  assert.equal(spot.status, 'VISITED');
  assert.equal(spot.updatedBy, 'claude');
});

test('bad rows and unknown tables are refused one by one', async () => {
  const { api } = start();
  const answer = await api({
    action: 'push',
    rows: { Spots: [row('ok', 1), { id: '', updatedAt: '1' }, { id: 'x', updatedAt: 'soon' }], Nonsense: [row('n', 1)] },
  });
  assert.equal(answer.accepted, 1);
  assert.deepEqual(answer.errors, [
    { table: 'Spots', id: '', error: 'invalid_row' },
    { table: 'Spots', id: 'x', error: 'invalid_row' },
    { table: 'Nonsense', error: 'unknown_table' },
  ]);
});

test('a pull only returns what changed since, and only the tables asked for', async () => {
  const { api } = start();
  await api({ action: 'push', rows: { Countries: [row('c1', 1)], Spots: [row('s1', 1)] } });
  const first = await api({ action: 'pull', since: 0, tables: ['Spots'] });
  assert.deepEqual(Object.keys(first.changes), ['Spots']);
  // The time handed back is early on purpose, so a row being written during a pull is not missed.
  assert.ok(first.serverTime < Date.now());
  const later = await api({ action: 'pull', since: Date.now() + 60_000 });
  assert.deepEqual(later.changes, {});
});

test('a large push is written whole', async () => {
  const { api } = start();
  const many = Array.from({ length: 250 }, (_, n) => row(`s${n}`, 1, { name: `Spot ${n}` }));
  assert.equal((await api({ action: 'push', rows: { Spots: many } })).accepted, 250);
  assert.equal((await api({ action: 'pull', since: 0 })).changes.Spots.length, 250);
});

test('opening hours come in the app\'s form, are kept, and stop at the monthly limit', async () => {
  const { api, calls, tool } = start({ HOURS_MONTHLY_LIMIT: '2' });
  const who = { device: 'phone-1', version: '1.400', user: 'u1' };
  const first = await api({ action: 'hours', placeId: 'place-a', ...who });
  assert.equal(first.ok, true);
  assert.match(first.hours, /^\d{4}-\d{2}-\d{2}\|10900-11730 72200-10200$/);
  assert.equal(first.cached, false);

  const again = await api({ action: 'hours', placeId: 'place-a', ...who });
  assert.equal(again.cached, true);
  assert.equal(again.hours, first.hours);
  assert.equal(calls.length, 1, 'the second answer came from memory');

  assert.equal((await api({ action: 'hours', placeId: 'place-b', ...who })).ok, true);
  assert.deepEqual(await api({ action: 'hours', placeId: 'place-c', ...who }), { ok: false, error: 'hours_limit' });
  assert.equal(calls.length, 2, 'Google is not asked once the limit is reached');

  const report = await tool('usage_report', {});
  assert.match(report, /free 1,000: 3 \(limit 2\)/);
  assert.match(report, /hours 2, hours_cached 1/);
});

test('hours need a Google key on the Worker', async () => {
  const { api } = start({ GOOGLE_KEY: '' });
  assert.deepEqual(await api({ action: 'hours', placeId: 'p' }), { ok: false, error: 'hours_unconfigured' });
});

test('hours are written the way the app reads them', () => {
  const { sandbox } = start();
  assert.equal(sandbox.encodeHours([]), 'none');
  assert.equal(sandbox.encodeHours([{ open: { day: 0, hour: 0, minute: 0 } }]), 'always');
  assert.equal(
    sandbox.encodeHours([{ open: { day: 6, hour: 18 }, close: { day: 0, hour: 24, minute: 0 } }]),
    '61800-70000',
  );
});

test('what a phone counted adds up per day, phone and version', async () => {
  const { api, tool } = start();
  const day = new Date().toISOString().slice(0, 10);
  const who = { device: 'phone-1', version: '1.400', user: 'u1' };
  await api({ action: 'push', rows: { Users: [row('u1', 1, { name: 'Pat' })] } });
  const counts = [{ day, kind: 'autocomplete', count: 12 }, { day, kind: 'details', count: 2 }, { day: 'nonsense', kind: 'x', count: 1 }];
  assert.equal((await api({ action: 'usage', ...who, counts })).recorded, 2);
  await api({ action: 'usage', ...who, counts: [{ day, kind: 'autocomplete', count: 3 }] });
  const report = await tool('usage_report', { month: day.slice(0, 7) });
  assert.match(report, /Total: autocomplete 15, details 2/);
  assert.match(report, /Pat, phone phone-1, app 1\.400: autocomplete 15, details 2/);
});

test('the connector adds a place, and the phones see it', async () => {
  const { api, tool } = start();
  const answer = await tool('add_places', { places: [{ spot: 'Bled Castle', notes: 'go early', link: 'https://instagram.com/p/1' }] });
  assert.equal(answer, 'done: Bled Castle');
  const { changes } = await api({ action: 'pull', since: 0 });
  assert.equal(changes.Countries[0].isoCode, 'SI');
  assert.equal(changes.Cities[0].name, 'Bled');
  assert.equal(changes.Spots[0].parentCityId, changes.Cities[0].id);
  assert.equal(changes.Spots[0].createdBy, 'claude');
  assert.equal(changes.Links.length, 1);
  assert.equal(changes.Links[0].source, 'INSTAGRAM');

  assert.equal(await tool('add_places', { places: [{ spot: 'Bled Castle' }] }), 'exists: Bled Castle');
  assert.match(await tool('list_places', {}), /Slovenia \(SI\)\n {2}Bled: Bled Castle/);

  assert.match(await tool('update_place', { name: 'Bled Castle', status: 'visited' }), /status = VISITED/);
  assert.equal((await api({ action: 'pull', since: 0 })).changes.Spots[0].status, 'VISITED');

  assert.match(await tool('create_route', { city: 'Bled', name: 'Morning', stops: ['Bled Castle'] }), /Created the route Morning/);
  assert.match(await tool('list_plans', {}), /Morning \(Bled\) — 1 stop/);
});

test('a second place in a city goes above the first, and the city stays on top', async () => {
  const { api, tool } = start();
  await tool('add_places', { places: [{ spot: 'Bled Castle', city: 'Bled' }, { spot: 'Vintgar Gorge', city: 'Bled' }] });
  const { changes } = await api({ action: 'pull', since: 0 });
  const [castle, gorge] = ['Bled Castle', 'Vintgar Gorge'].map((n) => changes.Spots.find((s) => s.name === n));
  assert.ok(gorge.sortKey < castle.sortKey);
  assert.equal(changes.Cities.length, 1);
});
