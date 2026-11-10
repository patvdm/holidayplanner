// Copies everything in the Google Sheet backend into the Cloudflare Worker's database. Run once,
// after the Worker has its database (tools/mcp/README.md), and before pointing the app at it:
//
//   node tools/import/migrate-to-worker.mjs https://holiday-planner.<you>.workers.dev
//
// It reads the sheet's address and the shared password from local.properties: SHEETS_URL while
// that is still the Apps Script /exec address, SHEETS_URL_OLD once the app has moved. Nothing in
// the sheet is changed, and running it again does no harm: a row the Worker already has, as new
// or newer, is skipped. So run it once more after every phone has moved, to bring across
// anything a phone still wrote to the sheet in between.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BATCH = 300;

const root = fileURLToPath(new URL('../../', import.meta.url));
const props = Object.fromEntries(
  readFileSync(`${root}local.properties`, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.includes('=') && !line.startsWith('#'))
    .map((line) => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim()]),
);

const worker = (process.argv[2] || '').replace(/\/+$/, '');
// Once the app has moved, SHEETS_URL is the Worker and the sheet's address is kept as SHEETS_URL_OLD.
const sheet = [props.SHEETS_URL, props.SHEETS_URL_OLD].find((u) => (u || '').includes('script.google.com')) || '';
const secret = props.SHEETS_SECRET || '';
if (!/^https:\/\//.test(worker)) fail('Give the Worker address, e.g. https://holiday-planner.you.workers.dev');
if (!sheet.includes('script.google.com')) {
  fail('local.properties has no Apps Script address in SHEETS_URL or SHEETS_URL_OLD.');
}
if (!secret) fail('SHEETS_SECRET is missing from local.properties.');

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Apps Script answers a POST with a redirect that only works with the cookies it set. */
async function askSheet(body) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const answer = await askSheetOnce(body);
      if (answer) return answer;
    } catch (err) {
      console.error(`  the sheet did not answer (${err.cause?.message || err.message}); trying again`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
  }
  fail('The sheet did not give a readable answer in three tries.');
}

/** One try. Null when what came back was not an answer to this call. */
async function askSheetOnce(body) {
  {
    let response = await fetch(sheet, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, secret }),
      redirect: 'manual',
    });
    const cookies = {};
    for (let hop = 0; hop < 5 && response.status >= 300 && response.status < 400; hop++) {
      for (const c of response.headers.getSetCookie()) {
        const [name, ...rest] = c.split(';')[0].split('=');
        cookies[name.trim()] = rest.join('=');
      }
      const jar = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
      response = await fetch(new URL(response.headers.get('Location'), sheet), {
        headers: jar ? { Cookie: jar } : {},
        redirect: 'manual',
      });
    }
    const raw = await response.text();
    try {
      const answer = JSON.parse(raw);
      // A reply meant for an earlier call would read as an empty sheet, so insist on the right one.
      if (answer.ok && 'changes' in answer) return answer;
      if (!answer.ok) fail(`The sheet refused: ${answer.error}`);
    } catch (err) {
      // A sign-in page instead of JSON: the one-shot address was spent. Ask again.
    }
    return null;
  }
}

async function askWorker(body) {
  const response = await fetch(`${worker}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, secret }),
  });
  const raw = await response.text();
  let answer;
  try {
    answer = JSON.parse(raw);
  } catch (err) {
    fail(`The Worker answered something that is not JSON (HTTP ${response.status}): ${raw.slice(0, 200)}`);
  }
  if (!answer.ok) {
    const hints = {
      unauthorized: 'the Worker\'s SHEETS_SECRET is not the one in local.properties',
      no_database: 'the Worker has no D1 database bound as DB yet',
    };
    fail(`The Worker refused: ${answer.error}${hints[answer.error] ? ` (${hints[answer.error]})` : ''}`);
  }
  return answer;
}

await askWorker({ action: 'ping' });
console.log('Reading the sheet…');
const { changes } = await askSheet({ action: 'pull', since: 0 });

let problems = 0;
for (const [table, rows] of Object.entries(changes)) {
  let accepted = 0;
  let skipped = 0;
  for (let at = 0; at < rows.length; at += BATCH) {
    const answer = await askWorker({ action: 'push', rows: { [table]: rows.slice(at, at + BATCH) } });
    accepted += answer.accepted;
    skipped += answer.skipped.length;
    for (const error of answer.errors) {
      problems++;
      console.error(`  refused: ${JSON.stringify(error)}`);
    }
  }
  console.log(`${table}: ${rows.length} in the sheet, ${accepted} copied, ${skipped} already there`);
}

console.log('Checking…');
const copy = (await askWorker({ action: 'pull', since: 0 })).changes;
for (const [table, rows] of Object.entries(changes)) {
  const have = new Set((copy[table] || []).map((r) => r.id));
  const missing = rows.filter((r) => r.id && !have.has(r.id)).length;
  if (missing) {
    problems++;
    console.error(`${table}: ${missing} row(s) are in the sheet but not in the Worker`);
  }
}
if (problems) fail(`Finished with ${problems} problem(s); the app should stay on the sheet until they are sorted.`);
console.log('Everything in the sheet is in the Worker.');
