import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTES } from '../src/web/routes/index.mjs';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';

// The acceptance test of 0.2.0: two people use the app through HTTP the way a
// browser does, and every page and export is then read back and compared with
// numbers this file works out itself, in whole Rappen, with its own small
// split and its own balance. It imports no money, split or ledger code of the
// app, so a mistake in those cannot hide behind itself.

const JWT = { luca: token({ email: LUCA }), mara: token({ email: MARA }) };
const ID = { luca: 1, mara: 2 };
const NAME = { 1: 'Luca', 2: 'Mara' };

// ---------------------------------------------------------------------------
// Money, written out here on purpose.

/** `1'234.50`, with a minus in front of a negative number. */
function chf(rappen) {
  const abs = Math.abs(rappen);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+$)/g, "'");
  return `${rappen < 0 ? '-' : ''}${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/** The amount as a CSV cell holds it: no thousands mark, so that every spreadsheet reads a number. */
const csvAmount = rappen => chf(rappen).replaceAll("'", '');

/** `+22.90`, `−11.57` (U+2212) or `0.00`. */
const signed = rappen => (rappen === 0 ? '0.00' : `${rappen > 0 ? '+' : '−'}${chf(Math.abs(rappen))}`);

/**
 * What every member owes of one expense. Whole numbers only: each share is the
 * rounded-down part of the amount by its weight, and what is left over goes
 * to the payer when they take part, else to the member with the most weight.
 */
function sharesOf({ amount, paidBy, split }) {
  const out = new Map();
  if (split.mode === 'fixed') {
    let rest = amount;
    for (const m of split.members) {
      if (m === split.rest) continue;
      out.set(m, split.fixed[m] ?? 0);
      rest -= split.fixed[m] ?? 0;
    }
    out.set(split.rest, rest);
  } else {
    const weight = m => (split.mode === 'equal' ? 1 : split.percent[m]);
    const total = split.members.reduce((sum, m) => sum + weight(m), 0);
    let given = 0;
    for (const m of split.members) {
      const part = Math.floor((amount * weight(m)) / total);
      out.set(m, part);
      given += part;
    }
    const left = amount - given;
    const payerTakesPart = split.members.includes(paidBy) && weight(paidBy) > 0;
    const heaviest = [...split.members].sort((a, b) => weight(b) - weight(a) || a - b)[0];
    const to = payerTakesPart ? paidBy : heaviest;
    out.set(to, out.get(to) + left);
  }
  return [...out].sort((a, b) => a[0] - b[0]).map(([member, amount]) => ({ member, amount }));
}

/** The balance of everybody, from the same shape the JSON export has. Positive: the others owe that member. */
function balancesOf({ start, expenses, settlements }) {
  const balance = new Map([[1, 0], [2, 0]]);
  const add = (m, n) => balance.set(m, balance.get(m) + n);
  for (const { member, amount } of start) add(member, amount);
  for (const e of expenses) {
    add(e.paid_by, e.amount);
    for (const s of e.shares) add(s.member, -s.amount);
  }
  for (const s of settlements) {
    add(s.from_member, s.amount);
    add(s.to_member, -s.amount);
  }
  return balance;
}

// ---------------------------------------------------------------------------
// What the model holds, and what the pages call things.

const WORDS = {
  de: {
    self: 'Du',
    selfStatement: n => `${n} (du)`,
    owesYou: n => `${n} schuldet dir`,
    youOwe: n => `Du schuldest ${n}`,
    transferGet: n => `${n} zahlt dir`,
    transferPay: n => `Du zahlst ${n}`,
    paid: 'Bezahlt',
    share: 'Anteil',
    start: 'Startsaldo',
    settlements: 'Ausgleiche',
    balance: 'Saldo',
    recorded: 'Erfasste Ausgleiche',
    by: (n, self) => (self ? 'Von dir' : `Von ${n}`),
    rowPaid: (n, self) => (self ? 'Du hast bezahlt' : `${n} hat bezahlt`),
    yourShare: 'Dein Anteil',
    shareOf: n => `Anteil ${n}`,
    // The words the CSV files use, as the pages say them.
    csv: {
      amount: 'Betrag CHF', share: n => `Anteil ${n} CHF`,
      category: { groceries: 'Lebensmittel', drinks: 'Getränke', household: 'Haushalt', fixed: 'Fixkosten', going_out: 'Ausgang', other: 'Anderes' },
      mode: { equal: 'Gleich', percent: 'Prozent', fixed: 'In CHF' },
      way: { twint: 'TWINT', bank: 'Bank', cash: 'Bar' },
    },
  },
  en: {
    self: 'You',
    selfStatement: n => `${n} (you)`,
    owesYou: n => `${n} owes you`,
    youOwe: n => `You owe ${n}`,
    transferGet: n => `${n} pays you`,
    transferPay: n => `You pay ${n}`,
    paid: 'Paid',
    share: 'Share',
    start: 'Start balance',
    settlements: 'Settlements',
    balance: 'Balance',
    recorded: 'Recorded settlements',
    by: (n, self) => (self ? 'By you' : `By ${n}`),
    rowPaid: (n, self) => (self ? 'You paid' : `${n} paid`),
    yourShare: 'Your share',
    shareOf: n => `Share of ${n}`,
    csv: {
      amount: 'Amount CHF', share: n => `Share ${n} CHF`,
      category: { groceries: 'Groceries', drinks: 'Drinks', household: 'Household', fixed: 'Fixed costs', going_out: 'Going out', other: 'Other' },
      mode: { equal: 'Equal', percent: 'Percent', fixed: 'In CHF' },
      way: { twint: 'TWINT', bank: 'Bank', cash: 'Cash' },
    },
  },
};

/** The state the app should be in, kept by hand beside it. */
const model = {
  language: { luca: 'de', mara: 'en' },
  start: [],
  expenses: [],
  settlements: [],
};

const live = rows => rows.filter(row => !row.deleted);
const byNewest = (a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.id - a.id);

/** The model as the JSON export has to show it. */
function exported() {
  return {
    start: model.start,
    expenses: live(model.expenses).map(e => ({ ...e, shares: sharesOf({ amount: e.amount, paidBy: e.paid_by, split: e.split }) })),
    settlements: live(model.settlements),
  };
}

// ---------------------------------------------------------------------------
// Reading what a page says.

const decode = s => s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const strip = html => decode(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const mainOf = html => /<main[\s\S]*<\/main>/.exec(html)?.[0] ?? '';
/** What a sighted reader sees in a cell: the aria-hidden part when there is one (the other part is for a screen reader). */
const seen = html => strip(/<span aria-hidden="true">([\s\S]*?)<\/span>/.exec(html)?.[1] ?? html);

/** Every `leader` row (label, dots, value) of a page, in order. */
function leaders(html) {
  return [...html.matchAll(/<div class="leader([^"]*)">([\s\S]*?)<\/div>/g)].map(([, kind, inner]) => ({
    strong: kind.includes('leader-strong'),
    label: strip(/<span class="leader-label">([\s\S]*?)<\/span>/.exec(inner)?.[1] ?? ''),
    note: strip(/<span class="leader-note">([\s\S]*?)<\/span>/.exec(inner)?.[1] ?? ''),
    value: seen(inner.split(/<span class="dots"[^>]*><\/span>/)[1] ?? ''),
  }));
}

/** The statement's rows grouped under their small headings: `{ title, rows: [{ label, value }] }`. */
function sections(html) {
  const out = [{ title: '', rows: [] }];
  for (const m of html.matchAll(/<p class="eyebrow">([\s\S]*?)<\/p>|<div class="leader[^"]*">([\s\S]*?)<\/div>/g)) {
    if (m[1] !== undefined) out.push({ title: strip(m[1]), rows: [] });
    else {
      const [row] = leaders(m[0]);
      out.at(-1).rows.push({ label: row.label, value: row.value });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The CSV, read back by a reader of its own.

function parseCsv(text) {
  assert.equal(text[0], '﻿', 'a CSV starts with a byte order mark');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 1; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ';') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += c;
  }
  assert.equal(cell + row.length, '0', 'every CSV line ends with CRLF');
  return rows;
}

// ---------------------------------------------------------------------------
// The pages of the app. `test/acceptance.test.mjs` visits each of them for
// both people in both languages, and a test below compares the list with the
// route table, so a page added later cannot be forgotten.

const PAGES = [
  { pattern: '/', path: '/' },
  { pattern: '/more', path: '/more' },
  { pattern: '/more/members', path: '/more/members' },
  { pattern: '/more/profile', path: '/more/profile' },
  { pattern: '/more/start', path: '/more/start' },
  { pattern: '/more/privacy', path: '/more/privacy' },
  { pattern: '/more/export', path: '/more/export' },
  { pattern: '/expenses', path: '/expenses' },
  { pattern: '/expenses', path: '/expenses?month=2026-12&category=groceries' },
  { pattern: '/expenses/new', path: '/expenses/new' },
  { pattern: '/expenses/:id', path: '/expenses/1' },
  { pattern: '/expenses/:id', path: '/expenses/2' },
  { pattern: '/expenses/:id', path: '/expenses/3' },
  { pattern: '/expenses/:id/edit', path: '/expenses/1/edit' },
  { pattern: '/settle', path: '/settle' },
  { pattern: '/list', path: '/list' },
];
const DOWNLOADS = ['/export/expenses.csv', '/export/settlements.csv', '/export/hushaut.json'];
/** A GET route a signed-in person does not see as a page: the way in for a new address, which sends a member on. */
const WELCOME = '/welcome';
/** Pages of a person and of the administration: tested in households-frame.test.mjs and admin.test.mjs. The calendar's are tested in calendar-pages.test.mjs, the answer of `/api/list` in list-routes.test.mjs, those of the chores and the notes in chores-routes.test.mjs and notes-routes.test.mjs, those of Web Push in push-routes.test.mjs, the JSON reads for the MCP server in read-api.test.mjs. */
const ELSEWHERE = ['/switch', '/more/admin', '/calendar', '/calendar/agenda', '/calendar/new', '/calendar/feed', '/calendar/:id', '/calendar/:id/edit', '/repeating', '/repeating/new', '/repeating/:id', '/year', '/budgets', '/close', '/api/list', '/chores', '/chores/manage', '/api/chores', '/notes', '/api/notes', '/members/:id/picture', '/expenses/:id/receipt', '/share', '/more/notifications', '/more/split', '/more/account', '/settle/qr', '/api/push', '/api/households', '/api/household', '/api/balance', '/api/expenses', '/api/expenses/:id', '/api/events'];

test('this file visits every GET route of the app', () => {
  const visited = new Set([...PAGES.map(p => p.pattern), ...DOWNLOADS, WELCOME, ...ELSEWHERE]);
  const routes = ROUTES.filter(r => r.method === 'GET').map(r => r.path);
  assert.deepEqual(routes.filter(p => !visited.has(p)), [], 'a GET route this file does not visit');
  assert.deepEqual([...visited].filter(p => !routes.includes(p)), [], 'a path here that is no route');
});

// ---------------------------------------------------------------------------

test('Luca and Mara keep a household for a month and every page and export tells the same numbers', async () => {
  await withHome(async ({ call, bare, members, lines }) => {
    /** Everything the server said, to look for an address at the end. */
    const heard = [];
    const hear = (what, res) => heard.push(`${what} ${res.status}\n${JSON.stringify(res.headers)}\n${res.body}`);

    const get = async (who, path) => {
      const res = await call(path, { jwt: JWT[who] });
      hear(`GET ${path}`, res);
      return res;
    };
    const send = async (who, method, path, body) => {
      const res = await call(path, { method, jwt: JWT[who], body });
      hear(`${method} ${path}`, res);
      return { ...res, json: res.body.startsWith('{') || res.body.startsWith('[') ? JSON.parse(res.body) : null };
    };
    const lang = who => model.language[who];
    const label = (viewer, member) => (member === ID[viewer] ? WORDS[lang(viewer)].self : NAME[member]);

    // The balance the model expects, and the sentence a person reads for it.
    const expectedBalance = () => balancesOf(exported());

    // ----- one page at a time, compared with the model -----

    function checkOverview(viewer, html) {
      const W = WORDS[lang(viewer)];
      const me = ID[viewer];
      const other = 3 - me;
      const balance = expectedBalance();
      const mine = balance.get(me);
      const main = mainOf(html);

      const lead = /<p class="lead-text">([\s\S]*?)<\/p>\s*<div class="big-amount"><span class="amount[^"]*">CHF ([^<]*)<\/span>/.exec(main);
      assert.ok(lead, 'the overview has its balance sentence');
      assert.equal(strip(lead[1]), mine > 0 ? W.owesYou(NAME[other]) : W.youOwe(NAME[other]), `${viewer}: who owes whom`);
      assert.equal(lead[2], chf(Math.abs(mine)), `${viewer}: how much`);

      const rows = leaders(main);
      const month = live(model.expenses);
      const total = month.reduce((sum, e) => sum + e.amount, 0);
      const strong = rows.filter(r => r.strong);
      // The card of the month has the total. The receipt lists bookings across months and has none. Without a booking the card says so in words.
      assert.deepEqual(strong.map(r => r.value), month.length ? [`CHF ${chf(total)}`] : [], `${viewer}: the total of the month, in the card only`);

      // The last bookings: newest day first, then newest id.
      const last = month.toSorted(byNewest).slice(0, 5);
      const booked = rows.filter(r => r.note);
      assert.deepEqual(booked.map(r => [r.label, r.value]), last.map(e => [e.purpose, chf(e.amount)]), `${viewer}: the last bookings`);
      assert.deepEqual(booked.map(r => r.note.split(' · ')[0]), last.map(e => label(viewer, e.paid_by)), `${viewer}: who paid them`);

      // Paid by each person: the two rows without note that are not a total.
      const paidRows = rows.filter(r => !r.note && !r.strong);
      assert.deepEqual(
        paidRows.map(r => [r.label, r.value]),
        month.length ? [1, 2].map(m => [label(viewer, m), chf(month.filter(e => e.paid_by === m).reduce((sum, e) => sum + e.amount, 0))]) : [],
        `${viewer}: paid by each person`,
      );

      // The category bars: the figure and the length of the bar, whatever the bars are called.
      const bars = [...main.matchAll(/<div class="bar"><span class="bar-label">[^<]*<\/span><span class="bar-value">([^<]*)<\/span><meter[^>]*max="(\d+)" value="(\d+)"/g)];
      const perCategory = new Map();
      for (const e of month) perCategory.set(e.category, (perCategory.get(e.category) ?? 0) + e.amount);
      const wanted = [...perCategory.values()].sort((a, b) => b - a);
      assert.deepEqual(bars.map(b => b[1]), wanted.map(chf), `${viewer}: the figures of the category bars`);
      assert.deepEqual(bars.map(b => Number(b[3])), wanted, `${viewer}: the bars are drawn from the same amounts`);
      assert.ok(bars.every(b => Number(b[2]) === total), `${viewer}: each bar is a part of the month's total`);
    }

    function checkExpenses(viewer, html) {
      const W = WORDS[lang(viewer)];
      const me = ID[viewer];
      const main = mainOf(html);
      const month = live(model.expenses);
      const stats = [...main.matchAll(/<div class="stat"><span class="stat-label">([^<]*)<\/span><span class="stat-value"><span class="sr-only">CHF <\/span>([^<]*)<\/span>/g)].map(m => [decode(m[1]), m[2]]);
      const paidBy = m => month.filter(e => e.paid_by === m).reduce((sum, e) => sum + e.amount, 0);
      assert.deepEqual(stats.map(s => s[1]), [chf(month.reduce((sum, e) => sum + e.amount, 0)), chf(paidBy(me)), chf(paidBy(3 - me))], `${viewer}: the totals above the list`);
      assert.deepEqual(stats.slice(1).map(s => s[0]), [W.by(NAME[me], true), W.by(NAME[3 - me], false)], `${viewer}: whom the totals belong to`);

      const rows = [...main.matchAll(/<li class="row"><a class="row-link" href="\/h\/1\/expenses\/(\d+)">([\s\S]*?)<\/a><\/li>/g)].map(([, id, inner]) => ({
        id: Number(id),
        purpose: strip(/<span class="c-purpose">([\s\S]*?)<\/span>/.exec(inner)[1]),
        by: strip(/<span class="c-by">([\s\S]*?)<\/span>/.exec(inner)[1]),
        amount: /<span class="c-amount"><span class="sr-only">CHF <\/span>([^<]*)<\/span>/.exec(inner)[1],
        effect: strip(/<span class="c-effect[^"]*"><span aria-hidden="true">([^<]*)<\/span>/.exec(inner)[1]),
      }));
      const expected = month.toSorted(byNewest).map(e => {
        const mineShare = sharesOf({ amount: e.amount, paidBy: e.paid_by, split: e.split }).find(s => s.member === me)?.amount ?? 0;
        return {
          id: e.id,
          purpose: e.purpose,
          by: W.rowPaid(NAME[e.paid_by], e.paid_by === me),
          amount: chf(e.amount),
          effect: signed((e.paid_by === me ? e.amount : 0) - mineShare),
        };
      });
      assert.deepEqual(rows, expected, `${viewer}: the rows of /expenses`);
    }

    function checkSettle(viewer, html) {
      const W = WORDS[lang(viewer)];
      const me = ID[viewer];
      const balance = expectedBalance();
      const main = mainOf(html);
      const { start, expenses, settlements } = exported();
      const table = sections(main);
      const section = title => {
        const found = table.find(s => s.title === title);
        assert.ok(found, `${viewer}: the statement has a part called "${title}"`);
        return found.rows;
      };

      for (const m of [1, 2]) {
        const title = m === me ? W.selfStatement(NAME[m]) : NAME[m];
        const paid = expenses.filter(e => e.paid_by === m).reduce((sum, e) => sum + e.amount, 0);
        const owed = expenses.reduce((sum, e) => sum + e.shares.find(s => s.member === m).amount, 0);
        const began = start.find(s => s.member === m)?.amount ?? 0;
        const sent = settlements.filter(s => s.from_member === m).reduce((sum, s) => sum + s.amount, 0);
        const got = settlements.filter(s => s.to_member === m).reduce((sum, s) => sum + s.amount, 0);
        assert.deepEqual(section(title), [
          { label: W.start, value: signed(began) },
          { label: W.paid, value: chf(paid) },
          { label: W.share, value: signed(-owed) },
          { label: W.settlements, value: signed(sent - got) },
        ], `${viewer}: the statement of ${NAME[m]}`);
      }
      assert.deepEqual(section(W.balance), [me, 3 - me].map(m => ({ label: m === me ? W.selfStatement(NAME[m]) : NAME[m], value: signed(balance.get(m)) })), `${viewer}: the balances`);
      assert.equal([...balance.values()].reduce((sum, n) => sum + n, 0), 0, 'the model balances add up to zero');

      // The recorded settlements are listed once, in their card with edit and delete, and not in the receipt.
      assert.equal(table.some(s => s.title === W.recorded), false, `${viewer}: no recorded settlements in the receipt`);
      assert.equal(main.split(W.recorded).length - 1, 1, `${viewer}: the recorded settlements are named once on the page`);

      // The way to settle: one transfer from the debtor to the creditor.
      const transfers = [...main.matchAll(/<li class="transfer">([\s\S]*?)<\/li>/g)].map(m => m[1]);
      const debtor = [1, 2].find(m => balance.get(m) < 0);
      if (debtor === undefined) {
        assert.equal(transfers.length, 0, `${viewer}: nothing to settle at balance zero`);
      } else {
        const creditor = 3 - debtor;
        const amount = -balance.get(debtor);
        assert.equal(transfers.length, 1, `${viewer}: exactly one transfer`);
        const text = strip(/<span class="transfer-text">([\s\S]*?)<\/span>/.exec(transfers[0])[1]);
        assert.equal(text, debtor === me ? W.transferPay(NAME[creditor]) : W.transferGet(NAME[debtor]), `${viewer}: the sentence of the transfer`);
        assert.equal(/<span class="amount[^"]*">CHF ([^<]*)<\/span>/.exec(transfers[0])[1], chf(amount), `${viewer}: the amount of the transfer`);
        assert.match(transfers[0], new RegExp(`data-copy[^>]*data-amount="${amount}"`), `${viewer}: copy takes the amount in Rappen`);
        assert.doesNotMatch(transfers[0], /data-record/, `${viewer}: the transfer has no button of its own to record it`);
        assert.match(main, new RegExp(`id="settle-open" data-record data-from="${debtor}" data-to="${creditor}" data-amount="${amount}"`), `${viewer}: the one main button proposes the same transfer`);
      }

      // The list of settlements with their buttons.
      const items = [...main.matchAll(/<li class="settlement">([\s\S]*?)<\/li>/g)].map(([, inner]) => ({
        shown: /<span class="amount[^"]*">CHF ([^<]*)<\/span>/.exec(inner)[1],
        from: Number(/data-edit[^>]*data-from="(\d+)"/.exec(inner)[1]),
        to: Number(/data-edit[^>]*data-to="(\d+)"/.exec(inner)[1]),
        amount: Number(/data-edit[^>]*data-amount="(\d+)"/.exec(inner)[1]),
        day: /data-edit[^>]*data-day="([^"]*)"/.exec(inner)[1],
        way: /data-edit[^>]*data-way="([^"]*)"/.exec(inner)[1],
      }));
      assert.deepEqual(items, settlements.toSorted(byNewest).map(s => ({ shown: chf(s.amount), from: s.from_member, to: s.to_member, amount: s.amount, day: s.day, way: s.way })), `${viewer}: the settlements in the list`);
    }

    function checkDetail(viewer, id, html) {
      const W = WORDS[lang(viewer)];
      const me = ID[viewer];
      const e = model.expenses.find(row => row.id === id);
      const main = mainOf(html);
      assert.equal(/<p class="big-amount">CHF ([^<]*)<\/p>/.exec(main)?.[1], chf(e.amount), `${viewer}: expense ${id}, the amount`);
      assert.ok(main.includes(`>${e.purpose.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}</p>`), `${viewer}: expense ${id}, the purpose`);
      const rows = leaders(main);
      const shares = sharesOf({ amount: e.amount, paidBy: e.paid_by, split: e.split });
      assert.equal(rows[0].value, label(viewer, e.paid_by), `${viewer}: expense ${id}, who paid`);
      assert.deepEqual(
        rows.slice(1, 3).map(r => [r.label, r.value]),
        shares.map(s => [s.member === me ? W.yourShare : W.shareOf(NAME[s.member]), chf(s.amount)]),
        `${viewer}: expense ${id}, the shares`,
      );
      const mineShare = shares.find(s => s.member === me).amount;
      assert.equal(rows[3].value, signed((e.paid_by === me ? e.amount : 0) - mineShare), `${viewer}: expense ${id}, the effect on the balance`);
    }

    /** All the pages that carry numbers, as both people see them, in the language each of them has now. */
    async function checkEverything(note) {
      for (const viewer of ['luca', 'mara']) {
        const [overview, list, settle] = await Promise.all(['/', '/expenses', '/settle'].map(path => get(viewer, path)));
        for (const res of [overview, list, settle]) assert.equal(res.status, 200, `${note}: ${viewer}`);
        const at = `${note}, ${viewer} in ${lang(viewer)}`;
        for (const [page, check] of [[overview, checkOverview], [list, checkExpenses], [settle, checkSettle]]) {
          assert.match(page.body, new RegExp(`<html lang="${lang(viewer)}">`), at);
          try { check(viewer, page.body); } catch (err) { err.message = `${at}: ${err.message}`; throw err; }
        }
        for (const e of model.expenses) {
          const res = await get(viewer, `/expenses/${e.id}`);
          assert.equal(res.status, 200, `${at}: /expenses/${e.id}`);
          try { checkDetail(viewer, e.id, res.body); } catch (err) { err.message = `${at}: ${err.message}`; throw err; }
        }
      }
      await checkExports(note);
    }

    /** The three downloads, read back and compared with the model and with each other. */
    async function checkExports(note) {
      const want = exported();
      const json = await get('luca', '/export/hushaut.json');
      assert.equal(json.status, 200);
      const data = JSON.parse(json.body);
      assert.deepEqual(Object.keys(data).toSorted(), ['budgets', 'carry', 'chores', 'default_split', 'events', 'expenses', 'household', 'list', 'members', 'notes', 'push_kinds', 'repeating', 'settlements', 'start', 'waste'], `${note}: the JSON has these parts and no more`);
      assert.deepEqual(data.members, [{ id: 1, name: 'Luca', short: 'LU', moved_in: null, moved_out: null, has_picture: false }, { id: 2, name: 'Mara', short: 'MA', moved_in: null, moved_out: null, has_picture: false }], `${note}: the people in the JSON`);
      assert.deepEqual(data.start.balances, want.start, `${note}: the start balance in the JSON`);
      assert.deepEqual(
        data.expenses.map(({ id, amount, purpose, day, category, paid_by: paidBy, split, shares }) => ({ id, amount, purpose, day, category, paid_by: paidBy, split, shares })),
        want.expenses.toSorted((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id - b.id)).map(({ id, amount, purpose, day, category, paid_by: paidBy, split, shares }) => ({ id, amount, purpose, day, category, paid_by: paidBy, split, shares })),
        `${note}: the expenses in the JSON, with the shares this file worked out`,
      );
      assert.deepEqual(
        data.settlements.map(({ id, from_member: from, to_member: to, amount, day, way }) => ({ id, from_member: from, to_member: to, amount, day, way })),
        want.settlements.map(({ id, from_member: from, to_member: to, amount, day, way }) => ({ id, from_member: from, to_member: to, amount, day, way })),
        `${note}: the settlements in the JSON`,
      );
      // The balance the export implies is the one the pages show.
      const fromJson = balancesOf({ start: data.start.balances, expenses: data.expenses, settlements: data.settlements });
      assert.deepEqual([...fromJson], [...expectedBalance()], `${note}: the balance worked out from the JSON`);

      for (const [viewer, language] of [['luca', lang('luca')], ['mara', lang('mara')]]) {
        const csv = await get(viewer, '/export/expenses.csv');
        assert.equal(csv.status, 200);
        assert.match(csv.headers['content-type'], /^text\/csv/);
        assert.match(csv.headers['content-disposition'], /^attachment; filename="hushaut-expenses-2026-12-05\.csv"$/);
        const [head, ...rows] = parseCsv(csv.body);
        const W = WORDS[language].csv;
        assert.equal(head.length, 11, `${note}: ${language} CSV head`);
        assert.deepEqual([head[5], head[7], head[8]], [W.amount, W.share('Luca'), W.share('Mara')], `${note}: the heads name the unit`);
        assert.deepEqual(
          rows,
          data.expenses.map(e => [
            String(e.id), e.day, /^[=+\-@]/.test(e.purpose) ? `'${e.purpose}` : e.purpose, W.category[e.category], NAME[e.paid_by], csvAmount(e.amount), W.mode[e.split.mode],
            ...[1, 2].map(m => csvAmount(e.shares.find(s => s.member === m)?.amount ?? 0)),
            e.period_from ?? '', e.period_to ?? '',
          ]),
          `${note}: the expenses CSV of ${viewer}`,
        );
        const pay = await get(viewer, '/export/settlements.csv');
        assert.equal(pay.status, 200);
        const [payHead, ...payRows] = parseCsv(pay.body);
        assert.equal(payHead.length, 6);
        assert.deepEqual(payRows, want.settlements.map(s => [String(s.id), s.day, NAME[s.from_member], NAME[s.to_member], csvAmount(s.amount), W.way[s.way]]), `${note}: the settlements CSV of ${viewer}`);
      }
    }

    /** Both people ask for every page of the app. */
    async function everyPageAnswers(note) {
      for (const viewer of ['luca', 'mara']) {
        for (const { path } of PAGES) {
          const res = await get(viewer, path);
          const at = `${note}: ${viewer} (${lang(viewer)}) ${path}`;
          if (path === '/expenses/1/edit' && model.expenses.find(e => e.id === 1).deleted) continue;
          assert.equal(res.status, 200, at);
          assert.match(res.headers['content-type'], /^text\/html/, at);
          assert.match(res.body, new RegExp(`<html lang="${lang(viewer)}">`), at);
          // A text key that was not found shows up as the key itself.
          const words = strip(mainOf(res.body).replace(/<script[\s\S]*?<\/script>/g, ''));
          assert.doesNotMatch(words, /\b(?:home|expenses|settle|export|members|profile|start|more|nav|welcome|error)\.[a-z][a-z_]+\b/, `${at}: an untranslated key`);
        }
        for (const path of DOWNLOADS) assert.equal((await get(viewer, path)).status, 200, `${note}: ${viewer} ${path}`);
        const welcome = await get(viewer, WELCOME);
        assert.equal(welcome.status, 200, `${note}: a founder may open the form to start one more household`);
        const chooser = await get(viewer, '/switch');
        assert.equal(chooser.status, 200, `${note}: the household list`);
      }
    }

    /** Changes the language of one person through their own profile, as the form does. */
    async function setLanguage(who, language) {
      const profile = await get(who, '/more/profile');
      const version = Number(/<form id="profile" data-version="(\d+)"/.exec(profile.body)[1]);
      const res = await send(who, 'PUT', '/api/members/me', { name: NAME[ID[who]], short: NAME[ID[who]].slice(0, 2).toUpperCase(), language, version });
      assert.equal(res.status, 200, `${who} changes the language`);
      assert.equal(res.json.language, language);
      model.language[who] = language;
    }

    // ===== Luca signs up and adds Mara =====

    const alone = await bare('/', { jwt: JWT.luca });
    assert.equal(alone.status, 303, 'a founder without a household is sent to the form');
    assert.equal(alone.headers.location, '/welcome');
    const signedUp = await send('luca', 'POST', '/api/households', { household: 'Example_Home', name: 'Luca', short: 'lu', language: 'de' });
    assert.equal(signedUp.status, 201);
    assert.deepEqual(signedUp.json, { household: 1 });

    const few = await get('luca', '/expenses/new');
    assert.equal(few.status, 200);
    assert.match(few.body, /href="\/h\/1\/more\/admin"/, 'with one person there is a link to add another, and the founder is an administrator: the page that adds people');
    assert.doesNotMatch(few.body, /<form/, 'and no form to split with nobody');

    // ===== Mara is invited and arrives with her own address =====

    members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
    const arrival = await bare('/', { jwt: JWT.mara });
    assert.equal(arrival.status, 303);
    assert.equal(arrival.headers.location, '/h/1/', 'one household: the root leads straight into it');
    assert.equal((await get('mara', '/')).status, 200);
    const list = await get('luca', '/more/members');
    assert.match(strip(mainOf(list.body)), /Luca \(du\).*Mara/, 'both are in the list');

    // ===== The start balance =====

    const started = await send('luca', 'PUT', '/api/start', { start_month: '2026-12', balances: { 1: 712, 2: -712 } });
    assert.equal(started.status, 200);
    assert.deepEqual(started.json, { start_month: '2026-12', balances: { 1: 712, 2: -712 } });
    model.start = [{ member: 1, amount: 712 }, { member: 2, amount: -712 }];
    const lopsided = await send('luca', 'PUT', '/api/start', { start_month: '2026-12', balances: { 1: 712, 2: -700 } });
    assert.equal(lopsided.status, 400, 'a start balance that does not add up to zero is refused');
    await checkEverything('start balance only');

    // ===== Luca books an equal expense =====

    const coopBody = { client_id: 'luca-coop-0000001', amount: 4581, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: { mode: 'equal', members: [1, 2] } };
    const coop = await send('luca', 'POST', '/api/expenses', coopBody);
    assert.equal(coop.status, 201);
    assert.equal(coop.json.id, 1);
    assert.deepEqual(coop.json.shares, sharesOf({ amount: 4581, paidBy: 1, split: coopBody.split }), 'the shares the server answers with are the ones worked out here (the odd Rappen goes to the payer)');
    assert.deepEqual(coop.json.shares, [{ member: 1, amount: 2291 }, { member: 2, amount: 2290 }]);
    model.expenses.push({ id: 1, amount: 4581, purpose: 'Example_Coop', day: '2026-12-04', category: 'groceries', paid_by: 1, split: coopBody.split });

    // A double tap sends the same client id again: the same row comes back and nothing is booked twice.
    const twice = await send('luca', 'POST', '/api/expenses', coopBody);
    assert.equal(twice.status, 200);
    assert.deepEqual(twice.json, coop.json);
    assert.equal(JSON.parse((await get('luca', '/export/hushaut.json')).body).expenses.length, 1, 'still one expense');

    // ===== Mara books one by percent and one with fixed amounts and a rest =====

    const strom = { client_id: 'mara-strom-000001', amount: 19050, purpose: '=Example_Strom', day: '2026-12-02', category: 'fixed', paid_by: 2, split: { mode: 'percent', members: [1, 2], percent: { 1: 35, 2: 65 } } };
    const stromRes = await send('mara', 'POST', '/api/expenses', strom);
    assert.equal(stromRes.status, 201);
    assert.equal(stromRes.json.id, 2);
    assert.deepEqual(stromRes.json.shares, [{ member: 1, amount: 6667 }, { member: 2, amount: 12383 }], '190.50 at 35/65: 66.67 and 123.83, the odd Rappen to the payer');
    model.expenses.push({ id: 2, amount: 19050, purpose: '=Example_Strom', day: '2026-12-02', category: 'fixed', paid_by: 2, split: strom.split });

    const pizza = { client_id: 'mara-pizza-000001', amount: 7840, purpose: 'Example_Pizza; "Mara" & Luca', day: '2026-12-03', category: 'going_out', paid_by: 2, split: { mode: 'fixed', members: [1, 2], fixed: { 1: 2500 }, rest: 2 } };
    // Two taps at once: one of them books, the other gets the same row.
    const taps = await Promise.all([send('mara', 'POST', '/api/expenses', pizza), send('mara', 'POST', '/api/expenses', pizza)]);
    assert.deepEqual(taps.map(r => r.status).toSorted(), [200, 201], 'one tap books, the other repeats');
    assert.deepEqual(taps[0].json, taps[1].json);
    assert.equal(taps[0].json.id, 3);
    assert.deepEqual(taps[0].json.shares, [{ member: 1, amount: 2500 }, { member: 2, amount: 5340 }]);
    model.expenses.push({ id: 3, amount: 7840, purpose: pizza.purpose, day: '2026-12-03', category: 'going_out', paid_by: 2, split: pizza.split });
    assert.equal(JSON.parse((await get('luca', '/export/hushaut.json')).body).expenses.length, 3, 'three expenses, not four');
    await checkEverything('three expenses');

    // ===== One expense is edited, a stale version is refused =====

    const edited = await send('luca', 'PUT', '/api/expenses/1', { amount: 5235, purpose: 'Example_Coop weekly', day: '2026-12-04', category: 'groceries', paid_by: 1, split: coopBody.split, version: 1 });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.version, 2);
    assert.deepEqual(edited.json.shares, [{ member: 1, amount: 2618 }, { member: 2, amount: 2617 }]);
    Object.assign(model.expenses[0], { amount: 5235, purpose: 'Example_Coop weekly' });

    // Mara still holds version 1 on her screen.
    const stale = await send('mara', 'PUT', '/api/expenses/1', { amount: 100, purpose: 'Example_Stale', day: '2026-12-04', category: 'other', paid_by: 2, split: coopBody.split, version: 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.field, 'version');
    assert.equal(stale.json.current, 2, 'the answer names the stored version');
    assert.equal(typeof stale.json.error, 'string');
    const noVersion = await send('mara', 'PUT', '/api/expenses/1', { amount: 100, purpose: 'Example_Stale', day: '2026-12-04', category: 'other', paid_by: 2, split: coopBody.split });
    assert.equal(noVersion.status, 400, 'an edit without a version is refused');
    await checkEverything('after the edit and the refused edits');

    // ===== One expense is deleted and comes back =====

    const gone = await send('luca', 'POST', '/api/expenses/3/remove', { version: 1 });
    assert.equal(gone.status, 200);
    assert.notEqual(gone.json.deleted_at, null);
    model.expenses[2].deleted = true;
    const deadPage = await get('luca', '/expenses/3');
    assert.equal(deadPage.status, 200, 'a deleted expense still has its page');
    const deadEdit = await get('luca', '/expenses/3/edit');
    assert.equal(deadEdit.status, 303, 'but nothing to edit');
    assert.equal(deadEdit.headers.location, '/h/1/expenses/3');
    const deadAgain = await send('luca', 'POST', '/api/expenses/3/remove', { version: gone.json.version });
    assert.equal(deadAgain.status, 409, 'deleting a deleted expense is refused');
    await checkEverything('with the third expense deleted');
    assert.doesNotMatch((await get('luca', '/expenses')).body, /Example_Pizza/, 'the list does not hold it');

    const back = await send('mara', 'POST', '/api/expenses/3/restore', { version: gone.json.version });
    assert.equal(back.status, 200);
    assert.equal(back.json.deleted_at, null);
    model.expenses[2].deleted = false;
    await checkEverything('with the third expense back');

    // ===== Mara records a settlement =====

    const payment = { client_id: 'mara-settle-00001', from_member: 1, to_member: 2, amount: 3000, day: '2026-12-05', way: 'twint' };
    const paid = await send('mara', 'POST', '/api/settlements', payment);
    assert.equal(paid.status, 201);
    assert.equal(paid.json.amount, 3000);
    model.settlements.push({ id: paid.json.id, from_member: 1, to_member: 2, amount: 3000, day: '2026-12-05', way: 'twint' });
    const paidTwice = await send('mara', 'POST', '/api/settlements', payment);
    assert.equal(paidTwice.status, 200, 'the same client id books once');
    assert.deepEqual(paidTwice.json, paid.json);
    await checkEverything('with the settlement');

    // The numbers, once more by hand: Luca owes Mara CHF 58.38 before the payment, CHF 28.38 after.
    const final = expectedBalance();
    assert.equal(final.get(1), -2838);
    assert.equal(final.get(2), 2838);

    // ===== Every page, both people, both languages =====

    await everyPageAnswers('as they are');
    for (const language of ['en', 'de']) {
      await setLanguage('luca', language);
      await setLanguage('mara', language);
      await everyPageAnswers(`both in ${language}`);
      await checkEverything(`both in ${language}`);
    }

    // ===== No address anywhere =====

    const address = /(?:luca|mara)(?:@|%40|&#0*64;|&#x0*40;|&commat;)/i;
    const leaks = heard.filter(text => address.test(text));
    assert.deepEqual(leaks.map(text => text.split('\n')[0]), [], 'a page, an API answer or an export holds an address');
    assert.ok(heard.length > 150, 'many answers were looked at');
    assert.deepEqual(lines.filter(line => address.test(line)), [], 'no log line holds an address');
  });
});

// ---------------------------------------------------------------------------

test('a category has one name on the overview, in the list and in the filter', async () => {
  await withHome(async ({ call, members }) => {
    const luca = { jwt: JWT.luca };
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
    const book = (n, category) => call('/api/expenses', {
      method: 'POST',
      body: { client_id: `category-test-000${n}`, amount: 1000 * n, purpose: `Example_${category}`, day: '2026-12-04', category, paid_by: 1, split: { mode: 'equal', members: [1, 2] } },
      ...luca,
    });
    for (const [n, category] of [[1, 'groceries'], [2, 'household'], [3, 'fixed'], [4, 'going_out'], [5, 'other'], [6, 'drinks']]) assert.equal((await book(n, category)).status, 201);

    for (const language of ['de', 'en']) {
      await call('/api/members/me', { method: 'PUT', body: { name: 'Luca', short: 'LU', language, version: language === 'de' ? 1 : 2 }, ...luca });
      const overview = mainOf((await call('/', luca)).body);
      const list = mainOf((await call('/expenses', luca)).body);
      const bars = new Map([...overview.matchAll(/<span class="bar-label">([^<]*)<\/span><span class="bar-value">([^<]*)<\/span>/g)].map(m => [m[2], decode(m[1])]));
      const rows = new Map([...list.matchAll(/<span class="c-purpose">Example_([a-z_]+)<\/span>[\s\S]*?<span class="c-category">([^<]*)<\/span>/g)].map(m => [m[1], decode(m[2])]));
      const chips = new Map([...list.matchAll(/<a class="chip" href="[^"]*category=([a-z_]+)"[^>]*>([^<]*)<\/a>/g)].map(m => [m[1], decode(m[2])]));
      assert.equal(rows.size, 6);
      assert.equal(chips.size, 6);
      const amounts = { groceries: '10.00', household: '20.00', fixed: '30.00', going_out: '40.00', other: '50.00', drinks: '60.00' };
      // All differences at once, so that one report names every category.
      const names = [...rows].map(([category, name]) => ({ category, list: name, filter: chips.get(category), overview: bars.get(amounts[category]) }));
      assert.deepEqual(names.filter(n => n.list !== n.filter || n.list !== n.overview), [], `${language}: a category is called differently on two pages`);
    }
  });
});
