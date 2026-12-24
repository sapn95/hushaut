// The overview, the statement and the export page, against a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import de from '../src/i18n/de.mjs';
import en from '../src/i18n/en.mjs';
import { statementData } from '../src/web/pages/money.mjs';
import { withHome } from './fixtures/app.mjs';
import { LUCA, NOW, clientId, sampleLedger, settle, twoMembers } from './fixtures/money.mjs';

/** The text of an HTML piece with its tags removed and white space folded. */
const plain = html => html.replace(/<span aria-hidden="true">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

test('the overview of one person shows the onboarding card with its three steps and links, and no step is done', () =>
  withHome(async ({ call, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    const res = await call('/');
    assert.equal(res.status, 200);
    assert.match(res.body, /<h2 class="card-title">Hallo Luca<\/h2>/);
    const steps = [...res.body.matchAll(/<li class="step" data-done="(true|false)">\n<a class="step-link" href="([^"]+)">/g)].map(m => m.slice(1));
    assert.deepEqual(steps, [['false', '/h/1/more/admin'], ['false', '/h/1/more/start'], ['false', '/h/1/expenses/new']]);
    assert.ok(res.body.includes('Weitere Person hinzufügen') && res.body.includes('Startsaldo festlegen') && res.body.includes('Erste Ausgabe erfassen'));
    // One person has nobody to be even with: the card is all there is.
    for (const gone of ['Ihr seid quitt', 'Stand heute', 'Dieser Monat', 'Letzte Änderungen', 'Begleichen']) assert.ok(!res.body.includes(gone), `${gone} is not shown to a household of one`);
  }));

test('the page title and the heading of the overview are the word the navigation uses', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { mara: 'en' });
    for (const [get, word] of [[asLuca, 'Übersicht'], [asMara, 'Overview']]) {
      const body = (await get('/')).body;
      assert.match(body, new RegExp(`<title>${word} · hushaut</title>`));
      assert.match(body, new RegExp(`<h1>${word}</h1>`));
      assert.match(body, new RegExp(`data-nav="overview"[^>]*title="${word}"`), 'the same word in the navigation');
    }
  }));

test('the onboarding card stays while there is no booking, marks the steps that are done, and goes once there are two members and a booking', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const state = async () => [...(await asLuca('/')).body.matchAll(/<li class="step" data-done="(true|false)">/g)].map(m => m[1]);
    assert.deepEqual(await state(), ['true', 'false', 'false'], 'two members, nothing booked');
    app.stores.household.setStart({ start_month: '2026-12', balances: { 1: 500, 2: -500 } }, { by: 1, now: NOW });
    assert.deepEqual(await state(), ['true', 'true', 'false']);
    const done = (await asLuca('/')).body;
    assert.match(done, /<span class="sr-only">Erledigt<\/span>/, 'a done step says so to a screen reader');
    sampleLedger(app.stores);
    assert.deepEqual(await state(), [], 'the card is gone');
    assert.ok(!(await asLuca('/')).body.includes('Einrichtung in drei Schritten'));
  }));

test('the onboarding card also shows for one member who has a booking', () =>
  withHome(async app => {
    app.members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    app.stores.expenses.create({
      client_id: clientId(), amount: 1000, purpose: 'Example_Solo', day: '2026-12-04', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1] },
    }, { by: 1, now: NOW });
    assert.deepEqual([...(await app.call('/')).body.matchAll(/data-done="(true|false)"/g)].map(m => m[1]), ['false', 'false', 'true']);
  }));

test('the balance receipt: the sentence for each side, the amount, the last bookings with who and when, and the total of the month', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app);
    sampleLedger(app.stores);
    const luca = (await asLuca('/')).body;
    assert.match(luca, /<p class="lead-text">Mara schuldet dir<\/p>/);
    assert.match(luca, /<div class="big-amount"><span class="amount pos">CHF 84\.20<\/span><\/div>/);
    const text = plain(luca);
    assert.match(text, /Example_Coop Du · gestern 45\.80/);
    assert.match(text, /Example_Migros Mara · Do 3\.12\. 23\.15/);
    assert.match(text, /Example_Strom Du · Mi 2\.12\. 190\.50/);
    assert.match(text, /Example_Internet Mara · Di 1\.12\. 59\.00/);
    assert.ok(!/Total Dezember 2026/.test(text), 'the receipt lists bookings across months, so it has no month total');
    assert.match(text, /Dieser Monat · Dezember 2026 Total CHF 318\.45/, 'the card of the month has it');
    assert.ok(luca.indexOf('Example_Coop') < luca.indexOf('Example_Migros') && luca.indexOf('Example_Migros') < luca.indexOf('Example_Strom'), 'newest first');
    assert.match(luca, /<a class="btn btn-primary" href="\/h\/1\/settle">Begleichen<\/a>/);
    assert.match(luca, /<a class="btn btn-secondary" href="\/h\/1\/expenses">Alle Ausgaben<\/a>/);
    assert.match(luca, /<span class="date">Samstag, 5\. Dezember<\/span>/);
    const mara = (await asMara('/')).body;
    assert.match(mara, /<p class="lead-text">Du schuldest Luca<\/p>/);
    assert.match(mara, /<span class="amount neg">CHF 84\.20<\/span>/);
    assert.match(plain(mara), /Example_Coop Luca · gestern 45\.80/);
  }));

test('the balance sentence has one key per case: even for two, and in total for more than two', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app, { luca: 'en' });
    sampleLedger(app.stores);
    settle(app.stores, { amount: 8420 });
    assert.match((await asLuca('/')).body, /<p class="lead-text">You are even<\/p>/);
    assert.match((await asLuca('/')).body, /<div class="big-amount"><span class="amount">CHF 0\.00<\/span><\/div>/);
    settle(app.stores, { amount: 2000 });
    assert.match((await asLuca('/')).body, /<p class="lead-text">You owe Mara<\/p>/);
    app.stores.members.add({ name: 'Noah', short: 'no', language: 'en' }, { by: 1, now: NOW });
    assert.match((await asLuca('/')).body, /<p class="lead-text">You owe in total<\/p>/, 'three active members');
    settle(app.stores, { from_member: 1, to_member: 2, amount: 5000 }, 1);
    assert.match((await asLuca('/')).body, /<p class="lead-text">You are owed in total<\/p>/);
  }));

/** The sentence and the amount that head the balance card of a page. */
const balanceHead = body => /<p class="lead-text">([^<]*)<\/p>\s*<div class="big-amount"><span class="amount[^"]*">([^<]*)<\/span>/.exec(body)?.slice(1);

test('a person who left with a balance: the two who stay are not told that the other one owes all of it', () =>
  withHome(async app => {
    // Luca reads English and Mara German, so each sentence is read from a page in one of the two languages.
    const { asLuca, asMara } = await twoMembers(app, { luca: 'en', mara: 'de' });
    const ctx = { by: 1, now: NOW };
    const { members, expenses } = app.stores;
    const nora = members.add({ name: 'Nora', short: 'NO', language: 'en' }, ctx);
    const book = (amount, people) => expenses.create({
      client_id: clientId(), amount, purpose: 'Example_Party', day: '2026-12-04', category: 'going_out', paid_by: 1, split: { mode: 'equal', members: people },
    }, ctx);
    const setActive = active => members.setActive(nora.id, { active, version: members.get(nora.id).version }, ctx);

    // Somebody who left with nothing open changes nothing: the balance is between the two who stay, and the sentence names the other one.
    setActive(false);
    book(10000, [1, 2]);
    assert.deepEqual(balanceHead((await asLuca('/')).body), ['Mara owes you', 'CHF 50.00']);
    assert.deepEqual(balanceHead((await asMara('/')).body), ['Du schuldest Luca', 'CHF 50.00']);

    // Luca pays 300.00 for the three of them and Nora leaves owing her 100.00. Luca is owed 250.00, of which Mara owes 150.00.
    setActive(true);
    book(30000, [1, 2, nora.id]);
    setActive(false);
    assert.deepEqual(app.stores.ledger.balances().map(row => row.balance), [25000, -15000, -10000]);
    for (const path of ['/', '/settle']) {
      assert.deepEqual(balanceHead((await asLuca(path)).body), ['You are owed in total', 'CHF 250.00'], `${path}: two people owe the sum, so no name stands in front of it`);
      assert.deepEqual(balanceHead((await asMara(path)).body), ['Du schuldest insgesamt', 'CHF 150.00'], `${path}: what Mara owes is not all that Luca is owed`);
    }
  }));

test('two people who left, one owed and one owing: the balances of the two who stay cancel, and still no name stands in front of the sum', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    const ctx = { by: 1, now: NOW };
    const { members, expenses, ledger } = app.stores;
    const [nora, noah, jan] = [['Nora', 'NR'], ['Noah', 'NH'], ['Jan', 'JA']].map(([name, short]) => members.add({ name, short, language: 'en' }, ctx).id);
    const book = (amount, payer, people) => expenses.create({
      client_id: clientId(), amount, purpose: 'Example_Party', day: '2026-12-04', category: 'going_out', paid_by: payer, split: { mode: 'equal', members: people },
    }, ctx);
    book(10000, 1, [noah, jan]);
    book(10000, nora, [2]);
    book(1000, nora, [noah]);
    for (const id of [nora, noah, jan]) members.setActive(id, { active: false, version: members.get(id).version }, ctx);
    assert.deepEqual(ledger.balances().map(row => row.balance), [10000, -10000, 11000, -6000, -5000]);
    // The ledger pays the largest debt to the largest credit: Mara's 100.00 go to Nora, and Luca gets his from Noah and Jan.
    assert.deepEqual(ledger.transfers().map(({ from, to }) => [from, to]), [[2, nora], [noah, 1], [jan, 1], [jan, nora]]);
    assert.deepEqual(balanceHead((await asLuca('/')).body), ['Du bekommst insgesamt', 'CHF 100.00']);
    assert.deepEqual(balanceHead((await asMara('/')).body), ['You owe in total', 'CHF 100.00']);
  }));

test('the balance sentences exist in both languages and say the same thing as the plan words them', () => {
  assert.equal(de['home.owes_you'], '{name} schuldet dir');
  assert.equal(de['home.you_owe'], 'Du schuldest {name}');
  assert.equal(de['home.even'], 'Ihr seid quitt');
  assert.equal(en['home.owes_you'], '{name} owes you');
  assert.equal(en['home.you_owe'], 'You owe {name}');
  assert.equal(en['home.even'], 'You are even');
});

test('"this month": the total, what each person paid, and the categories as bars, largest first', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    const body = (await asLuca('/')).body;
    const text = plain(body);
    assert.match(text, /Dieser Monat · Dezember 2026/);
    assert.match(text, /Total CHF 318\.45/);
    assert.match(text, /Bezahlt von Du 236\.30 Mara 82\.15/);
    const bars = [...body.matchAll(/<span class="bar-label">([^<]+)<\/span><span class="bar-value">([^<]+)<\/span><meter aria-hidden="true" min="0" max="(\d+)" value="(\d+)">/g)].map(m => m.slice(1));
    assert.deepEqual(bars, [['Fixkosten', "249.50", '31845', '24950'], ['Lebensmittel', '68.95', '31845', '6895']]);
  }));

test('the month shown is the household\'s current month: a booking of an earlier month is not in "this month"', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    app.stores.household.setStart({ start_month: '2026-11', balances: {} }, { by: 1, now: NOW });
    app.stores.expenses.create({ client_id: clientId(), amount: 1000, purpose: 'Example_Old', day: '2026-11-20', category: 'other', paid_by: 1, split: { mode: 'equal', members: [1, 2] } }, { by: 1, now: NOW });
    const body = (await asLuca('/')).body;
    assert.match(plain(body), /In diesem Monat gibt es noch keine Ausgabe\./);
    assert.match(plain(body), /Example_Old Du · Fr 20\.11\. 10\.00/, 'but the last bookings reach back to it');
  }));

test('recent changes say who did what to which booking, and a change by the viewer says you', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    const [internet, strom, migros] = sampleLedger(app.stores);
    const ctx = by => ({ by, now: NOW });
    app.stores.expenses.update(migros.id, { amount: 2400, purpose: 'Example_Migros', day: '2026-12-03', category: 'groceries', paid_by: 2, split: { mode: 'equal', members: [1, 2] }, version: 1 }, ctx(1));
    app.stores.expenses.remove(strom.id, { version: 1 }, ctx(2));
    app.stores.expenses.restore(strom.id, { version: 2 }, ctx(1));
    const made = settle(app.stores, { amount: 1050 });
    app.stores.settlements.update(made.id, { from_member: 2, to_member: 1, amount: 1100, day: '2026-12-05', way: 'bank', version: 1 }, ctx(1));
    app.stores.settlements.remove(made.id, { version: 2 }, ctx(2));
    app.stores.settlements.restore(made.id, { version: 3 }, ctx(1));
    assert.ok(internet);
    const german = plain((await asLuca('/')).body);
    const changes = german.slice(german.indexOf('Letzte Änderungen'));
    assert.match(changes, /Du hast einen Ausgleich über CHF 11\.00 wiederhergestellt/);
    assert.match(changes, /Mara hat einen Ausgleich über CHF 11\.00 gelöscht/);
    assert.match(changes, /Du hast einen Ausgleich über CHF 11\.00 geändert/);
    assert.match(changes, /Mara hat einen Ausgleich über CHF 10\.50 erfasst/);
    assert.match(changes, /Du hast «Example_Strom» wiederhergestellt/);
    assert.match(changes, /Mara hat «Example_Strom» gelöscht/);
    assert.match(changes, /Du hast «Example_Migros» geändert/);
    assert.ok(!changes.includes('Mara hat «Example_Migros» geändert'));
    const englishPage = (await asMara('/')).body;
    const english = plain(englishPage);
    assert.match(english, /Luca restored a settlement of CHF 11\.00/);
    assert.match(english, /You deleted a settlement of CHF 11\.00/);
    assert.match(english, /Luca changed “Example_Migros”/);
    assert.match(english, /You deleted “Example_Strom”/);
    assert.match(english, /Sat 5 Dec, 15:05/, 'when, in the household\'s zone');
    assert.match(englishPage, /<a href="\/h\/1\/expenses\/\d+">Luca restored “Example_Strom”<\/a>/, 'a change of an expense links to it');
    assert.match(englishPage, /<a href="\/h\/1\/settle">You deleted a settlement/, 'a change of a settlement links to the statement');
    assert.ok(!/<a href="[^"]*">Luca set the start balance/.test(englishPage), 'the start balance has no page of its own to link to');
    const rows = [...english.matchAll(/(?:Luca|You) (?:added|changed|deleted|restored|recorded|set)/g)];
    assert.equal(rows.length, 8, 'the list stops at eight');
  }));

test('a change by nobody in particular (the system) reads "Someone"', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    // The system (no person) books the expense, as fixed costs will from 0.5.0.
    app.stores.expenses.create({ client_id: clientId(), amount: 1000, purpose: 'Example_System', day: '2026-12-04', category: 'fixed', paid_by: 1, split: { mode: 'equal', members: [1, 2] } }, { by: null, now: NOW });
    const text = plain((await asLuca('/')).body);
    assert.match(text, /Jemand hat «Example_System» erfasst/);
  }));

test('what a person typed is shown as text on the overview and the statement', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    app.stores.members.add({ name: '<i>Noah</i>', short: 'no', language: 'de' }, { by: 1, now: NOW });
    app.stores.expenses.create({ client_id: clientId(), amount: 1000, purpose: '<script>x</script>"&', day: '2026-12-04', category: 'other', paid_by: 3, split: { mode: 'equal', members: [1, 2, 3] } }, { by: 1, now: NOW });
    for (const path of ['/', '/settle']) {
      const body = (await asLuca(path)).body;
      assert.ok(!body.includes('<script>x'), path);
      assert.ok(!body.includes('<i>Noah'), path);
      assert.ok(body.includes('&lt;i&gt;Noah&lt;/i&gt;'), path);
    }
    assert.ok((await asLuca('/')).body.includes('&lt;script&gt;x&lt;/script&gt;&quot;&amp;'));
  }));

test('the statement adds up: start balance, paid, share and settlements give the ledger\'s balance for everybody, at every step', () =>
  withHome(async app => {
    await twoMembers(app);
    const { stores } = app;
    const check = () => {
      const data = statementData(stores);
      for (const r of data.rows) assert.equal(r.carry + r.paid - r.share + r.sent - r.received, r.balance, `member ${r.member}`);
      assert.equal(data.rows.reduce((sum, r) => sum + r.balance, 0), 0);
      return data;
    };
    check();
    const [, strom] = sampleLedger(stores);
    const data = check();
    assert.deepEqual(data.rows.map(r => [r.member, r.carry, r.paid, r.share, r.balance]), [[1, 712, 23630, 15922, 8420], [2, -712, 8215, 15923, -8420]]);
    const payment = settle(stores, { amount: 3000 });
    assert.equal(check().rows[0].received, 3000);
    stores.expenses.remove(strom.id, { version: 1 }, { by: 1, now: NOW });
    check();
    stores.settlements.remove(payment.id, { version: 1 }, { by: 2, now: NOW });
    const after = check();
    assert.equal(after.rows[0].received, 0);
    assert.deepEqual(after.settlements, []);
    stores.members.add({ name: 'Noah', short: 'no', language: 'de' }, { by: 1, now: NOW });
    stores.expenses.create({ client_id: clientId(), amount: 1001, purpose: 'Example_Three', day: '2026-12-05', category: 'other', paid_by: 3, split: { mode: 'equal', members: [1, 2, 3] } }, { by: 3, now: NOW });
    check();
  }));

test('the statement receipt: the result, each person\'s lines, the settlements and the balances, the viewer first', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app);
    sampleLedger(app.stores);
    settle(app.stores, { amount: 3000 });
    const body = (await asLuca('/settle')).body;
    const text = plain(body);
    assert.match(text, /Abrechnung seit Dez\. 2026/);
    assert.match(text, /Mara schuldet dir CHF 54\.20/);
    assert.match(text, /Luca \(du\) Startsaldo plus 7\.12 Bezahlt 236\.30 Anteil minus 159\.22 Ausgleiche minus 30\.00/, 'Mara paid Luca, so Luca is owed 30.00 less');
    assert.match(text, /Mara Startsaldo minus 7\.12 Bezahlt 82\.15 Anteil minus 159\.23 Ausgleiche plus 30\.00/);
    assert.equal(body.match(/Erfasste Ausgleiche/g).length, 1, 'the settlements are listed once, in their card');
    assert.match(text, /Erfasste Ausgleiche Mara an Luca CHF 30\.00 Sa 5\.12\. · TWINT Bearbeiten/);
    assert.match(text, /Saldo Luca \(du\) plus 54\.20 Mara minus 54\.20/);
    assert.ok(body.indexOf('Luca (du)') < body.indexOf('>Mara<'), 'the viewer comes first');
    const mara = plain((await asMara('/settle')).body);
    assert.match(mara, /Du schuldest Luca CHF 54\.20/);
    assert.ok(mara.indexOf('Mara (du)') < mara.indexOf('Luca Startsaldo'), 'and for the other person, they come first');
  }));

test('how to settle: the open transfer for each side, with "copy amount", and one main button that proposes it', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app);
    sampleLedger(app.stores);
    const luca = (await asLuca('/settle')).body;
    assert.match(luca, /<span class="transfer-text">Mara zahlt dir<\/span>/);
    assert.match(luca, /Kopiere den Betrag und wähle in TWINT «Anfordern»/);
    assert.match(luca, /<button class="btn btn-secondary" type="button" data-copy data-amount="8420">Betrag kopieren<\/button>/);
    assert.match(luca, /<button class="btn btn-primary btn-block" type="button" id="settle-open" data-record data-from="2" data-to="1" data-amount="8420">Ausgleich erfassen<\/button>/);
    assert.equal(luca.match(/data-record/g).length, 1, 'one button records a settlement');
    assert.equal(luca.match(/<button[^>]*>Ausgleich erfassen</g).length, 1, 'and it is the only button of that name on the page');
    const how = luca.slice(luca.indexOf('So begleichen'), luca.indexOf('id="settle-list"'));
    assert.ok(how.includes('id="settle-open"'), 'in the card "how to settle"');
    assert.match(luca, /<p class="sr-only" id="copy-status" role="status"><\/p>/);
    const mara = (await asMara('/settle')).body;
    assert.match(mara, /<span class="transfer-text">Du zahlst Luca<\/span>/);
    assert.match(mara, /Wähle in TWINT «Senden» oder überweise per Bank/);
    assert.match(mara, /data-copy data-amount="8420"/, 'both sides can copy the amount');
    assert.match(mara, /Ändert nur den Saldo\. Die Ausgaben bleiben stehen\./);
  }));

test('at balance zero nothing is open, and the button proposes nothing: the dialog asks who paid whom', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const body = (await asLuca('/settle')).body;
    assert.match(body, /Es ist nichts offen\. Ihr seid quitt\./);
    assert.ok(!body.includes('class="transfer"'));
    assert.match(body, /<button class="btn btn-primary btn-block" type="button" id="settle-open" data-record>Ausgleich erfassen<\/button>/);
    assert.match(body, /Noch kein Ausgleich/);
    assert.match(body, /<option value="" >|<option value="">Wähle eine Person<\/option>/);
  }));

test('with three people the main button proposes the transfer that involves the viewer, and a third party reads "A pays B"', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const { stores } = app;
    stores.members.add({ name: 'Noah', short: 'no', language: 'de' }, { by: 1, now: NOW });
    // Noah paid 90.00 for all three: Luca and Mara each owe 30.00, Noah is owed 60.00.
    stores.expenses.create({ client_id: clientId(), amount: 9000, purpose: 'Example_Trip', day: '2026-12-04', category: 'other', paid_by: 3, split: { mode: 'equal', members: [1, 2, 3] } }, { by: 3, now: NOW });
    const body = (await asLuca('/settle')).body;
    assert.match(body, /<span class="transfer-text">Du zahlst Noah<\/span>/);
    assert.match(body, /<span class="transfer-text">Mara zahlt Noah<\/span>/);
    assert.match(body, /id="settle-open" data-record data-from="1" data-to="3" data-amount="3000">/);
    assert.equal(body.match(/<li class="transfer">/g).length, 2);
    assert.equal(body.match(/<option value="3">Noah<\/option>/g).length, 2, 'Noah can be picked on both sides');
  }));

test('the list of settlements: newest first, with the values the dialog needs, edit and delete for each', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    const first = settle(app.stores, { amount: 1000, day: '2026-12-03', way: 'bank' });
    const second = settle(app.stores, { amount: 2000, day: '2026-12-05', way: 'cash' });
    const body = (await asLuca('/settle')).body;
    const list = body.slice(body.indexOf('<ul class="settlements">'), body.indexOf('</ul>', body.indexOf('<ul class="settlements">')));
    assert.ok(list.indexOf(`data-id="${second.id}"`) < list.indexOf(`data-id="${first.id}"`), 'newest day first');
    assert.match(list, new RegExp(`<button class="btn btn-quiet" type="button" data-edit data-id="${second.id}" data-version="1" data-from="2" data-to="1" data-amount="2000" data-day="2026-12-05" data-way="cash">Bearbeiten<span class="sr-only"> Mara an Luca</span></button>`));
    assert.match(list, new RegExp(`<button class="btn btn-quiet" type="button" data-remove data-id="${first.id}" data-version="1">Löschen<span class="sr-only"> Mara an Luca</span></button>`));
    assert.match(plain(list), /Mara an Luca CHF 20\.00 Sa 5\.12\. · Bar/);
    assert.match(plain(list), /Mara an Luca CHF 10\.00 Do 3\.12\. · Bank/);
  }));

test('a deleted settlement shows "Deleted. Undo" through ?undo=, with the version to restore, and only then', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    const made = settle(app.stores);
    const gone = app.stores.settlements.remove(made.id, { version: 1 }, { by: 2, now: NOW });
    const changes = () => app.db.get('SELECT total_changes() AS n').n;
    const before = changes();
    const body = (await asLuca(`/settle?undo=${made.id}`)).body;
    assert.match(body, new RegExp(`<div class="undo" id="undo" data-id="${made.id}" data-version="${gone.version}"><div class="banner banner-undo" role="status"><p class="banner-text">Gelöscht\\.</p><button type="button" class="banner-action" id="undo-restore">Rückgängig</button></div></div>`));
    assert.equal(changes(), before, 'a GET changes nothing');
    const live = settle(app.stores);
    for (const wanted of [String(live.id), '9999', '0', '01', '1e3', '-1', 'abc', '', `${made.id}%20`, '1'.repeat(30)]) {
      const res = await asLuca(`/settle?undo=${wanted}`);
      assert.equal(res.status, 200, wanted);
      assert.ok(!res.body.includes('id="undo"'), `no undo for ${wanted}`);
    }
  }));

test('the dialog holds the people, the way, the day and every text a state needs, in both languages', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    const german = (await asLuca('/settle')).body;
    assert.match(german, /<dialog class="dialog" id="settle-dialog" aria-labelledby="settle-title" data-title-new="Ausgleich erfassen" data-title-edit="Ausgleich bearbeiten">/);
    assert.match(german, /<form id="settle-form" novalidate data-msg-network="[^"]+" data-msg-timeout="[^"]+" data-msg-server="[^"]+" data-msg-expired="[^"]+" data-msg-reload="Neu laden" data-today="2026-12-05" data-msg-amount="Diesen Betrag kann die App nicht lesen\. Schreibe ihn wie 84\.20\." data-msg-anyway="Trotzdem speichern">/);
    assert.match(german, /<select id="from_member" name="from_member"[^>]*>\s*<option value="">Wähle eine Person<\/option><option value="1">Luca<\/option><option value="2">Mara<\/option><\/select>/);
    assert.match(german, /<select id="to_member" name="to_member"/);
    assert.match(german, /<input id="amount" name="amount" aria-describedby="amount-error" inputmode="decimal" autocomplete="off" required class="input-amount" type="text">/);
    assert.match(german, /<input id="day" name="day" aria-describedby="day-hint day-error" required type="date" value="2026-12-05">/);
    assert.match(german, /<button type="button" aria-pressed="true" data-way="twint">TWINT<\/button>\s*<button type="button" aria-pressed="false" data-way="bank">Bank<\/button>\s*<button type="button" aria-pressed="false" data-way="cash">Bar<\/button>/);
    assert.match(german, /<input type="hidden" id="way" name="way" value="twint">/);
    assert.match(german, /<p class="field-error" id="way-error" aria-live="polite" hidden><\/p>/);
    assert.match(german, /<div class="banner" data-banner role="alert" hidden><\/div>\s*<div class="dialog-actions">/);
    assert.match(german, /<script type="module" src="\/static\/0\.0\.0-test\/settle\.js"><\/script>/);
    const english = (await asMara('/settle')).body;
    assert.match(english, /data-title-new="Record settlement" data-title-edit="Edit settlement"/);
    assert.match(english, /data-way="cash">Cash<\/button>/);
    assert.match(english, /data-msg-copied="Amount copied" data-msg-copy-failed="Copying does not work here\. Write the amount down\."/);
  }));

test('a person who moved out can still be shown in a settlement they are in, but cannot be picked for a new one', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const noah = app.stores.members.add({ name: 'Noah', short: 'no', language: 'de' }, { by: 1, now: NOW });
    settle(app.stores, { from_member: noah.id, to_member: 1 }, 1);
    app.db.run('UPDATE member SET active = 0 WHERE id = ?', noah.id);
    const body = (await asLuca('/settle')).body;
    assert.match(body, /Noah an Luca/);
    assert.equal(body.match(/<option value="3">Noah<\/option>/g).length, 2, 'named by a settlement, so the edit can keep him');
    app.db.run('DELETE FROM settlement');
    assert.ok(!(await asLuca('/settle')).body.includes('<option value="3">'), 'no settlement names him: he is not offered');
  }));

test('the statement in English: head, lines and the sentence', () =>
  withHome(async app => {
    const { asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    sampleLedger(app.stores);
    const text = plain((await asMara('/settle')).body);
    assert.match(text, /Statement since Dec 2026/);
    assert.match(text, /You owe Luca CHF 84\.20/);
    assert.match(text, /Mara \(you\) Start balance minus 7\.12 Paid 82\.15 Share minus 159\.23 Settlements 0\.00/);
    assert.match(text, /How to settle Luca is owed|How to settle You pay Luca CHF 84\.20/);
    assert.match(text, /No settlement yet/);
    assert.match(text, /Only changes the balance\. The expenses stay as they are\./);
  }));

test('the export page links the three downloads and goes back to "more"; the statement and the export carry the frame', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    const body = (await asLuca('/more/export')).body;
    assert.match(body, /<h1>Daten exportieren<\/h1>/);
    assert.match(body, /<a class="back" href="\/h\/1\/more"/);
    for (const href of ['/export/expenses.csv', '/export/settlements.csv', '/export/hushaut.json']) assert.match(body, new RegExp(`<a class="btn btn-secondary" href="/h/1${href.replace(/\./g, '\\.')}" download>`), href);
    assert.match(body, /Die Dateien enthalten keine E-Mail-Adressen\./);
    assert.match(body, /data-nav="more" href="\/h\/1\/more" aria-current="true"/);
    const settle = (await asLuca('/settle')).body;
    assert.match(settle, /data-nav="settle" href="\/h\/1\/settle" aria-current="page"/);
    assert.match(settle, /<title>Abrechnung · hushaut<\/title>/);
    assert.ok(!/ style=|<style|\son[a-z]+=/.test(settle + body));
  }));

test('a GET of every page of the money part changes nothing', () =>
  withHome(async app => {
    const { asLuca } = await twoMembers(app);
    sampleLedger(app.stores);
    const gone = settle(app.stores);
    app.stores.settlements.remove(gone.id, { version: 1 }, { by: 2, now: NOW });
    const changes = () => app.db.get('SELECT total_changes() AS n').n;
    const before = changes();
    for (const path of ['/', '/settle', `/settle?undo=${gone.id}`, '/more/export', '/export/expenses.csv', '/export/settlements.csv', '/export/hushaut.json']) {
      assert.equal((await asLuca(path)).status, 200, path);
      assert.equal((await asLuca(path, { method: 'HEAD' })).status, 200, path);
    }
    assert.equal(changes(), before);
    assert.deepEqual(app.stores.ledger.check(), []);
    assert.ok(LUCA);
  }));

test('the start balance is a change too: "You set the start balance" for the one who set it, a name for the other', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { luca: 'de', mara: 'en' });
    app.stores.household.setStart({ start_month: '2026-12', balances: { 1: 500, 2: -500 } }, { by: 1, now: NOW });
    assert.match(plain((await asLuca('/')).body), /Du hast das Startsaldo gesetzt/);
    assert.match(plain((await asMara('/')).body), /Luca set the start balance/);
  }));

test('?closed= adds the moved-date notice after a save, only for a valid month before the open one, and the dialog hints at it', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { mara: 'en' });
    const open = app.db.get('SELECT open_month FROM household').open_month;
    const [year, month] = open.split('-').map(Number);
    const earlier = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
    assert.match((await asMara(`/settle?saved=1&closed=${earlier}`)).body, /is closed\. The payment is dated /);
    assert.match((await asLuca(`/settle?saved=1&closed=${earlier}`)).body, /ist abgeschlossen\. Die Zahlung ist auf den /);
    for (const query of [`saved=1&closed=${open}`, 'saved=1&closed=9999-12', 'saved=1&closed=x', 'saved=1&closed=2026-13', 'saved=1&closed=', `closed=${earlier}`]) {
      assert.ok(!(await asMara(`/settle?${query}`)).body.includes('is closed.'), query);
    }
    assert.match((await asMara('/settle')).body, /Months before .* are closed\. An earlier date is booked on /);
  }));

test('a household of one gets a short notice with a link to the members on /settle, and nothing to settle', () =>
  withHome(async ({ call, members }) => {
    members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
    const body = (await call('/settle')).body;
    assert.match(body, /Zum Ausgleichen braucht der Haushalt mindestens zwei Personen\./);
    assert.match(body, /<a class="banner-action" href="\/h\/1\/more\/admin">Personen verwalten<\/a>/);
    for (const gone of ['settle-open', 'settle-dialog', 'data-record', 'Ihr seid quitt', 'Luca (du)', 'settle.js']) assert.ok(!body.includes(gone), `${gone} is not offered to a household of one`);
  }));

test('after a save the statement says "Saved" (?saved=1) and only then, and a GET changes nothing', () =>
  withHome(async app => {
    const { asLuca, asMara } = await twoMembers(app, { mara: 'en' });
    const before = app.db.get('SELECT total_changes() AS n').n;
    assert.match((await asLuca('/settle?saved=1')).body, /<div class="banner banner-info" role="status"><p class="banner-text">Gespeichert\.<\/p><\/div>/);
    assert.match((await asMara('/settle?saved=1')).body, /<p class="banner-text">Saved\.<\/p>/);
    for (const query of ['', '?saved=0', '?saved=', '?saved=yes']) assert.ok(!(await asLuca(`/settle${query}`)).body.includes('Gespeichert.'), query);
    assert.equal(app.db.get('SELECT total_changes() AS n').n, before);
  }));
