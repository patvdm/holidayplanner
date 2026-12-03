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

/**
 * Google, as far as the Worker asks it: one place with hours, a geocoder that knows Bled, and a
 * place search that finds anything in Bled but nothing called Nowhere.
 */
function fakeGoogle(calls) {
  return async (address, init = {}) => {
    const url = String(address);
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [googleSigning.jwk] });
    calls.push(url);
    if (url === 'https://places.googleapis.com/v1/places:searchText') {
      const { textQuery } = JSON.parse(init.body);
      if (textQuery.includes('Nowhere')) return Response.json({});
      return Response.json({
        places: [{
          id: `id-${textQuery.split(',')[0].replace(/\W+/g, '-')}`,
          location: { latitude: 46.37, longitude: 14.1 },
          formattedAddress: `${textQuery}, Slovenia`,
          addressComponents: [
            { longText: 'Bled', shortText: 'Bled', types: ['locality'] },
            { longText: 'Slovenia', shortText: 'SI', types: ['country'] },
          ],
        }],
      });
    }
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

/** A key pair standing in for Google's, so the tests can sign in as whoever they like. */
const googleSigning = await (async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  );
  return { privateKey: pair.privateKey, jwk: { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'test-key', alg: 'RS256' } };
})();

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const base64Url = (bytes) => Buffer.from(bytes).toString('base64url');

/** An ID token as Google would hand the app, for the given person. */
async function idToken(person, overrides = {}) {
  const claims = {
    iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600,
    sub: `sub-${person.email}`, email: person.email, email_verified: true, name: person.name, ...overrides,
  };
  const signed = `${base64Url(JSON.stringify({ alg: 'RS256', kid: 'test-key' }))}.${base64Url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', googleSigning.privateKey, new TextEncoder().encode(signed));
  return `${signed}.${base64Url(new Uint8Array(signature))}`;
}

function start(extraEnv = {}) {
  const calls = [];
  const sandbox = {
    crypto, console, Response, Request, URL, Headers, Intl, atob, TextEncoder, TextDecoder, fetch: fakeGoogle(calls),
  };
  vm.createContext(sandbox);
  const source = readFileSync(here('./worker.js'), 'utf8').replace(/^export default /m, 'var __default = ');
  vm.runInContext(`${source}\nglobalThis.encodeHours = encodeHours;`, sandbox);
  const env = {
    DB: fakeD1(), SHEETS_SECRET: 's3cret', ACCESS_TOKEN: 'tok', GOOGLE_KEY: 'key', GOOGLE_CLIENT_ID: CLIENT_ID,
    OWNER_EMAILS: 'pat@example.com, wife@example.com', ...extraEnv,
  };
  /** A call exactly as given, with no password added. */
  const raw = async (body) => {
    const request = new Request('https://worker.test/api', { method: 'POST', body: JSON.stringify(body) });
    return (await sandbox.__default.fetch(request, env)).json();
  };
  const api = (body) => raw({ secret: 's3cret', ...body });
  /** Signs someone in and hands back a way to call the backend as them. */
  const signIn = async (person, extra = {}) => {
    const answer = await raw({ action: 'signin', idToken: await idToken(person), device: 'phone', ...extra });
    assert.equal(answer.ok, true, JSON.stringify(answer));
    const as = (body) => raw({ session: answer.session, ...body });
    return Object.assign(as, { answer, userId: answer.account.userId, circleId: answer.circles[0].id });
  };
  const page = async (path) => {
    const response = await sandbox.__default.fetch(new Request(`https://worker.test${path}`), env);
    return { status: response.status, html: await response.text() };
  };
  const tool = async (name, args) => {
    const request = new Request('https://worker.test/tok/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const answer = await (await sandbox.__default.fetch(request, env)).json();
    return answer.result.content[0].text;
  };
  return { api, raw, signIn, page, tool, calls, sandbox, env };
}

const PAT = { email: 'pat@example.com', name: 'Pat vd Merwe' };
const ANNA = { email: 'anna@example.com', name: 'Anna Novak' };
const BEN = { email: 'ben@example.com', name: 'Ben <b>Bold</b>' };

const row = (id, updatedAt, fields = {}) => ({
  id, createdAt: '1', createdBy: 'u', updatedAt: String(updatedAt), updatedBy: 'u', deleted: 'false', ...fields,
});

test('the password is needed', async () => {
  const { api } = start();
  assert.deepEqual(await api({ secret: 'wrong', action: 'ping' }), { ok: false, error: 'unauthorized' });
  assert.equal((await api({ action: 'ping' })).ok, true);
  assert.equal((await api({ action: 'nonsense' })).error, 'unknown_action');
  // With no password set, as now, nothing gets in without a session, not even an empty password.
  const closed = start({ SHEETS_SECRET: '' });
  assert.equal((await closed.api({ action: 'pull', since: 0 })).error, 'unauthorized');
  assert.equal((await closed.raw({ secret: '', action: 'pull', since: 0 })).error, 'unauthorized');
  assert.match(await closed.tool('list_places', {}), /Nothing saved yet/);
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
  // Found on Google Maps, so the spot carries the place itself and a link pinned to it.
  assert.equal(changes.Spots[0].googlePlaceId, 'id-Bled-Castle');
  assert.equal(changes.Spots[0].lat, '46.37');
  assert.equal(
    changes.Spots[0].mapsUrl,
    'https://www.google.com/maps/search/?api=1&query=46.37%2C14.1&query_place_id=id-Bled-Castle',
  );
  assert.equal(changes.Links.length, 1);
  assert.equal(changes.Links[0].source, 'INSTAGRAM');

  assert.equal(await tool('add_places', { places: [{ spot: 'Bled Castle' }] }), 'exists: Bled Castle');
  assert.match(await tool('list_places', {}), /Slovenia \(SI\)\n {2}Bled: Bled Castle/);

  assert.match(await tool('update_place', { name: 'Bled Castle', status: 'visited' }), /status = VISITED/);
  assert.equal((await api({ action: 'pull', since: 0 })).changes.Spots[0].status, 'VISITED');

  assert.match(await tool('create_route', { city: 'Bled', name: 'Morning', stops: ['Bled Castle'] }), /Created the route Morning/);
  assert.match(await tool('list_plans', {}), /Morning \(Bled\) — 1 stop/);
});

test('a place Google Maps cannot find is not added, and lookups stop at the monthly limit', async () => {
  const { api, tool, calls } = start({ PLACES_MONTHLY_LIMIT: '2' });
  assert.equal(
    await tool('add_places', { places: [{ spot: 'Nowhere Inn' }] }),
    'failed: Google Maps has no place for "Nowhere Inn": Nowhere Inn',
  );
  assert.equal((await api({ action: 'pull', since: 0 })).changes.Spots, undefined);

  assert.equal(await tool('add_places', { places: [{ spot: 'Bled Castle' }] }), 'done: Bled Castle');
  const searches = () => calls.filter((u) => u.endsWith(':searchText')).length;
  assert.equal(searches(), 2);
  assert.match(await tool('add_places', { places: [{ spot: 'Vintgar Gorge' }] }), /lookups are used up/);
  assert.equal(searches(), 2, 'Google is not asked once the limit is reached');
  assert.match(await tool('usage_report', {}), /free 5,000: 3 \(limit 2\)/);
});

test('a second place in a city goes above the first, and the city stays on top', async () => {
  const { api, tool } = start();
  await tool('add_places', { places: [{ spot: 'Bled Castle', city: 'Bled' }, { spot: 'Vintgar Gorge', city: 'Bled' }] });
  const { changes } = await api({ action: 'pull', since: 0 });
  const [castle, gorge] = ['Bled Castle', 'Vintgar Gorge'].map((n) => changes.Spots.find((s) => s.name === n));
  assert.ok(gorge.sortKey < castle.sortKey);
  assert.equal(changes.Cities.length, 1);
});

// ---------------------------------------------------------------------------------------------
// Signing in and circles
// ---------------------------------------------------------------------------------------------

test('only a token Google signed for this app signs anyone in', async () => {
  const { raw } = start();
  const refused = { ok: false, error: 'bad_token' };
  assert.deepEqual(await raw({ action: 'signin', idToken: 'nonsense' }), refused);
  assert.deepEqual(await raw({ action: 'signin', idToken: await idToken(ANNA, { aud: 'another-app' }) }), refused);
  assert.deepEqual(await raw({ action: 'signin', idToken: await idToken(ANNA, { exp: 1 }) }), refused);
  assert.deepEqual(await raw({ action: 'signin', idToken: await idToken(ANNA, { iss: 'https://evil.example' }) }), refused);
  const forged = (await idToken(ANNA)).replace(/\.[^.]+$/, '.AAAA');
  assert.deepEqual(await raw({ action: 'signin', idToken: forged }), refused);
  assert.deepEqual(await raw({ action: 'pull', since: 0, session: 'made-up' }), { ok: false, error: 'unauthorized' });
  assert.deepEqual(await raw({ action: 'pull', since: 0 }), { ok: false, error: 'unauthorized' });

  const unset = start({ GOOGLE_CLIENT_ID: '' });
  assert.equal((await unset.raw({ action: 'signin', idToken: await idToken(ANNA) })).error, 'signin_unconfigured');
});

test('someone new gets a circle of their own and sees nobody else\'s plans', async () => {
  const { api, signIn } = start();
  await api({ action: 'push', rows: { Spots: [row('home-spot', 1, { name: 'Ours' })] } });

  const anna = await signIn(ANNA);
  assert.equal(anna.answer.account.name, 'Anna Novak');
  assert.deepEqual(anna.answer.circles.map((c) => c.name), ["Anna's places"]);
  assert.deepEqual(anna.answer.circles[0].members, [{ userId: anna.userId, name: 'Anna Novak', me: true }]);

  const first = await anna({ action: 'pull', since: 0 });
  assert.equal(first.changes.Spots, undefined, 'the home circle is not hers to see');
  assert.deepEqual(first.changes.Users.map((u) => u.name), ['Anna Novak']);
  assert.deepEqual(first.circles.map((c) => c.id), [anna.circleId]);

  const pushed = await anna({
    action: 'push',
    rows: { Spots: [row('a1', 5, { name: 'Hers', circleId: anna.circleId }), row('a2', 5, { name: 'Nowhere' }), row('a3', 5, { circleId: 'home' })] },
  });
  assert.equal(pushed.accepted, 1);
  assert.deepEqual(pushed.errors, [
    { table: 'Spots', id: 'a2', error: 'no_circle' },
    { table: 'Spots', id: 'a3', error: 'forbidden' },
  ]);
  const [hers] = (await anna({ action: 'pull', since: 0 })).changes.Spots;
  assert.equal(hers.name, 'Hers');
  assert.equal(hers.circleId, anna.circleId);

  // Nor can she touch a row of the home circle by its id, or be seen from the shared password.
  const poke = await anna({ action: 'push', rows: { Spots: [row('home-spot', 99, { name: 'Mine now', circleId: anna.circleId })] } });
  assert.deepEqual(poke.errors, [{ table: 'Spots', id: 'home-spot', error: 'forbidden' }]);
  const shared = await api({ action: 'pull', since: 0 });
  assert.deepEqual(shared.changes.Spots.map((s) => s.name), ['Ours']);
  const back = await api({ action: 'push', rows: { Spots: [row('a1', 99, { name: 'Taken' })] } });
  assert.deepEqual(back.errors, [{ table: 'Spots', id: 'a1', error: 'forbidden' }]);
});

test('an owner signs in to everything saved before, as the person they already were', async () => {
  const { api, signIn } = start();
  await api({ action: 'push', rows: { Users: [row('old-pat', 1, { name: 'Pat' })], Spots: [row('s1', 1, { name: 'Ours', createdBy: 'old-pat' })] } });
  const pat = await signIn(PAT, { userRowId: 'old-pat' });
  assert.equal(pat.userId, 'old-pat');
  assert.deepEqual(pat.answer.circles.map((c) => c.id), ['home']);
  const pulled = await pat({ action: 'pull', since: 0 });
  assert.equal(pulled.changes.Spots[0].circleId, 'home');
  assert.deepEqual(pulled.changes.Users.map((u) => u.name), ['Pat']);

  // Signing in again, on another phone, is the same person; and the person cannot be claimed twice.
  assert.equal((await signIn(PAT)).userId, 'old-pat');
  const wife = await signIn({ email: 'wife@example.com', name: 'Wife' }, { userRowId: 'old-pat' });
  assert.notEqual(wife.userId, 'old-pat');
  assert.deepEqual(wife.answer.circles[0].members.map((m) => m.name), ['Pat vd Merwe', 'Wife']);
  // Someone who is not an owner cannot name an earlier person at all.
  assert.notEqual((await signIn(ANNA, { userRowId: 'old-pat' })).userId, 'old-pat');
});

test('an invitation brings the whole circle, old rows and names included', async () => {
  const { signIn, page } = start();
  const anna = await signIn(ANNA);
  await anna({ action: 'push', rows: { Spots: [row('a1', 5, { name: 'Bled Castle', circleId: anna.circleId })] } });
  await anna({ action: 'renameCircle', circleId: anna.circleId, name: 'Slovenia <crew>' });

  const ben = await signIn(BEN);
  const before = await ben({ action: 'pull', since: 0 });
  assert.equal(before.changes.Spots, undefined);
  // Ben's phone is up to date as of now; what follows must reach it although the rows are older.
  const since = Date.now();

  const invite = await anna({ action: 'invite', circleId: anna.circleId });
  assert.match(invite.code, /^[A-Z2-9]{8}$/);
  assert.equal(invite.link, `https://worker.test/join/${invite.code}`);
  const landing = await page(`/join/${invite.code}`);
  assert.equal(landing.status, 200);
  assert.ok(landing.html.includes('Slovenia &#60;crew&#62;'), 'the circle name is escaped');
  assert.ok(landing.html.includes(`holidayplanner://join/${invite.code}`));
  assert.equal((await page('/join/NOSUCHCODE')).status, 404);

  assert.equal((await ben({ action: 'join', code: 'WRONGCODE' })).error, 'bad_invite');
  const joined = await ben({ action: 'join', code: invite.code.toLowerCase() });
  assert.equal(joined.circleId, anna.circleId);
  assert.deepEqual(joined.circles.map((c) => c.name), ["Ben's places", 'Slovenia <crew>']);

  const after = await ben({ action: 'pull', since });
  assert.deepEqual(after.changes.Spots.map((s) => s.name), ['Bled Castle']);
  assert.ok(after.changes.Users.some((u) => u.name === 'Anna Novak'));

  // Anna's phone learns Ben's name on its next ordinary sync, and both can now write there.
  const annaNext = await anna({ action: 'pull', since });
  assert.ok(annaNext.changes.Users.some((u) => u.id === ben.userId));
  assert.deepEqual(annaNext.circles[0].members.map((m) => m.name), ['Anna Novak', 'Ben <b>Bold</b>']);
  const edit = await ben({ action: 'push', rows: { Spots: [{ id: 'a1', updatedAt: '9', updatedBy: ben.userId, status: 'VISITED' }] } });
  assert.equal(edit.accepted, 1);
  assert.equal((await anna({ action: 'pull', since: 0 })).changes.Spots[0].status, 'VISITED');
});

test('a row moves between two circles of the same person, and only then', async () => {
  const { signIn } = start();
  const anna = await signIn(ANNA);
  const made = await anna({ action: 'createCircle', name: 'Family' });
  assert.deepEqual(made.circles.map((c) => c.name), ["Anna's places", 'Family']);
  await anna({ action: 'push', rows: { Spots: [row('a1', 5, { name: 'Lake', circleId: anna.circleId })] } });
  const moved = await anna({ action: 'push', rows: { Spots: [{ id: 'a1', updatedAt: '6', circleId: made.circleId }] } });
  assert.equal(moved.accepted, 1);
  const [spot] = (await anna({ action: 'pull', since: 0 })).changes.Spots;
  assert.equal(spot.circleId, made.circleId);
  assert.equal(spot.name, 'Lake');

  const ben = await signIn(BEN);
  const steal = await ben({ action: 'push', rows: { Spots: [{ id: 'a1', updatedAt: '7', circleId: ben.circleId }] } });
  assert.deepEqual(steal.errors, [{ table: 'Spots', id: 'a1', error: 'forbidden' }]);
});

test('people change only their own name', async () => {
  const { signIn } = start();
  const anna = await signIn(ANNA);
  const ben = await signIn(BEN);
  const later = String(Date.now() + 1000);
  const own = await anna({ action: 'push', rows: { Users: [{ id: anna.userId, updatedAt: later, name: 'Anna N.' }] } });
  assert.equal(own.accepted, 1);
  const other = await anna({ action: 'push', rows: { Users: [{ id: ben.userId, updatedAt: later, name: 'Fool' }] } });
  assert.deepEqual(other.errors, [{ table: 'Users', id: ben.userId, error: 'forbidden' }]);
});

test('leaving a circle takes its rows out of reach, but not the last circle', async () => {
  const { signIn } = start();
  const anna = await signIn(ANNA);
  const ben = await signIn(BEN);
  const invite = await anna({ action: 'invite', circleId: anna.circleId });
  await ben({ action: 'join', code: invite.code });
  await anna({ action: 'push', rows: { Spots: [row('a1', 5, { name: 'Lake', circleId: anna.circleId })] } });

  assert.equal((await ben({ action: 'leaveCircle', circleId: 'not-his' })).error, 'forbidden');
  const left = await ben({ action: 'leaveCircle', circleId: anna.circleId });
  assert.deepEqual(left.circles.map((c) => c.name), ["Ben's places"]);
  const pulled = await ben({ action: 'pull', since: 0 });
  assert.equal(pulled.changes.Spots, undefined);
  assert.deepEqual(pulled.circles.map((c) => c.id), [ben.circleId]);
  assert.equal((await ben({ action: 'leaveCircle', circleId: ben.circleId })).error, 'last_circle');
});

test('signing out ends the session of that phone only', async () => {
  const { signIn } = start();
  const phone = await signIn(ANNA);
  const tablet = await signIn(ANNA);
  assert.equal((await phone({ action: 'signout' })).ok, true);
  assert.equal((await phone({ action: 'pull', since: 0 })).error, 'unauthorized');
  assert.equal((await tablet({ action: 'pull', since: 0 })).ok, true);
});

test('an invitation page walks a newcomer through the Play test, and the install carries the code', async () => {
  const group = 'https://groups.google.com/g/holiday-testers';
  const { signIn, page } = start({ TESTERS_URL: group });
  const anna = await signIn(ANNA);
  const { link, code } = await anna({ action: 'invite', circleId: anna.circleId });
  const path = new URL(link).pathname;

  const { status, html } = await page(path);
  assert.equal(status, 200);
  assert.ok(html.includes(group));
  assert.ok(html.includes('https://play.google.com/apps/testing/com.pat.app.holidayplanner'));
  assert.ok(html.includes(`id=com.pat.app.holidayplanner&#38;referrer=join%3D${code}`));
  assert.ok(html.includes(`holidayplanner://join/${code}`));

  // Without a test group set, the page only offers to open the app.
  const { page: bare, signIn: signInBare } = start();
  const ben = await signInBare(BEN);
  const invited = await ben({ action: 'invite', circleId: ben.circleId });
  const simple = (await bare(new URL(invited.link).pathname)).html;
  assert.ok(simple.includes(`holidayplanner://join/${invited.code}`));
  assert.ok(!simple.includes('play.google.com'));
  assert.ok(!simple.includes('<b>Bold'), 'the circle name is escaped');
});

test('the app on its own has a page too, with no circle attached', async () => {
  const group = 'https://groups.google.com/g/holiday-testers';
  const { status, html } = await start({ TESTERS_URL: group }).page('/get');
  assert.equal(status, 200);
  assert.ok(html.includes(group));
  assert.ok(html.includes('https://play.google.com/apps/testing/com.pat.app.holidayplanner'));
  assert.ok(html.includes('https://play.google.com/store/apps/details?id=com.pat.app.holidayplanner"'));
  assert.ok(!html.includes('referrer') && !html.includes('holidayplanner://join'));
  assert.ok(html.includes('circle of your own'));
  // Without a test group there is nothing to walk anyone through.
  assert.equal((await start().page('/get')).status, 404);
});

/** R2, as far as photos and updates use it. */
function fakeBucket() {
  const objects = new Map();
  const object = (bytes, meta = {}) => ({
    size: bytes.byteLength, httpEtag: '"e"', body: bytes,
    text: async () => new TextDecoder().decode(bytes),
    writeHttpMetadata: (headers) => meta.contentType && headers.set('Content-Type', meta.contentType),
  });
  return {
    objects,
    put: async (key, bytes, options = {}) => objects.set(key, object(new Uint8Array(bytes), options.httpMetadata)),
    get: async (key) => objects.get(key) ?? null,
    delete: async (key) => objects.delete(key),
  };
}

test('photos take a session and nothing else, not even the old photo token', async () => {
  const bucket = fakeBucket();
  const { signIn, sandbox, env } = start({ PHOTOS: bucket, PHOTO_TOKEN: 'photo-token' });
  const anna = await signIn(ANNA);
  const send = async (path, method, authorization, body) => {
    const headers = { 'Content-Type': 'image/jpeg' };
    if (authorization) headers.Authorization = authorization;
    const response = await sandbox.__default.fetch(new Request(`https://worker.test${path}`, { method, headers, body }), env);
    return { status: response.status, text: await response.text() };
  };
  const picture = new Uint8Array([1, 2, 3]);

  assert.equal((await send('/photos', 'PUT', null, picture)).status, 401);
  assert.equal((await send('/photos', 'PUT', 'Session not-a-session', picture)).status, 401);
  const stored = JSON.parse((await send('/photos', 'PUT', `Session ${anna.answer.session}`, picture)).text);
  assert.match(stored.fileId, /\.jpg$/);
  assert.equal((await send('/photos', 'PUT', 'Bearer photo-token', picture)).status, 401);
  assert.equal((await send(`/photos/${stored.fileId}`, 'GET', null)).status, 200);

  // The app's own update channel is gone; Google Play updates the app.
  assert.equal((await send('/app/latest', 'GET', `Session ${anna.answer.session}`)).status, 404);

  // Once signed out, the session opens nothing.
  await anna({ action: 'signout' });
  assert.equal((await send(`/photos/${stored.fileId}`, 'DELETE', `Session ${anna.answer.session}`)).status, 401);
});

test('circle calls need a signed-in person, and the connector keeps to the home circle', async () => {
  const { api, signIn, tool } = start();
  assert.equal((await api({ action: 'circles' })).error, 'sign_in_needed');
  const anna = await signIn(ANNA);
  const italy = row('c1', 5, { name: 'Italy', isoCode: 'IT', sortKey: 'V', priority: 'NORMAL', circleId: anna.circleId });
  await anna({ action: 'push', rows: { Countries: [italy] } });
  assert.equal(await tool('list_places', {}), 'Nothing saved yet.');
  assert.equal((await anna({ action: 'inbox', rows: [{ spot: 'Bled Castle' }] })).error, 'forbidden');
});

test('the connector works in one more circle when told to, by its name, and in home otherwise', async () => {
  const { signIn, tool, sandbox, env } = start();
  const pat = await signIn(PAT);
  const anna = await signIn(ANNA);
  const ben = await signIn(BEN);
  await anna({ action: 'renameCircle', circleId: anna.circleId, name: 'Slovenia' });
  // Somebody else's circle with the same name stays out of reach: only listed ids count.
  await ben({ action: 'renameCircle', circleId: ben.circleId, name: 'Slovenia' });
  const country = (id, name, circleId) => row(id, 5, { name, isoCode: 'SI', sortKey: 'V', priority: 'NORMAL', circleId });
  await pat({ action: 'push', rows: { Countries: [country('home-c', 'Finland', 'home')] } });
  await anna({ action: 'push', rows: { Countries: [country('anna-c', 'Slovenia', anna.circleId)] } });
  await ben({ action: 'push', rows: { Countries: [country('ben-c', 'Bens Slovenia', ben.circleId)] } });

  // Before it is allowed, there is no choice at all.
  assert.match(await tool('list_places', { circle: 'Slovenia' }), /no circle called "Slovenia"/);

  env.CONNECTOR_CIRCLES = ` ${anna.circleId} , home`;
  const listed = await sandbox.__default.fetch(new Request('https://worker.test/tok/mcp', {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }), env);
  const tools = (await listed.json()).result.tools;
  const choice = tools.find((t) => t.name === 'add_to_trip').inputSchema.properties.circle;
  assert.deepEqual(Array.from(choice.enum), ['Home', 'Slovenia']);
  assert.equal(tools.find((t) => t.name === 'usage_report').inputSchema.properties.circle, undefined);

  assert.match(await tool('list_places', {}), /Finland/);
  assert.doesNotMatch(await tool('list_places', {}), /Slovenia/);
  const there = await tool('list_places', { circle: 'slovenia' });
  assert.match(there, /Slovenia/);
  assert.doesNotMatch(there, /Finland|Bens/);

  // A change made there lands there, and the people of that circle see it.
  assert.match(await tool('update_place', { kind: 'country', name: 'Slovenia', new_name: 'Slovenija', circle: 'Slovenia' }), /Updated/);
  const seen = await anna({ action: 'pull', since: 0, tables: ['Countries'] });
  assert.equal(seen.changes.Countries.find((c) => c.id === 'anna-c').name, 'Slovenija');
  assert.equal(seen.changes.Countries.find((c) => c.id === 'anna-c').circleId, anna.circleId);
  // And the home circle cannot be used to reach it.
  assert.match(await tool('update_place', { kind: 'country', name: 'Slovenija', new_name: 'X' }), /No saved country/);
});

test('the home and privacy pages are there for anyone, and nothing else is', async () => {
  const { page } = start({ CONTACT_EMAIL: 'me@example.com' });
  const home = await page('/');
  assert.equal(home.status, 200);
  assert.ok(home.html.includes('<h1>Holiday Planner</h1>') && home.html.includes('mailto:me@example.com'));
  const privacy = await page('/privacy');
  assert.equal(privacy.status, 200);
  assert.ok(privacy.html.includes('<h1>Privacy</h1>') && privacy.html.includes('mailto:me@example.com'));
  assert.equal((await page('/anything-else')).status, 404);
  const unnamed = await start().page('/privacy');
  assert.ok(unnamed.html.includes('the person who invited you'));
});

test('Android is told that invitation links belong to the app', async () => {
  const play = Array.from({ length: 32 }, () => 'AB').join(':');
  const { page } = start({ APP_FINGERPRINTS: `${play.toLowerCase()}, not-a-fingerprint` });
  const answer = await page('/.well-known/assetlinks.json');
  assert.equal(answer.status, 200);
  const [link] = JSON.parse(answer.html);
  assert.equal(link.target.package_name, 'com.pat.app.holidayplanner');
  assert.equal(link.target.sha256_cert_fingerprints.length, 3);
  assert.equal(link.target.sha256_cert_fingerprints[2], play);
});

test('a flight on a trip can have its number, booking and clocks fixed afterwards', async () => {
  const { api, tool } = start();
  await tool('add_places', { places: [{ spot: 'Bled Castle' }] });
  assert.match(await tool('create_trip', { name: 'Bled', country: 'SI', start_date: '2027-05-01', end_date: '2027-05-03' }), /Bled/);
  await tool('add_to_trip', { trip: 'Bled', date: '2027-05-03', origin: 'LJU', destination: 'AMS', time: '16:05' });
  const answer = await tool('update_trip_item', {
    trip: 'Bled', item: 'LJU → AMS', number: 'HV 5336', booking_ref: 'AHWI7X', arrive: '18:10',
    depart_zone: 'Europe/Ljubljana', arrive_zone: 'Europe/Amsterdam',
  });
  assert.match(answer, /number/);
  assert.match(answer, /booking reference/);
  const flight = (await api({ action: 'pull', since: 0 })).changes.TripItems[0];
  assert.equal(flight.title, 'HV 5336');
  assert.equal(flight.bookingRef, 'AHWI7X');
  assert.equal(flight.endLocal, '2027-05-03T18:10');
  assert.equal(flight.startTimeZone, 'Europe/Ljubljana');

  assert.match(await tool('update_trip_item', { trip: 'Bled', item: 'LJU → AMS', arrive_zone: 'Mars/Base' }), /not a time zone/);
  await tool('add_to_trip', { trip: 'Bled', date: '2027-05-01', spot: 'Bled Castle' });
  assert.match(await tool('update_trip_item', { trip: 'Bled', item: 'Bled Castle', number: 'X1' }), /Only a flight or train/);
});
