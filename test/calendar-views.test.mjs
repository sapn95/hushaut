// What the month view, the agenda and the day panel show: an evening that runs
// past midnight is one chip on its start day, an event over several days says
// where it starts and ends, each person has a colour and a name for it, and the
// subscription page offers the way in without ever holding the link.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LUCA, MARA, withHome } from './fixtures/app.mjs';
import { token } from './fixtures/access.mjs';
import { badges, byDay, hueMap, relativeLabel, timeText, weekNumber, weekSlots } from '../src/web/pages/calendar-parts.mjs';

const jwt = token({ email: LUCA });
const jwtMara = token({ email: MARA });

const body = (over = {}) => ({
  client_id: `views-test-event-${Math.random().toString(36).slice(2, 12)}`, title: 'Example_Event', start_day: '2026-12-10', end_day: over.start_day ?? '2026-12-10', ...over,
});

function people(members) {
  members.create({ email: LUCA, name: 'Luca', short: 'LU', language: 'de' });
  members.create({ email: MARA, name: 'Mara', short: 'MA', language: 'en' });
}

const create = async (call, over) => {
  const res = await call('/api/events', { method: 'POST', jwt, body: body(over) });
  assert.equal(res.status, 201, res.body);
  return JSON.parse(res.body);
};

/** The card of the selected day: what follows the `cal-day` wrapper. */
const panel = html => html.slice(html.indexOf('<div class="cal-day">'));
/** The grid without the panel. */
const grid = html => html.slice(html.indexOf('<table class="cal-grid">'), html.indexOf('</table>'));

const evening = { title: 'Example_Evening', start_day: '2026-12-08', end_day: '2026-12-09', start_time: '16:00', end_time: '02:00', recurrence: 'weekly' };

test('a weekly Tuesday evening that ends at 02:00 is one chip on each Tuesday and nothing on the Wednesday', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, evening);
    const html = (await call('/calendar?month=2026-12&day=2026-12-09', { jwt: jwtMara })).body;
    const cells = grid(html);
    // Four Tuesdays in December: 8, 15, 22, 29, each with the start time and the title.
    assert.equal([...cells.matchAll(/<span class="cal-t">16:00<\/span><\/span><span class="cal-chip-text">Example_Evening<\/span>/g)].length, 4);
    assert.match(cells, /aria-label="Tue 8 Dec 2026, events: 1"/);
    assert.match(cells, /aria-label="Wed 9 Dec 2026, events: 0"/);
    assert.doesNotMatch(cells, /02:00/);
    assert.doesNotMatch(panel(html), /Example_Evening/, 'the Wednesday panel has no row');
    assert.match(panel(html), /Nothing planned on this day\./);
    assert.doesNotMatch(html, />-02:00</);
  });
});

test('the Tuesday panel and the agenda show the whole range with the mark and the words for the next day', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, evening);
    const tuesday = panel((await call('/calendar?month=2026-12&day=2026-12-08', { jwt: jwtMara })).body);
    assert.match(tuesday, /<span class="cal-time">16:00-02:00<span class="cal-next" aria-hidden="true">\+1<\/span><span class="sr-only"> ends the next day<\/span><\/span>/);
    const agenda = (await call('/calendar/agenda?from=2026-12-08', { jwt: jwtMara })).body;
    assert.match(agenda, /16:00-02:00<span class="cal-next"/);
    assert.equal([...agenda.matchAll(/class="cal-day-title"/g)].length, 9, 'a Tuesday evening is one heading of nine, not two');
    assert.doesNotMatch(agenda, /Wednesday, 9 December/);
    const german = panel((await call('/calendar?month=2026-12&day=2026-12-08', { jwt })).body);
    assert.match(german, /endet am nächsten Tag/);
  });
});

test('an event that ends in the morning, or two days later, shows on each of its days and says where it starts and ends', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Trip', start_day: '2026-12-10', end_day: '2026-12-12', start_time: '16:00', end_time: '11:00' });
    await create(call, { title: 'Example_Late', start_day: '2026-12-16', end_day: '2026-12-17', start_time: '22:00', end_time: '06:00' });
    const rows = async day => panel((await call(`/calendar?month=2026-12&day=${day}`, { jwt: jwtMara })).body);
    const first = await rows('2026-12-10');
    assert.match(first, /<span class="cal-time">from 16:00<\/span>/);
    assert.match(first, /Day 1 of 3/);
    const middle = await rows('2026-12-11');
    assert.match(middle, /<span class="cal-time">All day<\/span>/);
    assert.match(middle, /Day 2 of 3/);
    const last = await rows('2026-12-12');
    assert.match(last, /<span class="cal-time">until 11:00<\/span>/);
    assert.match(last, /Day 3 of 3/);
    assert.doesNotMatch(last, />-11:00</);
    // 06:00 is not "before 06:00": that one is a morning of its own.
    assert.match(await rows('2026-12-16'), /from 22:00/);
    assert.match(await rows('2026-12-17'), /until 06:00/);
  });
});

test('a bar over several days has a start, middle and end piece, and the chips of the week keep their line', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Holiday', start_day: '2026-12-15', end_day: '2026-12-17', start_time: null });
    await create(call, { title: 'Example_Single', start_day: '2026-12-16' });
    const cells = grid((await call('/calendar?month=2026-12&day=2026-12-16', { jwt: jwtMara })).body);
    assert.match(cells, /cal-chip cal-cat-other cal-bar cal-start[^"]*"><span class="cal-chip-text"><span class="cal-chip-icon">[\s\S]*?<\/span>Example_Holiday<\/span>/);
    assert.match(cells, /cal-chip cal-cat-other cal-bar cal-middle">&nbsp;/);
    assert.match(cells, /cal-chip cal-cat-other cal-bar cal-end">&nbsp;/);
    // On the middle day the single event comes after the bar's line, and the day's chip order is bar then single.
    const wednesday = cells.slice(cells.indexOf('day=2026-12-16'), cells.indexOf('day=2026-12-17'));
    assert.ok(wednesday.indexOf('cal-middle') < wednesday.indexOf('Example_Single'));
    // An all-day event of one day is a bar of its own with rounded ends.
    await create(call, { title: 'Example_Day', start_day: '2026-12-20', start_time: null });
    assert.match(grid((await call('/calendar?month=2026-12', { jwt: jwtMara })).body), /cal-bar cal-single">[\s\S]*?Example_Day<\/span>/);
  });
});

test('a bar that goes on into the next week writes its title again on the Monday and is cut square there', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Long', start_day: '2026-12-12', end_day: '2026-12-15', start_time: null });
    const cells = grid((await call('/calendar?month=2026-12', { jwt: jwtMara })).body);
    assert.match(cells, /cal-bar cal-start[^"]*">[\s\S]*?Example_Long/, 'Saturday');
    assert.match(cells, /cal-bar cal-middle cal-on-after">&nbsp;/, 'Sunday');
    assert.match(cells, /cal-bar cal-middle cal-from-before[^"]*">[\s\S]*?Example_Long/, 'Monday');
    assert.match(cells, /cal-bar cal-end">&nbsp;/, 'Tuesday');
  });
});

test('a chip has the colour of its category and the initials of its people at the end: one or two badges, "+n" past two, none for everybody', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    members.create({ email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'de' });
    await create(call, { title: 'Example_Luca', category: 'appointment', members: [1], start_time: '09:00', end_time: '10:00' });
    await create(call, { title: 'Example_Mara', category: 'outing', members: [2], start_time: '09:00', end_time: '10:00' });
    await create(call, { title: 'Example_Both', category: 'city', members: [1, 2], start_time: '09:00', end_time: '10:00' });
    await create(call, { title: 'Example_Three', category: 'holiday', members: [1, 2, 3], start_time: '09:00', end_time: '10:00' });
    await create(call, { title: 'Example_Nobody', start_day: '2026-12-11', start_time: '09:00', end_time: '10:00' });
    const html = (await call('/calendar?month=2026-12&day=2026-12-10', { jwt: jwtMara })).body;
    // The text of one chip: from its opening tag to the next one.
    const chip = title => grid(html).split('<span class="cal-chip ').find(part => part.includes(title)) ?? '';
    assert.match(chip('Example_Luca'), /cal-cat-appointment cal-timed/);
    assert.match(chip('Example_Luca'), /<span class="cal-badges" aria-hidden="true"><span class="cal-badge cal-hue-blue">LU<\/span><\/span><\/span><span class="cal-chip-text">Example_Luca<\/span><\/span>$/);
    assert.match(chip('Example_Mara'), /cal-cat-outing cal-timed[\s\S]*cal-badge cal-hue-green">MA</);
    assert.match(chip('Example_Both'), /cal-cat-city[\s\S]*cal-hue-blue">LU<\/span><span class="cal-badge cal-hue-green">MA<\/span><\/span><\/span><span class="cal-chip-text">Example_Both<\/span><\/span>$/);
    assert.match(chip('Example_Three'), /cal-hue-green">MA<\/span><span class="cal-badge cal-badge-more">\+1<\/span>/);
    assert.match(chip('Example_Nobody'), /cal-cat-other cal-timed/);
    assert.doesNotMatch(chip('Example_Nobody'), /cal-badge/);
    // The panel row carries the icon, the time, the title as the link of the whole card, and the people by name for a screen reader.
    assert.match(panel(html), /<li class="cal-row cal-cat-outing" data-cat="outing">\s*<span class="cal-kind" role="img" aria-label="Going out">[\s\S]*?<a class="cal-title" href="\/h\/1\/calendar\/\d+">Example_Mara<\/a>[\s\S]*?<span class="cal-who"><span class="cal-badges" aria-hidden="true"><span class="cal-badge cal-hue-green">MA<\/span><\/span><span class="sr-only">Mara<\/span><\/span>/);
    // A phone shows the icon of the category, a shape and not a colour alone.
    assert.match(html, /<span class="cal-dot cal-cat-appointment"><svg class="icon"[^>]*><circle cx="12" cy="12" r="8"><\/circle>/);
  });
});

test('a phone cell shows up to three kind icons, and from the fourth event on two icons and the count of the rest', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    for (const category of ['appointment', 'outing', 'city']) await create(call, { title: `Example_${category}`, category, start_day: '2026-12-10', start_time: '09:00', end_time: '10:00' });
    await create(call, { title: 'Example_Other', category: 'holiday', start_day: '2026-12-11', start_time: '09:00', end_time: '10:00' });
    const cells = (await call('/calendar?month=2026-12&day=2026-12-10', { jwt: jwtMara })).body;
    const dots = (html, day) => html.split(`&amp;day=2026-12-${day}" aria-label=`)[1].split('<span class="cal-chips"')[0];
    // Three events: three icons, no count.
    assert.equal([...dots(cells, 10).matchAll(/class="cal-dot /g)].length, 3);
    assert.doesNotMatch(dots(cells, 10), /cal-dots-n/);
    await create(call, { title: 'Example_Fourth', category: 'other', start_day: '2026-12-10', start_time: '12:00', end_time: '13:00' });
    await create(call, { title: 'Example_Fifth', category: 'other', start_day: '2026-12-10', start_time: '13:00', end_time: '14:00' });
    const more = dots((await call('/calendar?month=2026-12&day=2026-12-10', { jwt: jwtMara })).body, 10);
    assert.equal([...more.matchAll(/class="cal-dot /g)].length, 2);
    assert.match(more, /<span class="cal-dots-n">\+3<\/span>/);
  });
});

test('a timed chip has the time and the people on a line of their own above the title', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Both', members: [1, 2], start_time: '09:00', end_time: '10:00' });
    const html = (await call('/calendar?month=2026-12&day=2026-12-10', { jwt: jwtMara })).body;
    assert.match(grid(html), /<span class="cal-chip-head"><span class="cal-chip-icon">[\s\S]*?<\/span><span class="cal-t">09:00<\/span><span class="cal-badges"[\s\S]*?<\/span><\/span><\/span><span class="cal-chip-text">Example_Both<\/span>/);
  });
});

test('the title of a bar that reaches its last piece in the week leaves room for the people there, one without people does not', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_With', start_day: '2026-12-08', end_day: '2026-12-10', members: [1, 2] });
    await create(call, { title: 'Example_Without', start_day: '2026-12-15', end_day: '2026-12-17' });
    const html = (await call('/calendar?month=2026-12&day=2026-12-10', { jwt: jwtMara })).body;
    const chip = title => grid(html).split('<span class="cal-chip ').find(part => part.includes(title)) ?? '';
    assert.match(chip('Example_With'), /^cal-cat-other cal-bar cal-start cal-run cal-run-3 cal-run-who"/);
    assert.match(chip('Example_Without'), /^cal-cat-other cal-bar cal-start cal-run cal-run-3"/);
  });
});

test('the filter row holds a chip for each category in the shown days and each person, and replaces the legend', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Luca', category: 'appointment', members: [1], start_time: '09:00', end_time: '10:00' });
    await create(call, { title: 'Example_Out', category: 'outing' });
    const html = (await call('/calendar?month=2026-12&day=2026-12-10', { jwt: jwtMara })).body;
    assert.doesNotMatch(html, /cal-legend|cal-swatch/);
    const row = html.slice(html.indexOf('<div class="cal-filter"'), html.indexOf('<div class="cal-frame">'));
    assert.match(row, /aria-label="Categories and people"/);
    // Only the categories that occur: appointment and going out, in the order of the list; and both people.
    assert.deepEqual([...row.matchAll(/data-filter="(cat:[a-z]+)"/g)].map(m => m[1]), ['cat:appointment', 'cat:outing']);
    assert.deepEqual([...row.matchAll(/data-filter="(who:\d+)"/g)].map(m => m[1]), ['who:1', 'who:2']);
    assert.match(row, /<a class="cal-fchip cal-cat-appointment" role="button" aria-pressed="false" data-filter="cat:appointment" href="\/h\/1\/calendar\?month=2026-12&amp;day=2026-12-10&amp;cat=appointment">[\s\S]*?<span>Appointment<\/span><\/a>/);
    assert.match(row, /<a class="cal-fchip cal-hue-blue" role="button" aria-pressed="false" data-filter="who:1"[^>]*>[\s\S]*?cal-badge" aria-hidden="true">LU<\/span><span>Luca<\/span>/);
    assert.doesNotMatch(row, /cal-freset/, 'no filter, nothing to reset');
  });
});

test('a day with more events than lines says how many are left, and every day has a way to add an event on it', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    for (let n = 0; n < 6; n += 1) await create(call, { title: `Example_Many_${n}`, start_time: `0${n + 1}:00`, end_time: `0${n + 1}:30` });
    const html = (await call('/calendar?month=2026-12&day=2026-12-10', { jwt: jwtMara })).body;
    assert.match(html, /<span class="cal-more">\+2 more<\/span>/);
    assert.equal([...html.matchAll(/Example_Many_/g)].length, 4 + 6, 'four chips in the grid and six rows in the panel');
    assert.match(panel(html), /<a class="btn btn-secondary btn-block" href="\/h\/1\/calendar\/new\?day=2026-12-10" aria-label="New event on Thursday, 10 December">New event<\/a>/);
    // An empty day gets the same action as the main one.
    const empty = (await call('/calendar?month=2026-12&day=2026-12-11', { jwt: jwtMara })).body;
    assert.match(panel(empty), /<a class="btn btn-primary btn-block" href="\/h\/1\/calendar\/new\?day=2026-12-11" aria-label="New event on Friday, 11 December">New event<\/a>/);
    assert.match(empty, /class="cal-cell cal-empty"[^>]*href="[^"]*day=2026-12-11"|class="cal-cell[^"]*cal-empty[^"]*" href="[^"]*day=2026-12-11"/);
  });
});

test('the agenda names today and tomorrow, shows the place and says whom an event is for', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Now', start_day: '2026-12-05', place: 'Example_Place', members: [1] });
    await create(call, { title: 'Example_Next', start_day: '2026-12-06' });
    await create(call, { title: 'Example_Later', start_day: '2026-12-09' });
    const html = (await call('/calendar/agenda', { jwt: jwtMara })).body;
    assert.match(html, /<h2 class="cal-day-title" id="day-2026-12-05">Saturday, 5 December<\/h2><span class="cal-rel">Today<\/span>/);
    assert.match(html, /<h2 class="cal-day-title" id="day-2026-12-06">Sunday, 6 December<\/h2><span class="cal-rel">Tomorrow<\/span>/);
    assert.match(html, /<div class="cal-day-head"><h2 class="cal-day-title" id="day-2026-12-09">Wednesday, 9 December<\/h2><\/div>/);
    assert.match(html, /<span class="cal-meta cal-place">Example_Place<\/span>/);
    assert.match(html, /<span class="cal-badge cal-hue-blue">LU<\/span>/);
    assert.match((await call('/calendar/agenda', { jwt })).body, /<span class="cal-rel">Heute<\/span>[\s\S]*<span class="cal-rel">Morgen<\/span>/);
    // Seen from the next day, the day before is yesterday.
    assert.match((await call('/calendar/agenda?from=2026-12-04', { jwt: jwtMara })).body, /Saturday, 5 December<\/h2><span class="cal-rel">Today<\/span>/, 'today is still the 5th');
  });
});

test('the subscription page is reached from the calendar, explains each app folded away, and holds no address of any app', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    assert.match((await call('/calendar', { jwt: jwtMara })).body, /href="\/h\/1\/calendar\/feed">Show in my phone&#39;s calendar<\/a>/);
    assert.match((await call('/calendar', { jwt })).body, /href="\/h\/1\/calendar\/feed">Im Handy-Kalender anzeigen<\/a>/);
    const before = await call('/calendar/feed', { jwt: jwtMara });
    assert.equal(before.headers['cache-control'], 'no-store');
    const details = [...before.body.matchAll(/<details class="cal-help">/g)];
    assert.equal(details.length, 4, 'Google, Apple, Outlook and any other app');
    assert.doesNotMatch(before.body, /<details[^>]* open/);
    assert.match(before.body, /Do not use &quot;Upload from file&quot;/);
    assert.match(before.body, /every several hours/);
    assert.match(before.body, /Other calendars/);
    assert.match(before.body, /shown only once/);
    for (const id of ['sub-google', 'sub-apple', 'sub-outlook-live', 'sub-outlook-work']) assert.match(before.body, new RegExp(`<a class="btn btn-primary cal-sub" id="${id}"`), id);
    // The buttons that open another site carry the secret: no opener, no referrer. The Apple one opens an app.
    for (const id of ['sub-google', 'sub-outlook-live', 'sub-outlook-work']) {
      assert.match(before.body, new RegExp(`id="${id}" target="_blank" rel="noopener noreferrer"`), id);
    }
    assert.doesNotMatch(before.body, /id="sub-apple" target/);
    // The steps tell a member without a link to make one first.
    assert.match(before.body, /First create the link above/);
    // The buttons have no address on the server, and the block that holds them is hidden.
    assert.doesNotMatch(before.body, /calendar\.google\.com|addfromweb|webcal:/);
    assert.match(before.body, /<div class="cal-result" id="feed-result" hidden>/);
    assert.match(before.body, /id="feed-lost" hidden/, 'no link yet: no "lost" note');
    const made = await call('/api/calendar/feed', { method: 'POST', jwt: jwtMara, body: {} });
    const { token: secret } = JSON.parse(made.body);
    const after = await call('/calendar/feed', { jwt: jwtMara });
    assert.equal(after.headers['cache-control'], 'no-store');
    assert.doesNotMatch(after.body, /id="feed-lost" hidden/, 'a link that is on and not at hand offers a new one');
    assert.match(after.body, /Create a new link/);
    assert.ok(!after.body.includes(secret));
    assert.doesNotMatch(after.body, /calendar\.google\.com|addfromweb|webcal:/);
  });
});

test('the German subscription page has the same buttons and the steps in du-form', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    const html = (await call('/calendar/feed', { jwt })).body;
    assert.match(html, /Google Kalender auf einem Android-Handy/);
    assert.match(html, /Nimm nicht «Aus Datei hochladen»/);
    assert.match(html, /Neuen Link erstellen/);
    assert.match(html, /Ein Abo zeigt diesen Kalender/);
  });
});

test('the colour of a member follows the place among the household, and the badges are the initials in that colour', () => {
  const six = [1, 2, 3, 4, 5, 6, 7].map(id => ({ id, short: `M${id}`, name: `Example_${id}` }));
  const hues = hueMap(six);
  assert.deepEqual(six.map(m => hues.get(m.id)), ['blue', 'green', 'violet', 'teal', 'rose', 'olive', 'blue']);
  const people = { shorts: new Map(six.map(m => [m.id, m.short])), hues, names: new Map(six.map(m => [m.id, m.name])) };
  assert.equal(badges({ members: [] }, people), '', 'everybody has no badge');
  assert.match(badges({ members: [3] }, people), /^<span class="cal-badges" aria-hidden="true"><span class="cal-badge cal-hue-violet">M3<\/span><\/span><span class="sr-only">Example_3<\/span>$/);
  assert.match(badges({ members: [1, 2, 3, 4] }, people), /cal-hue-blue">M1<\/span><span class="cal-badge cal-hue-green">M2<\/span><span class="cal-badge cal-badge-more">\+2<\/span>/);
  assert.doesNotMatch(badges({ members: [1] }, { ...people, hidden: true }), /sr-only/, 'in a hidden chip the names are not repeated');
});

test('the week number is the ISO one, across the turn of the year', () => {
  assert.deepEqual(['2026-12-07', '2026-12-28', '2027-01-04', '2027-01-01', '2021-01-03', '2024-12-30', '2026-01-01'].map(weekNumber), [50, 53, 1, 53, 53, 1, 1]);
});

test('members whose ids are far apart, as in a database of many households, still get different colours', () => {
  // Ids 1 and 7 would both be blue if the colour followed the id.
  const hues = hueMap([{ id: 7 }, { id: 1 }, { id: 14 }]);
  assert.equal(new Set([1, 7, 14].map(id => hues.get(id))).size, 3);
  assert.deepEqual([1, 7, 14].map(id => hues.get(id)), ['blue', 'green', 'violet']);
});

test('a switched-off member keeps the badge colour of their events and a filter chip while those are shown, and loses it when none is', async () => {
  await withHome(async ({ call, members }) => {
    people(members);
    await create(call, { title: 'Example_Mara', members: [2], start_time: '09:00', end_time: '10:00' });
    const res = await call('/api/members/2/active', { method: 'POST', jwt, body: { active: false, version: 1 } });
    assert.equal(res.status, 200, res.body);
    const shown = (await call('/calendar?month=2026-12&day=2026-12-10', { jwt })).body;
    assert.match(shown, /cal-badge cal-hue-green">MA</);
    assert.match(shown, /data-filter="who:2"[^>]*>[\s\S]*?<span>Mara<\/span>/);
    const empty = (await call('/calendar?month=2027-03', { jwt })).body;
    assert.doesNotMatch(empty, /<span>Mara<\/span>/);
  });
});

test('relative labels name yesterday, today and tomorrow and nothing else', () => {
  assert.deepEqual(['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-03'].map(day => relativeLabel(day, '2026-12-05', 'en')), ['Yesterday', 'Today', 'Tomorrow', '', '']);
  assert.equal(relativeLabel('2026-12-06', '2026-12-05', 'de'), 'Morgen');
});

test('the time text of an occurrence is the one the day panel writes', () => {
  const o = { start_day: '2026-12-08', start_time: '16:00', end_day: '2026-12-09', end_time: '02:00', all_day: false };
  assert.equal(timeText(o, '2026-12-08', 'en'), '16:00-02:00 ends the next day');
  assert.equal(timeText({ ...o, end_day: '2026-12-08', end_time: '18:00' }, '2026-12-08', 'en'), '16:00-18:00');
});

test('byDay leaves an overnight event out of the next day and orders a day as it reads', () => {
  const night = { event_id: 1, start_day: '2026-12-08', start_time: '22:00', end_day: '2026-12-09', end_time: '01:00', members: [] };
  const morning = { event_id: 2, start_day: '2026-12-09', start_time: '08:00', end_day: '2026-12-09', end_time: '09:00', members: [] };
  const trip = { event_id: 3, start_day: '2026-12-08', start_time: '20:00', end_day: '2026-12-10', end_time: '10:00', members: [] };
  const days = byDay([night, morning, trip], '2026-12-07', '2026-12-13');
  assert.deepEqual(days.get('2026-12-08').map(o => o.event_id), [3, 1]);
  assert.deepEqual(days.get('2026-12-09').map(o => o.event_id), [3, 2], 'the middle of a trip first, then the morning');
  assert.deepEqual(days.get('2026-12-10').map(o => o.event_id), [3]);
});

test('a bar keeps one line over its week, a second bar takes the next line, and a line is free again after a bar ends', () => {
  const bar = (event_id, from, to) => ({ event_id, start_day: from, start_time: null, end_day: to, end_time: null, members: [] });
  const single = { event_id: 9, start_day: '2026-12-09', start_time: '10:00', end_day: '2026-12-09', end_time: '11:00', members: [] };
  const a = bar(1, '2026-12-07', '2026-12-10');
  const b = bar(2, '2026-12-09', '2026-12-11');
  const c = bar(3, '2026-12-11', '2026-12-12');
  const slots = weekSlots(byDay([a, b, c, single], '2026-12-07', '2026-12-13'), '2026-12-07');
  const shape = day => slots.get(day).map(s => s?.o.event_id ?? null);
  assert.deepEqual(shape('2026-12-07'), [1]);
  assert.deepEqual(shape('2026-12-09'), [1, 2, 9]);
  assert.deepEqual(shape('2026-12-10'), [1, 2]);
  assert.deepEqual(shape('2026-12-11'), [3, 2], 'the free line is used again');
  assert.deepEqual(shape('2026-12-12'), [3]);
  assert.deepEqual(shape('2026-12-13'), []);
});
