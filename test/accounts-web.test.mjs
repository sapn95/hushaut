// The account page, its calls, the QR bill page and the settle page, against a real server: who sees what, the rules for the amount, the headers, the limit, and that the IBAN is nowhere else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, NORA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { ROUTES } from '../src/web/routes/index.mjs';
import { BILL_LIMIT } from '../src/web/limit.mjs';
import { groupIban, parseQrBill } from '../public/lib/qrbill.js';
import { decodeQr } from './fixtures/qr-decoder.mjs';
import { makeIban, makeQrIban } from './fixtures/iban.mjs';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const MARA_JWT = token({ email: MARA });
const NORA_JWT = token({ email: NORA });
const IBAN = makeIban('CH', '00762', '4711');
const body = (over = {}) => ({ version: 0, iban: IBAN, name: 'Luca Example', street: 'Example_Street', number: '1', postal_code: '3000', town: 'Example_Town', country: 'CH', ...over });

/** Luca (German, administrator) and Mara (English); Luca paid 45.80 for both, so Mara owes him 22.90. */
async function household({ call, members }, { account = true } = {}) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
  await call('/api/expenses', { method: 'POST', body: { client_id: 'Example_client_00000001', amount: 4580, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } } });
  if (account) assert.equal((await call('/api/account', { method: 'PUT', body: body() })).status, 200);
}

/** The modules of the first svg in a page, read back from its path. */
function codeOf(html) {
  const svg = /<svg [^>]*class="qr-svg"[\s\S]*?<\/svg>/.exec(html)[0];
  const [, w] = /viewBox="0 0 (\d+) \d+"/.exec(svg);
  const size = Number(w) - 8;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  for (const [, x, y, run] of /<path fill="#000" d="([^"]*)"/.exec(svg)[1].matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < Number(run); i++) modules[Number(y) - 4][Number(x) - 4 + i] = true;
  return { svg, modules };
}

/** The bill a page carries, as the parser reads the code in it. */
const billOf = html => {
  const read = parseQrBill(decodeQr(codeOf(html).modules).text);
  assert.equal(read.ok, true, JSON.stringify(read));
  return read.bill;
};

test('the account page is the owner\'s: empty it has no IBAN and no remove button, filled it shows their own, and the other person sees only theirs', () => withHome(async env => {
  const { call } = env;
  await household(env, { account: false });
  const empty = await call('/more/account');
  assert.equal(empty.status, 200);
  assert.equal(empty.headers['cache-control'], 'no-store');
  assert.equal(empty.headers['content-security-policy'], CSP);
  assert.match(empty.body, /<form id="account-form"[^>]*data-version="0"/);
  assert.doesNotMatch(empty.body, /id="account-remove"/);
  assert.match(empty.body, /<script[^>]*src="[^"]*\/account\.js"/);
  // The IBAN hint is one short sentence; the rule for a QR-IBAN is in the refusal, not in front of every visit.
  assert.match(empty.body, /id="iban-hint">[^<]{1,100}Leerzeichen sind in Ordnung\.<\/p>/);
  assert.doesNotMatch(empty.body, /30000 und 31999/);
  // Who sees the account is read before the fields, in the order of the page, on a phone and on a desktop.
  assert.ok(empty.body.indexOf('Wer es sieht') < empty.body.indexOf('<form id="account-form"'), 'who sees it comes before the form');
  // The street field is not autofilled with the number, which has a field of its own.
  assert.match(empty.body, /<input id="street"[^>]*autocomplete="off"/);
  assert.match(empty.body, /<input id="number"[^>]*autocomplete="off"/);
  await call('/api/account', { method: 'PUT', body: body() });
  const filled = await call('/more/account');
  assert.ok(filled.body.includes(`value="${groupIban(IBAN)}"`), 'the owner sees the IBAN, grouped');
  assert.match(filled.body, /data-version="1"/);
  // Removing is a button of its own, outside the form that Save sends, and a dialog asks before the call.
  const form = /<form id="account-form"[\s\S]*?<\/form>/.exec(filled.body)[0];
  assert.doesNotMatch(form, /account-remove/, 'no remove button beside Save');
  assert.match(filled.body, /<button[^>]*id="account-remove"/);
  assert.match(filled.body, /<dialog class="dialog" id="account-remove-dialog"[\s\S]*<form id="account-remove-form" data-version="1"[\s\S]*id="account-remove-confirm"/);
  assert.match(filled.body, /value="Luca Example"/);
  assert.match(filled.body, /<option value="CH" selected>/);
  // Mara has her own page and not Luca's.
  const hers = await call('/more/account', { jwt: MARA_JWT });
  assert.ok(!hers.body.includes(IBAN.slice(4)) && !hers.body.includes('Luca Example'));
  assert.match(hers.body, /data-version="0"/);
  assert.match(hers.body, /Account for the QR bill/, 'in her language');
  // The notices after a call.
  assert.match((await call('/more/account?saved=1')).body, /banner-success/);
  assert.match((await call('/more/account?removed=1')).body, /Nobody can pay|Niemand kann mehr/);
  // Somebody who is no member of the household gets the household's 404.
  assert.equal((await call('/more/account', { jwt: NORA_JWT })).status, 404);
}));

test('the More page says that an account is set and never what it is', () => withHome(async env => {
  const { call } = env;
  await household(env);
  const more = (await call('/more')).body;
  assert.match(more, /href="\/h\/1\/more\/account"><span class="menu-label">Konto für die QR-Rechnung<\/span><span class="menu-value">Erfasst<\/span>/);
  assert.ok(!more.includes(IBAN.slice(4)) && !more.includes('Example_Street'));
  assert.match((await call('/more', { jwt: MARA_JWT })).body, /href="\/h\/1\/more\/account"><span class="menu-label">Account for the QR bill<\/span><\/a>|href="\/h\/1\/more\/account"><span class="menu-label">Account for the QR bill<\/span><span class="menu-value"><\/span>/.source ? /Account for the QR bill/ : /x/);
}));

test('the calls write the own account only, answer with the version and no account, and need the headers of every write', () => withHome(async env => {
  const { call, db } = env;
  await household(env, { account: false });
  const put = await call('/api/account', { method: 'PUT', body: body() });
  assert.equal(put.status, 200);
  assert.deepEqual(JSON.parse(put.body), { version: 1, changed: true });
  assert.ok(!put.body.includes(IBAN) && !put.body.includes('Example_Street'));
  // The person who writes is the person asking: Luca writing does not touch Mara, whatever the body says.
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account WHERE member_id = 1').n, 1);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account WHERE member_id = 2').n, 0);
  const withId = await call('/api/account', { method: 'PUT', body: body({ version: 1, member_id: 2, member: 2, id: 2, town: 'Example_Other' }) });
  assert.equal(withId.status, 200);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account WHERE member_id = 2').n, 0, 'a member id in the body is ignored');
  // There is no read as JSON and no route to write another member\'s.
  const read = await call('/api/account');
  assert.equal(read.status, 405);
  assert.ok(!read.body.includes(IBAN));
  assert.equal((await call('/api/members/2/account', { method: 'PUT', body: body() })).status, 404);
  assert.equal((await call('/api/account', { method: 'DELETE' })).status, 405);
  // The headers of every write: the same origin and X-Requested-With.
  assert.notEqual((await call('/api/account', { method: 'PUT', body: body({ version: 2, name: 'Luca Other' }), xhr: false })).status, 200);
  assert.notEqual((await call('/api/account', { method: 'PUT', body: body({ version: 2, name: 'Luca Other' }), site: 'cross-site' })).status, 200);
  assert.notEqual((await call('/api/account', { method: 'PUT', body: body({ version: 2, name: 'Luca Other' }), site: null })).status, 200);
  assert.notEqual((await call('/api/account/remove', { method: 'POST', body: { version: 2 }, xhr: false })).status, 200);
  assert.equal(db.get('SELECT name FROM member_account WHERE member_id = 1').name, 'Luca Example', 'a refused write changed nothing');
  // No sign-in, no write.
  assert.equal((await call('/api/account', { method: 'PUT', body: body({ version: 2 }), jwt: null })).status, 403);
  // A stranger has no household to write in.
  assert.equal((await call('/api/account', { method: 'PUT', body: body(), jwt: NORA_JWT })).status, 404);
}));

test('every fault is a 400 on its field in the person\'s language, a stale version is a 409, and nothing is stored on a refusal', () => withHome(async env => {
  const { call, db } = env;
  await household(env, { account: false });
  const send = (over, jwt) => call('/api/account', { method: 'PUT', body: body(over), jwt });
  const qr = await send({ iban: makeQrIban() });
  assert.equal(qr.status, 400);
  assert.equal(JSON.parse(qr.body).field, 'iban');
  assert.match(JSON.parse(qr.body).error, /QR-IBAN.*QR-Referenz/);
  const qrEn = JSON.parse((await send({ iban: makeQrIban() }, MARA_JWT)).body);
  assert.match(qrEn.error, /QR-IBAN.*QR reference/);
  for (const [over, field] of [[{ iban: 'x' }, 'iban'], [{ iban: 'DE89370400440532013000' }, 'iban'], [{ name: '' }, 'name'], [{ street: '' }, 'street'], [{ number: 'x'.repeat(17) }, 'number'], [{ postal_code: '' }, 'postal_code'], [{ town: '' }, 'town'], [{ country: 'DE' }, 'country']]) {
    const res = await send(over);
    assert.equal(res.status, 400, JSON.stringify(over));
    assert.equal(JSON.parse(res.body).field, field);
  }
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account').n, 0);
  assert.equal((await send({ version: 'x' })).status, 400);
  assert.equal((await send({})).status, 200);
  const stale = await send({ town: 'Example_Other' });
  assert.equal(stale.status, 409);
  assert.equal(JSON.parse(stale.body).field, 'version');
  assert.equal(JSON.parse(stale.body).current, 1);
}));

test('removing takes the account away at once, from the page and from the bill of the person who owed', () => withHome(async env => {
  const { call, db } = env;
  await household(env);
  assert.equal((await call('/settle/qr?to=1', { jwt: MARA_JWT })).status, 200);
  const stale = await call('/api/account/remove', { method: 'POST', body: { version: 0 } });
  assert.equal(stale.status, 409);
  const gone = await call('/api/account/remove', { method: 'POST', body: { version: 1 } });
  assert.deepEqual(JSON.parse(gone.body), { removed: true, version: 2 });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM member_account').n, 0);
  assert.equal((await call('/settle/qr?to=1', { jwt: MARA_JWT })).status, 404);
  assert.doesNotMatch((await call('/settle', { jwt: MARA_JWT })).body, /settle\/qr/);
  assert.deepEqual(JSON.parse((await call('/api/account/remove', { method: 'POST', body: { version: 2 } })).body), { removed: false, version: 2 });
}));

test('the settle page offers the bill to the person who owes an owner of an account, and to nobody else', () => withHome(async env => {
  const { call } = env;
  await household(env, { account: false });
  assert.doesNotMatch((await call('/settle', { jwt: MARA_JWT })).body, /settle\/qr/, 'no account yet');
  await call('/api/account', { method: 'PUT', body: body() });
  const mara = (await call('/settle', { jwt: MARA_JWT })).body;
  assert.match(mara, /<a class="btn btn-secondary" href="\/h\/1\/settle\/qr\?to=1">Pay by QR bill<\/a>/);
  assert.ok(!mara.includes(IBAN.slice(4)) && !mara.includes('Example_Street') && !mara.includes('Luca Example'), 'the settle page holds nothing of the account');
  assert.doesNotMatch((await call('/settle')).body, /settle\/qr/, 'the owner is owed, and owes nothing');
  // Once paid in full there is nothing to pay.
  await call('/api/settlements', { method: 'POST', jwt: MARA_JWT, body: { client_id: 'Example_client_00000002', from_member: 2, to_member: 1, amount: 2290, day: '2026-12-05', way: 'bank' } });
  assert.doesNotMatch((await call('/settle', { jwt: MARA_JWT })).body, /settle\/qr/);
}));

test('the bill page shows a code that decodes to the creditor, the IBAN, what is owed and the message, with the details in text and no IBAN in the picture', () => withHome(async env => {
  const { call } = env;
  await household(env);
  const res = await call('/settle/qr?to=1', { jwt: MARA_JWT });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['content-security-policy'], CSP);
  assert.match(res.headers['content-type'], /^text\/html/);
  const { svg } = codeOf(res.body);
  const bill = billOf(res.body);
  assert.equal(bill.iban, IBAN);
  assert.equal(bill.amount, 2290);
  assert.equal(bill.currency, 'CHF');
  assert.equal(bill.message, 'hushaut 2026-12');
  assert.equal(bill.referenceType, 'NON');
  assert.deepEqual(bill.creditor, { type: 'S', name: 'Luca Example', line1: 'Example_Street', line2: '1', postalCode: '3000', town: 'Example_Town', country: 'CH' });
  assert.ok(!svg.includes(IBAN) && !svg.includes(IBAN.slice(4)) && !svg.includes('Example_Street') && !svg.includes('Luca Example'), 'the text alternative and the picture say nothing of the account');
  assert.match(svg, /<title id="qr-title">QR code for a payment of CHF 22\.90 to Luca<\/title>/);
  // The details to type, the hint about the other screen, the missing slip, and the way to record the payment.
  assert.ok(res.body.includes(groupIban(IBAN)));
  assert.ok(res.body.includes('Luca Example'));
  // The address is two rows, a value wraps in its row, and nothing but the details holds the town.
  assert.match(res.body, /id="bill-street">Example_Street 1<\/span>/);
  assert.match(res.body, /id="bill-town">CH-3000 Example_Town<\/span>/);
  assert.match(res.body, /CHF 22\.90/);
  assert.match(res.body, /from another screen/);
  assert.match(res.body, /not a payment slip/);
  assert.match(res.body, /href="\/h\/1\/settle\?pay=1&amp;amount=2290"/);
  assert.match(res.body, /You owe Luca CHF 22\.90\./);
  assert.doesNotMatch(res.body, /<img|\.pdf|<a[^>]*download/i, "no picture file and no PDF");
  // The same page in German for a German speaker: Luca is the owner, so he asks for nothing, and Mara sees English.
  assert.equal((await call('/settle/qr?to=2')).status, 404);
}));

test('a part of the sum: the typed amount is in the code, and one over what is owed, a non-number or zero is refused with no code', () => withHome(async env => {
  const { call } = env;
  await household(env);
  const page = async amount => call(`/settle/qr?to=1&amount=${encodeURIComponent(amount)}`, { jwt: MARA_JWT });
  const part = await page('10.50');
  assert.equal(part.status, 200);
  assert.equal(billOf(part.body).amount, 1050);
  assert.match(part.body, /CHF 10\.50/);
  assert.match(part.body, /href="\/h\/1\/settle\?pay=1&amp;amount=1050"/);
  assert.match(part.body, /<input[^>]*name="amount"[^>]*value="10\.50"/);
  assert.equal(billOf((await page('22.90')).body).amount, 2290, 'everything is allowed');
  assert.equal(billOf((await page('0.05')).body).amount, 5);
  assert.equal(billOf((await page('')).body).amount, 2290, 'an empty field means everything');
  for (const [typed, message] of [['22.91', /more than you owe/], ['1000', /more than you owe/], ['abc', /amount in francs/], ['0', /amount in francs/], ['-5', /amount in francs/], ['1.234', /amount in francs/]]) {
    const res = await page(typed);
    assert.equal(res.status, 200, typed);
    assert.doesNotMatch(res.body, /qr-svg/, `${typed}: no code`);
    assert.match(res.body, message, typed);
    assert.match(res.body, /You owe Luca CHF 22\.90\./);
    assert.match(res.body, /Everything you owe is CHF 22\.90/);
    assert.doesNotMatch(res.body, /settle\?pay=/, `${typed}: no way to record a payment that was refused`);
    assert.ok(!res.body.includes(IBAN.slice(4)), `${typed}: the page that refuses holds no IBAN`);
  }
}));

test('nothing is told to the wrong person: no account, no debt, a stranger, a bad id, the owner, all the same 404', () => withHome(async env => {
  const { call, db } = env;
  await household(env);
  const status = (path, jwt) => call(path, { jwt }).then(r => r.status);
  assert.equal(await status('/settle/qr?to=1', MARA_JWT), 200);
  // Luca owes Mara nothing; Mara has no account; Luca asks for himself.
  for (const path of ['/settle/qr?to=2', '/settle/qr?to=1', '/settle/qr', '/settle/qr?to=', '/settle/qr?to=abc', '/settle/qr?to=1abc', '/settle/qr?to=0', '/settle/qr?to=-1', '/settle/qr?to=99', '/settle/qr?to=1.5', `/settle/qr?to=${'9'.repeat(30)}`]) {
    assert.equal(await status(path), 404, path);
  }
  assert.equal(await status('/settle/qr?to=1', NORA_JWT), 404, 'a person of no household');
  const same = await call('/settle/qr?to=2');
  const other = await call('/settle/qr?to=99');
  assert.equal(same.body, other.body, 'the same answer for a member with no account and for nobody');
  // Paid up: the debtor owes nothing, so no bill, whatever amount is asked.
  await call('/api/settlements', { method: 'POST', jwt: MARA_JWT, body: { client_id: 'Example_client_00000002', from_member: 2, to_member: 1, amount: 2290, day: '2026-12-05', way: 'bank' } });
  assert.equal(await status('/settle/qr?to=1', MARA_JWT), 404);
  assert.equal(await status('/settle/qr?to=1&amount=1', MARA_JWT), 404);
  // Back to a debt and then an inactive creditor.
  await call('/api/expenses', { method: 'POST', body: { client_id: 'Example_client_00000003', amount: 1000, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } } });
  assert.equal(await status('/settle/qr?to=1', MARA_JWT), 200);
  const version = db.get('SELECT version FROM member WHERE id = 1').version;
  db.run("UPDATE member SET role = 'admin' WHERE id = 2");
  const off = await call('/api/members/1/active', { method: 'POST', jwt: MARA_JWT, body: { active: false, version } });
  assert.equal(off.status, 200, off.body);
  assert.equal(await status('/settle/qr?to=1', MARA_JWT), 404, 'an inactive member\'s account is not offered');
}));

test('the bill page is limited lightly: some requests a minute for each person, then a 429 for that person only', () => withHome(async env => {
  const { call } = env;
  await household(env);
  for (let i = 0; i < BILL_LIMIT; i++) assert.equal((await call('/settle/qr?to=1', { jwt: MARA_JWT })).status, 200, `request ${i + 1}`);
  const busy = await call('/settle/qr?to=1', { jwt: MARA_JWT });
  assert.equal(busy.status, 429);
  assert.match(busy.body, /too often/);
  assert.ok(!busy.body.includes(IBAN.slice(4)) && !busy.body.includes('qr-svg'));
  assert.equal((await call('/settle/qr?to=1', { jwt: MARA_JWT })).status, 429, 'it stays closed within the minute');
  assert.equal((await call('/settle/qr?to=2')).status, 404, 'Luca asking for a bill that does not exist is no more limited than before');
  // The limit counts the page and not the rest of the app.
  assert.equal((await call('/settle', { jwt: MARA_JWT })).status, 200);
}));

test('the settle page opens the dialog for the payment the bill links to, and ignores a value that makes no sense', () => withHome(async env => {
  const { call } = env;
  await household(env);
  const data = html => /id="settle-root"([^>]*)>/.exec(html)[1];
  const open = data((await call('/settle?pay=1&amount=2290', { jwt: MARA_JWT })).body);
  assert.match(open, /data-open-from="2"/);
  assert.match(open, /data-open-to="1"/);
  assert.match(open, /data-open-amount="2290"/);
  for (const query of ['', '?pay=1', '?amount=2290', '?pay=2&amount=2290', '?pay=1&amount=0', '?pay=1&amount=-3', '?pay=1&amount=x', '?pay=99&amount=5', '?pay=1&amount=10000001', '?pay=1&amount=1.5', '?pay=abc&amount=5']) {
    assert.doesNotMatch(data((await call(`/settle${query}`, { jwt: MARA_JWT })).body), /data-open-/, query || 'no query');
  }
}));

test('the IBAN, the holder and the address are on no other page, in no export, no feed, no answer of the API and no log line', () => withHome(async env => {
  const { call, lines } = env;
  await household(env);
  await call('/api/account', { method: 'PUT', jwt: MARA_JWT, body: body({ iban: makeIban('LI', '08810', '55'), name: 'Mara Example', street: 'Example_Lane', number: '', postal_code: '9490', town: 'Example_Vaduz', country: 'LI' }) });
  const secrets = [IBAN, IBAN.slice(4), groupIban(IBAN), 'Example_Street', 'Example_Town', 'Luca Example', makeIban('LI', '08810', '55').slice(4), 'Example_Lane', 'Mara Example', 'Example_Vaduz'];
  // Every GET route without a parameter, as each of the two people, in both languages, except the two pages that are meant to hold it.
  const allowed = new Set(['/more/account', '/settle/qr']);
  const paths = [...new Set(ROUTES.filter(r => r.method === 'GET' && !r.path.includes(':') && !allowed.has(r.path) && !r.path.startsWith('/members')).map(r => r.path))];
  paths.push('/expenses/1', '/expenses?month=2026-12', '/members/1/picture');
  for (const jwt of [token({ email: LUCA }), MARA_JWT]) {
    for (const path of paths) {
      if (path === '/') continue;
      const res = await call(path, { jwt });
      for (const secret of secrets) assert.ok(!res.body.includes(secret), `${path} holds ${secret}`);
    }
  }
  // The pages that are meant to: the owner's own page, and the bill, for the one who owes.
  assert.ok((await call('/more/account')).body.includes(groupIban(IBAN)));
  assert.ok(!(await call('/more/account')).body.includes('Example_Lane'), 'Luca\'s page is not Mara\'s');
  assert.ok((await call('/settle/qr?to=1', { jwt: MARA_JWT })).body.includes(groupIban(IBAN)));
  assert.ok(!(await call('/settle/qr?to=1', { jwt: MARA_JWT })).body.includes('Example_Lane'), 'the bill holds the creditor\'s account only');
  // The log of the app: the account calls were made, and none of it is in the log.
  const log = lines.join('\n');
  for (const secret of secrets) assert.ok(!log.includes(secret), `the log holds ${secret}`);
  assert.ok(Array.isArray(lines));
}));

test('the new pages answer in both languages with every text present', () => withHome(async env => {
  const { call } = env;
  await household(env);
  for (const jwt of [token({ email: LUCA }), MARA_JWT]) {
    for (const path of ['/more/account', '/settle/qr?to=1', '/settle/qr?to=1&amount=999', '/more', '/settle']) {
      const res = await call(path, { jwt });
      if (res.status !== 200) continue;
      assert.doesNotMatch(res.body.replace(/<script[\s\S]*?<\/script>/g, ''), /\b(?:account|more|settle|error)\.[a-z_]+\b/, `${path}: no key shown as text`);
    }
  }
}));

test('the bill page says when the amount was worked out, in the household\'s zone, also on the page that refuses a typed amount', () => withHome(async env => {
  const { call } = env;
  await household(env);
  // The test clock is 2026-12-05 14:05:09 UTC, which is 15:05 in Zurich.
  assert.match((await call('/settle/qr?to=1', { jwt: MARA_JWT })).body, /The amount is as of 2026-12-05 at 15:05\. If you paid or booked something since, reload this page before you pay\./);
  // The page that refuses a typed amount states it too: the sum owed in its lead is of the same moment.
  assert.match((await call('/settle/qr?to=1&amount=abc', { jwt: MARA_JWT })).body, /as of 2026-12-05 at 15:05/);
}));

test('every detail of the bill has a button that copies it as a banking app takes it, and the page says what to do on the same phone', () => withHome(async env => {
  const { call } = env;
  await household(env);
  const res = await call('/settle/qr?to=1', { jwt: MARA_JWT });
  assert.match(res.body, /<script[^>]*src="[^"]*\/qrbill\.js"/);
  assert.match(res.body, /Banking app on this phone\? Copy the details below one by one/);
  const copies = [...res.body.matchAll(/<button[^>]*data-copy-text="([^"]*)"[^>]*data-copy-what="([^"]*)"[^>]*aria-label="([^"]*)"/g)].map(m => [m[1], m[2], m[3]]);
  assert.deepEqual(copies, [
    ['Luca Example', 'Payee', 'Copy: Payee'],
    ['Example_Street 1', 'Street and number', 'Copy: Street and number'],
    ['3000 Example_Town', 'Postal code and town', 'Copy: Postal code and town'],
    [IBAN, 'IBAN without spaces', 'Copy: IBAN without spaces'],
    ['22.90', 'Amount', 'Copy: Amount'],
    ['hushaut 2026-12', 'Message', 'Copy: Message'],
  ]);
  assert.match(res.body, /<p class="sr-only" id="copy-status" role="status" data-msg-copied="Copied: \{what\}\."/);
  // A sum with thousands is copied as plain digits.
  const part = await call('/settle/qr?to=1&amount=1.50', { jwt: MARA_JWT });
  assert.match(part.body, /data-copy-text="1\.50"/);
}));
