import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTES } from '../src/web/routes/index.mjs';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { asReceipt, jpegOf } from './fixtures/receipt.mjs';
import { asBody, png } from './fixtures/picture.mjs';
import { makeIban } from './fixtures/iban.mjs';

// A link to a page that does not exist is the failure this file is for. A
// member with data starts at `/` and follows everything a page points at: the
// links, the targets of forms, the paths a page hands to its script in `data-`
// attributes, the scripts and stylesheets and what they name in turn (the
// imports of a script, the fonts of the stylesheet, the paths a script sends
// the browser to), and the manifest. Each of them must answer 200, or send the
// browser on to something that does.

const HOST = 'http://hushaut.test';
const jwt = token({ email: LUCA });

/** The paths of the route table as expressions, `:id` being what the dispatcher takes for an id. */
const patternOf = (path, scope) => new RegExp(`^${scope === 'person' ? '' : '/h/[1-9][0-9]{0,14}'}${path === '/' && scope !== 'person' ? '/?' : path.replace(/:[a-z]+/g, '[1-9][0-9]{0,14}')}$`);
const known = ROUTES.map(r => ({ method: r.method, path: r.path, scope: r.scope, re: patternOf(r.path, r.scope) }));
const hasRoute = (method, path) => known.some(r => r.method === method && r.re.test(path));

/**
 * The calendar links every month from 2000 to 2099 and every day of each, so
 * a walk that follows all of them never ends and meets no new kind of page.
 * It follows the calendar's links only around the days of this test, which is
 * enough to reach the neighbouring months and both ends of the agenda.
 */
const CALENDAR_WINDOW = ['2026-10', '2027-02'];
function beyondCalendarWindow(url) {
  if (!/\/calendar(?:\/agenda)?$/.test(url.pathname)) return false;
  const at = url.searchParams.get('month') ?? url.searchParams.get('day') ?? url.searchParams.get('from');
  return at !== null && (at.slice(0, 7) < CALENDAR_WINDOW[0] || at.slice(0, 7) > CALENDAR_WINDOW[1]);
}

const decode = s => s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** The attributes of one start tag, as `{ name: value }` (a bare attribute has the value ''). */
function attributesOf(text) {
  const out = {};
  for (const m of text.matchAll(/([A-Za-z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? '');
  return out;
}

/** What a page points at: `{ via, value, method? }` for every link, form, script, image and `data-` path. */
function pointsAt(html) {
  const found = [];
  for (const [, tag, rest] of html.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g)) {
    const a = attributesOf(rest);
    const name = tag.toLowerCase();
    if (a.href !== undefined && ['a', 'link', 'area'].includes(name)) found.push({ via: `<${name} href>`, value: a.href });
    if (name === 'form' && a.action !== undefined) found.push({ via: '<form action>', value: a.action, method: (a.method ?? 'get').toUpperCase() });
    if (a.src !== undefined) found.push({ via: `<${name} src>`, value: a.src });
    if (a.poster !== undefined) found.push({ via: `<${name} poster>`, value: a.poster });
    // A page hands the place to go to next to its script as data.
    for (const [key, value] of Object.entries(a)) {
      if (/^data-(?:next|href|url|redirect|back|target)$/.test(key) && value) found.push({ via: `${key}`, value });
    }
  }
  return found;
}

/** Fonts and imports a stylesheet names. */
const inStyle = css => [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)|@import\s+["']([^"']+)["']/g)].map(m => ({ via: 'css url()', value: m[1] ?? m[2] })).filter(x => !x.value.startsWith('data:'));

/**
 * What a script names: the files it imports, and the paths it sends the
 * browser to or calls. A string that is an absolute path of this site is
 * taken as a target. One that holds `${...}` has the hole filled with an id,
 * and its query string is left off.
 */
function inScript(js) {
  const found = [];
  // Comments name example paths on purpose; only code counts.
  js = js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  for (const m of js.matchAll(/\bimport\s[^'"]*?from\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push({ via: 'import', value: m[1] ?? m[2] ?? m[3] });
  for (const m of js.matchAll(/(['"`])(\/[A-Za-z][^'"`\s]*|\/)\1/g)) {
    const path = m[2].replace(/\$\{[^}]*\}/g, '1').split('?')[0];
    found.push({ via: 'string in script', value: path });
  }
  return found;
}

test('every link, form target, script and stylesheet of the app leads somewhere, for a member with data, in both languages', async () => {
  await withHome(async ({ call, bare, members }) => {
    // ----- a household with data: two people, three months, a deleted expense and a deleted settlement -----
    const send = async (method, path, body) => {
      const res = await call(path, { method, jwt, body });
      return { ...res, json: res.body.startsWith('{') ? JSON.parse(res.body) : null };
    };
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
    assert.equal((await send('PUT', '/api/start', { start_month: '2026-10', balances: { 1: 712, 2: -712 } })).status, 200);
    let n = 0;
    const book = async (day, category, over = {}) => {
      n += 1;
      const res = await send('POST', '/api/expenses', {
        client_id: `links-test-expense-${n}`, amount: 1000 + n * 111, purpose: `Example_Booking_${n}`, day, category, paid_by: 1 + (n % 2), split: { mode: 'equal', members: [1, 2] }, ...over,
      });
      assert.equal(res.status, 201);
      return res.json;
    };
    const october = await book('2026-10-05', 'groceries');
    const november = await book('2026-11-11', 'household');
    const december = await book('2026-12-04', 'fixed');
    const dropped = await book('2026-12-03', 'going_out');
    const removed = await send('POST', `/api/expenses/${dropped.id}/remove`, { version: dropped.version });
    assert.equal(removed.status, 200);
    const live = await send('POST', '/api/settlements', { client_id: 'links-test-settle-1', from_member: 2, to_member: 1, amount: 1500, day: '2026-12-04', way: 'twint' });
    const undone = await send('POST', '/api/settlements', { client_id: 'links-test-settle-2', from_member: 1, to_member: 2, amount: 500, day: '2026-12-05', way: 'cash' });
    assert.equal(live.status, 201);
    assert.equal(undone.status, 201);
    assert.equal((await send('POST', `/api/settlements/${undone.json.id}/remove`, { version: undone.json.version })).status, 200);

    // Repeating entries: the rent (booked at once, because its first day is past), a standing order, an ended one, and a period expense.
    const rent = await send('POST', '/api/repeating', { client_id: 'links-test-rent-00001', kind: 'expense', purpose: 'Example_Rent', amount: 130000, category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, first_day: '2026-12-01' });
    const order = await send('POST', '/api/repeating', { client_id: 'links-test-order-0001', kind: 'settlement', amount: 65000, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-02' });
    const over = await send('POST', '/api/repeating', { client_id: 'links-test-over-00001', kind: 'settlement', amount: 1000, from_member: 1, to_member: 2, way: 'cash', first_day: '2027-03-01' });
    assert.deepEqual([rent.status, order.status, over.status], [201, 201, 201]);
    assert.equal((await send('POST', `/api/repeating/${over.json.id}/end`, { version: over.json.version, day: '2027-03-15' })).status, 200);
    assert.equal((await send('POST', '/api/expenses', { client_id: 'links-test-period-0001', amount: 77700, purpose: 'Example_Internet', day: '2026-12-04', category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] }, period: { from: '2026-04-05', to: '2027-04-04' } })).status, 201);

    // The calendar: a repeating event for both of them, one for Luca, and a deleted one.
    const weekly = await send('POST', '/api/events', { client_id: 'links-test-event-0001', title: 'Example_Bins', start_day: '2026-12-03', end_day: '2026-12-03', start_time: '07:00', end_time: '07:30', recurrence: 'weekly' });
    // A member with a picture: the pages then point at it with an <img>, and the walk must find that route too.
    assert.equal((await send('PUT', '/api/picture', asBody(png()))).status, 200);
    const dinner = await send('POST', '/api/events', { client_id: 'links-test-event-0002', title: 'Example_Dinner', place: 'Example_Place', start_day: '2026-12-12', end_day: '2026-12-13', members: [1] });
    const cancelled = await send('POST', '/api/events', { client_id: 'links-test-event-0003', title: 'Example_Cancelled', start_day: '2026-12-15', end_day: '2026-12-15' });
    assert.deepEqual([weekly.status, dinner.status, cancelled.status], [201, 201, 201]);
    assert.equal((await send('POST', `/api/events/${cancelled.json.id}/remove`, { version: cancelled.json.version })).status, 200);

    const setLanguage = async language => {
      const profile = await call('/more/profile', { jwt });
      const version = Number(/<form id="profile" data-version="(\d+)"/.exec(profile.body)[1]);
      assert.equal((await send('PUT', '/api/members/me', { name: 'Luca', short: 'LU', language, version })).status, 200);
    };

    /** The pages the task names, besides what the walk from `/` finds. */
    const named = [
      `/expenses/${december.id}`,
      `/expenses/${december.id}/edit`,
      `/expenses/${october.id}`,
      `/expenses/${november.id}/edit`,
      `/expenses/${dropped.id}`,
      `/expenses/${dropped.id}/edit`,
      `/expenses?month=2026-12&deleted=${dropped.id}`,
      '/expenses?month=2026-10&category=groceries',
      `/calendar/${weekly.json.id}`,
      `/calendar/${dinner.json.id}/edit`,
      `/calendar/${cancelled.json.id}`,
      `/calendar/${cancelled.json.id}/edit`,
      `/calendar?month=2026-12&day=2026-12-12&deleted=${cancelled.json.id}`,
      '/calendar/new?day=2026-12-10',
      `/settle?undo=${undone.json.id}`,
      `/settle?undo=${live.json.id}`,
      '/settle?undo=999',
      `/repeating/${rent.json.id}`,
      `/repeating/${order.json.id}`,
      `/repeating/${over.json.id}`,
      '/repeating/new?kind=settlement',
      '/year?year=2027',
      // A discovered link is requested exactly as written, so these carry the household themselves.
    ].map(path => `/h/1${path}`);

    for (const language of ['de', 'en']) {
      await setLanguage(language);
      const problems = [];
      const reached = new Map(); // path and query -> { status, from, via, type }
      const outside = [];
      // Paths that Cloudflare Access answers on its own edge. The app has no
      // route there (in this test it would answer 404), so the walk records
      // them and does not fetch them.
      const edge = [];
      const queue = [{ path: '/h/1/', from: '(start)', via: 'start' }];
      for (const path of named) queue.push({ path, from: '(named in the task)', via: 'named' });

      /** One GET, following redirects: `{ res, path }` of the end, or a problem. */
      async function fetchFollowing(start, at) {
        let path = start;
        for (let hop = 0; hop < 5; hop += 1) {
          const res = await bare(path, { jwt });
          if (res.status < 300 || res.status >= 400) return { res, path };
          const to = res.headers.location;
          if (!to || !/^\/(?![/\\])/.test(to)) {
            problems.push(`${at}: ${start} redirects to ${to} which is not a path of the app`);
            return null;
          }
          path = to;
        }
        problems.push(`${at}: ${start} redirects more than five times`);
        return null;
      }

      while (queue.length) {
        const { path, from, via, method } = queue.shift();
        const at = `${via} on ${from}`;
        if (method && method !== 'GET') {
          const bare = path.split('?')[0];
          if (!hasRoute(method, bare)) problems.push(`${at}: a ${method} form to ${path}, and no such route`);
          continue;
        }
        if (via === 'string in script' && path.startsWith('/api/')) {
          // A script writes the API path without the household; `call` in api.js puts /h/<id> in front.
          if (!known.some(r => r.path.startsWith('/api/') && (r.re.test(path) || r.re.test(`/h/1${path}`)))) problems.push(`${at}: the script names ${path}, and no route answers it`);
          continue;
        }
        if (via === 'string in script' && path.endsWith('/') && path !== '/') {
          // A prefix a script adds an id to.
          if (!known.some(r => r.path.startsWith(path))) problems.push(`${at}: the script builds paths from ${path}, and no route starts so`);
          continue;
        }
        if (reached.has(path)) continue;
        const followed = await fetchFollowing(path, at);
        if (!followed) { reached.set(path, { status: 'bad redirect' }); continue; }
        const { res } = followed;
        reached.set(path, { status: res.status, from, via });
        // A link in a page points at the page itself. One that is answered with a redirect only works by luck: the old unprefixed paths still lead to a household.
        if (followed.path !== path && ['<a href>', 'data-next'].includes(via)) problems.push(`${at}: ${path} is a redirect to ${followed.path}, not the address of a page`);
        if (res.status !== 200) {
          problems.push(`${at}: GET ${path} answers ${res.status}${path === followed.path ? '' : ` (after redirect to ${followed.path})`}`);
          continue;
        }
        const type = res.headers['content-type'] ?? '';
        const end = followed.path.split('?')[0];
        let found = [];
        if (/^text\/html/.test(type)) {
          found = pointsAt(res.body);
          // `#id` links must find their id on the page.
          for (const link of found.filter(f => f.value.startsWith('#') && f.value.length > 1)) {
            const id = link.value.slice(1);
            if (!new RegExp(`\\sid="${id.replace(/[^\w-]/g, '\\$&')}"`).test(res.body)) problems.push(`${via} on ${from}: ${path} has a link to #${id} and no element with that id`);
          }
        } else if (/^text\/css/.test(type)) found = inStyle(res.body);
        // The service worker holds the prefixes it decides on, not places to go to.
        else if (/javascript/.test(type)) found = inScript(res.body).filter(f => end !== '/sw.js' || f.via === 'import');
        else if (/manifest|json/.test(type) && end.endsWith('.webmanifest')) {
          const manifest = JSON.parse(res.body);
          found = [
            { via: 'manifest start_url', value: manifest.start_url },
            ...(manifest.icons ?? []).map(i => ({ via: 'manifest icon', value: i.src })),
            ...(manifest.shortcuts ?? []).map(s => ({ via: 'manifest shortcut', value: s.url })),
          ].filter(x => x.value);
        }
        for (const target of found) {
          if (target.value.startsWith('#')) continue;
          if (/^(?:javascript|data|blob):/i.test(target.value)) {
            if (!target.value.startsWith('data:')) problems.push(`${target.via} on ${path}: ${target.value} is not a link the policy allows`);
            continue;
          }
          if (/^(?:mailto|tel):/i.test(target.value)) continue;
          let url;
          try { url = new URL(target.value, `${HOST}${end}`); } catch { problems.push(`${target.via} on ${path}: ${target.value} is not a URL`); continue; }
          if (url.origin === HOST && url.pathname.startsWith('/cdn-cgi/')) {
            edge.push(url.pathname);
            continue;
          }
          if (url.origin !== HOST) {
            outside.push({ from: path, via: target.via, value: target.value });
            continue;
          }
          if (beyondCalendarWindow(url)) continue;
          queue.push({ path: url.pathname + url.search, from: path, via: target.via, method: target.method });
        }
      }

      assert.deepEqual(problems, [], `${language}: a link leads nowhere`);

      // ----- the walk was a real one -----
      const paths = [...reached.keys()];
      // The walk finds the pages of the frame, the settings, a booking and the downloads.
      for (const must of ['/expenses/new', '/expenses', '/settle', '/more', '/more/profile', '/more/members', '/more/start', '/more/export', '/more/privacy', '/calendar', '/calendar/agenda', '/calendar/new?day=2026-12-10', '/calendar/feed', `/calendar/${weekly.json.id}`, `/expenses/${december.id}`, '/export/expenses.csv', '/export/settlements.csv', '/export/hushaut.json'].map(p => `/h/1${p}`)) {
        assert.ok(reached.has(must), `${language}: ${must} was reached`);
      }
      assert.ok(paths.some(p => /^\/static\/[^/]+\/app\.css$/.test(p)), `${language}: the stylesheet was fetched`);
      assert.ok(paths.some(p => /\/static\/[^/]+\/lib\/[a-z]+\.js$/.test(p)), `${language}: a script helper was fetched through an import`);
      assert.ok(paths.some(p => /\.woff2$/.test(p)), `${language}: a font was fetched through the stylesheet`);
      assert.ok(paths.some(p => p.startsWith('/h/1/expenses?month=')), `${language}: the month switch was followed`);
      assert.ok(paths.length > 40, `${language}: only ${paths.length} addresses were followed`);
      // The one link to the edge is the sign-out on the More page.
      assert.deepEqual([...new Set(edge)], ['/cdn-cgi/access/logout'], `${language}: the links to the edge`);
      // A link that leaves the app goes to https.
      assert.deepEqual(outside.filter(o => !o.value.startsWith('https://')), [], `${language}: a link out of the app that is not https`);
    }
  });
});

test('a page of the app is reached from `/` by links alone', async () => {
  await withHome(async ({ call, bare, members }) => {
    const send = (method, path, body) => call(path, { method, jwt, body });
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
    await send('POST', '/api/expenses', { client_id: 'links-reach-0000001', amount: 4580, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } });
    await send('POST', '/api/repeating', { client_id: 'links-reach-repeat-01', kind: 'settlement', amount: 65000, from_member: 2, to_member: 1, way: 'bank', first_day: '2026-12-02' });
    await send('PUT', '/api/picture', asBody(png()));
    // Luca owes Mara after her settlement, and she has an account: the settle page then links to the bill.
    await call('/api/account', { method: 'PUT', jwt: token({ email: MARA }), body: { version: 0, iban: makeIban('CH', '00762', '2'), name: 'Mara Example', street: 'Example_Street', number: '1', postal_code: '3000', town: 'Example_Town', country: 'CH' } });
    await send('PUT', '/api/expenses/1/receipt', asReceipt(jpegOf(), 1));
    await send('POST', '/api/events', { client_id: 'links-reach-event-01', title: 'Example_Bins', start_day: '2026-12-03', end_day: '2026-12-03' });

    // Breadth first over `<a href>` only: which GET routes of the table can a person get to by clicking?
    const seen = new Set(['/h/1/']);
    const queue = ['/h/1/'];
    const patterns = new Set();
    while (queue.length) {
      const path = queue.shift();
      const res = await bare(path, { jwt });
      if (res.status !== 200 || !/^text\/html/.test(res.headers['content-type'] ?? '')) continue;
      for (const { via, value } of pointsAt(res.body)) {
        // A picture is reached by its <img>, which is as much a way to the route as a link.
        if ((via !== '<a href>' && via !== '<img src>') || value.startsWith('#')) continue;
        const url = new URL(value, `${HOST}${path.split('?')[0]}`);
        if (url.origin !== HOST || url.pathname.startsWith('/cdn-cgi/') || beyondCalendarWindow(url)) continue;
        const next = url.pathname + url.search;
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    for (const path of seen) for (const r of known) if (r.method === 'GET' && r.re.test(path.split('?')[0])) patterns.add(r.path);
    // Every page route is linked from somewhere. A GET under `/api/` answers JSON to a script and is no page. `/welcome` is the way in for an address without a member, and nothing links to it.
    const unlinked = known.filter(r => r.method === 'GET' && r.path !== '/welcome' && !r.path.startsWith('/api/') && r.scope !== 'person' && !patterns.has(r.path)).map(r => r.path);
    assert.deepEqual(unlinked, [], 'a page that no link leads to');
  });
});
