// The tools. Each one is a definition (name, one-line description, the JSON
// Schema of its input, its annotations) and a `run(ctx, args)` that talks to
// the app's own API under /h/<id>/api/. A tool never reaches past the API:
// every read and every write is a request the app checks like a browser's.
//
// Not here, on purpose: delete, edit, restore, settle up, close a month, the
// household notes, receipts, members' addresses, calendar links and push
// settings. The three writes only ever add.
import { randomUUID } from 'node:crypto';
import { rappenText, toRappen } from './money.mjs';
import { MAX_ROWS, ask, capRows, refuse, reply } from './results.mjs';

/** The expense categories of the app, and the event categories. */
export const EXPENSE_CATEGORIES = ['groceries', 'drinks', 'household', 'fixed', 'going_out', 'other'];
export const EVENT_CATEGORIES = ['appointment', 'outing', 'household', 'city', 'holiday', 'other'];

const MAX_EXPENSE_ROWS = 100;
const CATEGORY_HELP = 'One value: groceries (food shopping), drinks, household (goods for the home), fixed (rent and other fixed costs), going_out (restaurants, outings), other. Food is groceries. Totals are per call, so ask once per category.';
const MAX_OCCURRENCES = 100;
const REQUEST_ID = '^[A-Za-z0-9_-]{16,64}$';

const HOUSEHOLD = {
  type: 'integer',
  minimum: 1,
  description: 'Household id from hushaut_households. Only needed with several households.',
};

const READ = { readOnlyHint: true, openWorldHint: false };
const write = idempotent => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: idempotent, openWorldHint: false });

/** The input schema of a tool: a closed object with the `household` argument added to its fields. */
const input = (properties = {}, required = []) => ({
  type: 'object',
  properties: { household: HOUSEHOLD, ...properties },
  required,
  additionalProperties: false,
});

const DAY = description => ({ type: 'string', format: 'date', description });

// ---- helpers shared by the tools --------------------------------------------

const base = id => `/h/${id}`;

/** The household this call is for: the setup's, the argument, or the person's only one. */
async function householdOf(ctx, args) {
  const pinned = ctx.config.household;
  if (args.household !== undefined) {
    if (pinned !== null && args.household !== pinned) refuse('The household is fixed by the setup (HUSHAUT_HOUSEHOLD). Leave "household" out, or give the same id.');
    return args.household;
  }
  if (pinned !== null) return pinned;
  const { households } = await ask(ctx, 'GET', '/api/households', undefined, { on403: { households: [] } });
  if (households.length === 0) refuse('The signed-in person is a member of no household.');
  if (households.length > 1) {
    refuse('The signed-in person is in several households. Call again with "household" set to one of these ids.', { households: households.map(h => ({ id: h.id, name: h.name })) });
  }
  return households[0].id;
}

/** The household's profile: zone, today, who is asking, who is in it. With a `name(id)` lookup. */
async function profileOf(ctx, id) {
  const profile = await ask(ctx, 'GET', `${base(id)}/api/household`);
  const names = new Map(profile.members.map(m => [m.id, m.name]));
  return { ...profile, name: member => names.get(member) ?? null };
}

/** The active member that `text` names (by name or short code, any case), or a refusal. */
function memberNamed(profile, text, what) {
  const wanted = text.trim().toLowerCase();
  const active = profile.members.filter(m => m.active);
  const hits = active.filter(m => m.name.toLowerCase() === wanted || m.short.toLowerCase() === wanted);
  if (hits.length === 1) return hits[0].id;
  return refuse(
    hits.length === 0 ? `No active member matches the name given for ${what}.` : `More than one member matches the name given for ${what}.`,
    { members: active.map(m => ({ id: m.id, name: m.name, short: m.short })) },
  );
}

/** `YYYY-MM-DD` plus `n` days. */
function addDays(day, n) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/** The months from `first` to `last`, both `YYYY-MM`, oldest first. */
function monthsBetween(first, last) {
  const out = [];
  let [y, m] = first.split('-').map(Number);
  const [ly, lm] = last.split('-').map(Number);
  while (y < ly || (y === ly && m <= lm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

const SAVED_NOTE = 'It is in the app\'s history under the signed-in person\'s name and can be undone there.';

/** The sentence for a write that the app answered 200 to: the same request had been saved before. */
const REPEAT_NOTE = 'The same request was saved before, so nothing new was written.';

// ---- reads --------------------------------------------------------------------

const households = {
  name: 'hushaut_households',
  title: 'List households',
  description: 'Lists the households the signed-in person belongs to (id and name).',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: READ,
  async run(ctx) {
    // The app says 403 to a person who is in no household: that is an empty list.
    const { households: found } = await ask(ctx, 'GET', '/api/households', undefined, { on403: { households: [] } });
    return reply([`${found.length} household(s). Pass an id as "household" to the other tools when needed.`], { households: found.map(h => ({ id: h.id, name: h.name, your_member_id: h.member })) });
  },
};

const balance = {
  name: 'hushaut_balance',
  title: 'Balance',
  description: 'Shows who owes whom (all bookings so far, counted from the open month with its carry), the payments that would settle it, and which member is the signed-in person.',
  inputSchema: input(),
  annotations: READ,
  async run(ctx, args) {
    const id = await householdOf(ctx, args);
    const profile = await profileOf(ctx, id);
    const data = await ask(ctx, 'GET', `${base(id)}/api/balance`);
    return reply([
      `Balance in CHF, counted from the start of the open month ${data.month} with its carry and including every later booking. A positive number means the others owe that person. "you" is the signed-in person.`,
      data.transfers.length === 0 ? 'Nothing to settle.' : `${data.transfers.length} payment(s) would settle it.`,
    ], {
      household: id,
      open_month: data.month,
      today: profile.today,
      you: profile.name(profile.me),
      currency: 'CHF',
      balances: data.balances.map(b => ({ member: profile.name(b.member), balance: rappenText(b.balance) })),
      payments: data.transfers.map(t => ({ from: profile.name(t.from), to: profile.name(t.to), amount: rappenText(t.amount) })),
    });
  },
};

/** A split as the tools show it, with names: equal has the members, percent the whole percentages by name. */
function splitOut(split, profile) {
  const out = { mode: split.mode, members: split.members.map(m => profile.name(m)) };
  if (split.mode === 'percent') out.percent = split.members.map(m => ({ member: profile.name(m), percent: split.percent[String(m)] }));
  return out;
}

/**
 * The split a new expense gets: what the caller asked for, else the household's
 * standard split. "Asked for" is a mode or members; an empty object is none.
 * A percent split names its people in `percent` and not in `members`. Returns
 * `{ split, shown }`: the split for the app and the same with names, which is
 * what a repeat has to be sent with.
 */
function splitFor(profile, given) {
  const asked = given !== undefined && (given.mode !== undefined || given.members !== undefined || given.percent !== undefined);
  if (asked && given.mode === 'percent') {
    if (given.members !== undefined) refuse('A percent split names its people in "split.percent", not in "split.members".');
    if (given.percent === undefined) refuse('A percent split needs "split.percent": one entry with a member and a whole percentage for each person.');
    const entries = given.percent.map(entry => ({ id: memberNamed(profile, entry.member, '"split.percent"'), percent: entry.percent }));
    if (new Set(entries.map(entry => entry.id)).size !== entries.length) refuse('"split.percent" names a member twice.');
    return percentSplit(profile, entries.map(entry => entry.id), Object.fromEntries(entries.map(entry => [String(entry.id), entry.percent])));
  }
  if (asked && (given.percent !== undefined)) refuse('"split.percent" goes with the mode "percent".');
  if (asked) {
    const members = given.members === undefined
      ? profile.members.filter(m => m.active).map(m => m.id)
      : [...new Set(given.members.map(name => memberNamed(profile, name, '"split.members"')))];
    return { split: { mode: 'equal', members }, shown: { mode: 'equal', members: members.map(m => profile.name(m)) } };
  }
  // Nothing asked: the household's standard split, which the app has already checked against the active members.
  const standard = profile.default_split;
  if (standard?.mode === 'percent') {
    const ids = Object.keys(standard.percent).map(Number);
    return percentSplit(profile, ids, standard.percent);
  }
  const members = profile.members.filter(m => m.active).map(m => m.id);
  return { split: { mode: 'equal', members }, shown: { mode: 'equal', members: members.map(m => profile.name(m)) } };
}

/** A percent split for the app, and the same by name for a repeat. */
function percentSplit(profile, ids, percent) {
  return {
    split: { mode: 'percent', members: ids, percent },
    shown: { mode: 'percent', percent: ids.map(id => ({ member: profile.name(id), percent: percent[String(id)] })) },
  };
}

/** One expense as the tools show it. `full` adds the shares and the entry details. */
function expenseOut(e, profile, { full = false } = {}) {
  const row = {
    id: e.id,
    day: e.day,
    purpose: e.purpose,
    category: e.category,
    amount: rappenText(e.amount),
    paid_by: profile.name(e.paid_by),
    split: splitOut(e.split, profile),
  };
  if (!full) return row;
  return {
    ...row,
    shares: e.shares.map(s => ({ member: profile.name(s.member), amount: rappenText(s.amount) })),
    period: e.period ?? null,
    repeating: e.repeating_id !== null && e.repeating_id !== undefined,
    entered_by: profile.name(e.created_by),
    entered_at: e.created_at,
    deleted: Boolean(e.deleted_at),
  };
}

const expenses = {
  name: 'hushaut_expenses',
  title: 'Expenses',
  description: 'Lists expenses of a month, or of a range of days (up to 12 months), newest first, optionally of one category.',
  inputSchema: input({
    month: { type: 'string', format: 'month', description: 'YYYY-MM. Default: the current month. Not together with from and to.' },
    from: DAY('First day of a range. Needs "to".'),
    to: DAY('Last day of a range. Needs "from".'),
    category: { type: 'string', enum: EXPENSE_CATEGORIES, description: CATEGORY_HELP },
    limit: { type: 'integer', minimum: 1, maximum: MAX_EXPENSE_ROWS, default: 20, description: 'How many rows to return at most.' },
  }),
  annotations: READ,
  async run(ctx, args) {
    if (args.month !== undefined && (args.from !== undefined || args.to !== undefined)) refuse('Give either "month" or "from" and "to", not both.');
    if ((args.from === undefined) !== (args.to === undefined)) refuse('"from" and "to" go together.');
    if (args.from !== undefined && args.from > args.to) refuse('"from" is after "to".');
    const months = args.from === undefined ? null : monthsBetween(args.from.slice(0, 7), args.to.slice(0, 7));
    if (months && months.length > 12) refuse('A range covers at most 12 months.');
    const id = await householdOf(ctx, args);
    const profile = await profileOf(ctx, id);
    const wanted = months ?? [args.month ?? profile.today.slice(0, 7)];
    const category = args.category === undefined ? '' : `&category=${args.category}`;
    let rows = [];
    for (const month of wanted) {
      const data = await ask(ctx, 'GET', `${base(id)}/api/expenses?month=${month}${category}`);
      rows.push(...data.expenses);
    }
    if (args.from !== undefined) rows = rows.filter(e => e.day >= args.from && e.day <= args.to);
    rows.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.id - a.id));
    const shown = rows.slice(0, args.limit ?? 20);
    const total = rows.reduce((sum, e) => sum + e.amount, 0);
    return reply([
      `${rows.length} expense(s) ${args.from === undefined ? `in ${wanted[0]}` : `from ${args.from} to ${args.to}`}, ${shown.length} shown, newest first. Amounts are CHF.`,
      shown.length < rows.length ? `More exist: raise "limit" (at most ${MAX_EXPENSE_ROWS}) or narrow the range.` : 'That is all of them.',
    ], { household: id, today: profile.today, currency: 'CHF', count: rows.length, total: rappenText(total), expenses: shown.map(e => expenseOut(e, profile)) });
  },
};

const expense = {
  name: 'hushaut_expense',
  title: 'One expense',
  description: 'Shows one expense by its id, with who paid and what each person carries.',
  inputSchema: input({ id: { type: 'integer', minimum: 1, description: 'The id from hushaut_expenses.' } }, ['id']),
  annotations: READ,
  async run(ctx, args) {
    const id = await householdOf(ctx, args);
    const profile = await profileOf(ctx, id);
    const e = await ask(ctx, 'GET', `${base(id)}/api/expenses/${args.id}`);
    return reply([`Expense ${e.id}${e.deleted_at ? ' (deleted)' : ''}. Amounts are CHF.`], { household: id, currency: 'CHF', expense: expenseOut(e, profile, { full: true }) });
  },
};

const list = {
  name: 'hushaut_list',
  title: 'Shopping list',
  description: 'Shows the shopping list: what is still to buy, and what is already in the cart.',
  inputSchema: input(),
  annotations: READ,
  async run(ctx, args) {
    const id = await householdOf(ctx, args);
    const profile = await profileOf(ctx, id);
    const { items } = await ask(ctx, 'GET', `${base(id)}/api/list`);
    const open = items.filter(i => !i.done);
    const toBuy = capRows(open.map(i => ({ id: i.id, text: i.text, note: i.note, added_by: profile.name(i.added_by) })));
    const inCart = capRows(items.filter(i => i.done).map(i => ({ id: i.id, text: i.text, note: i.note, checked_by: profile.name(i.done_by) })));
    const left = toBuy.more + inCart.more;
    return reply([
      `${open.length} item(s) to buy, ${items.length - open.length} in the cart.`,
      ...(left > 0 ? [`${left} more are not shown (the answer holds at most ${MAX_ROWS} per part).`] : []),
    ], { household: id, to_buy: toBuy.rows, in_cart: inCart.rows });
  },
};

const chores = {
  name: 'hushaut_chores',
  title: 'Chores this week',
  description: 'Shows the chores of this week: who holds each one and whether it is done or open.',
  inputSchema: input(),
  annotations: READ,
  async run(ctx, args) {
    const id = await householdOf(ctx, args);
    const profile = await profileOf(ctx, id);
    const data = await ask(ctx, 'GET', `${base(id)}/api/chores`);
    const rows = data.board.map(c => ({
      id: c.id,
      name: c.name,
      note: c.note,
      holder: c.holder === null ? null : profile.name(c.holder),
      status: c.status,
      done_by: c.done ? profile.name(c.done.by) : null,
      handed_over: Boolean(c.handed),
    }));
    const shown = capRows(rows);
    return reply([
      `Week of ${data.week}: ${rows.filter(r => r.status === 'open').length} open, ${rows.filter(r => r.status === 'done').length} done. Status is open, done, skipped or nobody.`,
      ...(shown.more > 0 ? [`${shown.more} more are not shown (the answer holds at most ${MAX_ROWS}).`] : []),
    ], { household: id, week: data.week, chores: shown.rows });
  },
};

const calendar = {
  name: 'hushaut_calendar',
  title: 'Calendar',
  description: 'Lists calendar events from one day to another (at most 62 days), default today and the next 13 days.',
  inputSchema: input({ from: DAY('First day. Default: today in the household\'s zone.'), to: DAY('Last day. Default: 13 days after "from".') }),
  annotations: READ,
  async run(ctx, args) {
    const id = await householdOf(ctx, args);
    const profile = await profileOf(ctx, id);
    const from = args.from ?? profile.today;
    const to = args.to ?? addDays(from, 13);
    if (from > to) refuse('"from" is after "to".');
    const data = await ask(ctx, 'GET', `${base(id)}/api/events?from=${from}&to=${to}`);
    const all = data.occurrences;
    const shown = all.slice(0, MAX_OCCURRENCES);
    return reply([
      `${all.length} event(s) from ${from} to ${to}, in the order they start. Times are in the household's zone (${profile.time_zone}).`,
      shown.length < all.length ? `Only the first ${MAX_OCCURRENCES} are shown: narrow the range.` : 'That is all of them.',
    ], {
      household: id,
      from,
      to,
      time_zone: profile.time_zone,
      events: shown.map(o => ({
        id: o.event_id,
        title: o.title,
        place: o.place,
        note: o.note,
        category: o.category,
        all_day: o.all_day,
        start_day: o.start_day,
        start_time: o.start_time,
        end_day: o.end_day,
        end_time: o.end_time,
        people: o.members.length === 0 ? 'everyone' : o.members.map(m => profile.name(m)),
        repeats: o.recurrence !== 'none',
        left_out: o.skipped,
      })),
    });
  },
};

// ---- writes -------------------------------------------------------------------

const listAdd = {
  name: 'hushaut_list_add',
  title: 'Add to the shopping list',
  description: 'Puts one item on the shopping list. An item that is on it already is not added twice.',
  inputSchema: input({
    name: { type: 'string', minLength: 1, maxLength: 80, description: 'What to buy.' },
    quantity: { type: 'string', minLength: 1, maxLength: 40, description: 'How much, such as "2 l". It goes into the note of the item.' },
    note: { type: 'string', minLength: 1, maxLength: 80 },
  }, ['name']),
  annotations: write(true),
  async run(ctx, args) {
    const text = args.name.trim();
    if (text === '') refuse('"name" is empty.');
    const note = [args.quantity?.trim(), args.note?.trim()].filter(Boolean).join(', ');
    if ([...note].length > 80) refuse('"quantity" and "note" together are longer than 80 characters.');
    const id = await householdOf(ctx, args);
    const { data: item, status } = await ask(ctx, 'POST', `${base(id)}/api/list`, { text, ...(note ? { note } : {}) }, {
      write: true, status: true, // A repeat is not harmless: the item may have been checked by somebody since, and a plain add puts it back.
      repeat: 'Look at hushaut_list first. If the item is there, leave it: it was saved, and adding it again would put it back on the list if somebody has checked it since. Add it again only when it is missing.',
    });
    return reply([
      status === 201 ? `Added to the shopping list (item ${item.id}). ${SAVED_NOTE}` : `Not added as a new item: the list has it already (item ${item.id}). If it was in the cart, it is back on the list now.`,
    ], { household: id, added: status === 201, item: { id: item.id, text: item.text, note: item.note, in_cart: item.done } });
  },
};

/** A fresh retry key for a booking: 32 hex digits, built at run time. */
const newRequestId = () => randomUUID().replaceAll('-', '');

const expenseAdd = {
  name: 'hushaut_expense_add',
  title: 'Enter an expense',
  description: 'Enters one expense, paid by the caller unless another member is named. Without "split" it uses the household\'s standard split (equal among every active member, or the percentages the household saved under More). "split.members" narrows it to an equal split among them, "split.percent" gives percentages.',
  inputSchema: input({
    amount: {
      oneOf: [{ type: 'string', pattern: '^[0-9]{1,6}(\\.[0-9]{1,2})?$' }, { type: 'number', exclusiveMinimum: 0, maximum: 100000 }],
      description: 'Francs as plain digits with a dot and at most two decimals, such as "12.50" or 12.5. No currency, no comma. Above 0, at most 100000.00',
    },
    purpose: { type: 'string', minLength: 1, maxLength: 80, description: 'What it was for.' },
    date: DAY('The day of the expense. Default: today in the household\'s zone. For "yesterday" and the like, count from "today" in the answer of hushaut_balance, not from your own clock.'),
    paid_by: { type: 'string', minLength: 1, maxLength: 40, description: 'Name or short code of the member who paid. Default: the signed-in person.' },
    category: { type: 'string', enum: EXPENSE_CATEGORIES, default: 'other', description: CATEGORY_HELP },
    split: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['equal', 'percent'], description: 'equal (the default when "members" is given) or percent.' },
        members: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 40 }, description: 'For an equal split: names or short codes of those who share it. Default: every active member.' },
        percent: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: { member: { type: 'string', minLength: 1, maxLength: 40 }, percent: { type: 'integer', minimum: 0, maximum: 100 } },
            required: ['member', 'percent'],
            additionalProperties: false,
          },
          description: 'For mode percent: a member (name or short code) and a whole percentage for each person who shares it. They must add up to 100.',
        },
      },
      additionalProperties: false,
      description: 'Default when left out: the household\'s standard split, which is equal among every active member until the household saves percentages (the answer says which one was used).',
    },
    request_id: { type: 'string', pattern: REQUEST_ID, description: 'Optional. Repeating a call with the same request_id and the same values cannot book twice. Given back in the answer.' },
  }, ['amount', 'purpose']),
  annotations: write(false),
  async run(ctx, args) {
    const rappen = toRappen(args.amount);
    if (rappen === null) refuse('"amount" must be above 0 and at most 100000.00, with at most two decimals.');
    const purpose = args.purpose.trim();
    if (purpose === '') refuse('"purpose" is empty.');
    const id = await householdOf(ctx, args);
    const profile = await profileOf(ctx, id);
    const paidBy = args.paid_by === undefined ? profile.me : memberNamed(profile, args.paid_by, '"paid_by"');
    const { split, shown } = splitFor(profile, args.split);
    const standard = args.split === undefined || (args.split.mode === undefined && args.split.members === undefined && args.split.percent === undefined);
    // Without a split the household's standard applies, and the answer says which one, and when a saved percent split no longer fitted.
    const used = !standard ? [] : [split.mode === 'percent' ? 'Split: the household\'s standard split (percent).' : profile.default_split?.fell_back ? 'Split: equal among the active members. The household\'s saved percentages no longer fit its members, so the standard fell back to equal.' : 'Split: equal among the active members (the household\'s standard).'];
    const requestId = args.request_id ?? newRequestId();
    const booking = { amount: rappen, purpose, day: args.date ?? profile.today, category: args.category ?? 'other', paid_by: paidBy, split };
    // The values the request was sent with, defaults included. The app compares all of them with a repeat of the
    // same request_id, so an unsure write is repeated with these and not with the first arguments (a default
    // date would be another day after midnight).
    const retry = {
      request_id: requestId,
      amount: rappenText(rappen),
      purpose,
      date: booking.day,
      paid_by: profile.name(paidBy),
      category: booking.category,
      split: shown,
    };
    const { data: booked, status } = await ask(ctx, 'POST', `${base(id)}/api/expenses`, { client_id: requestId, ...booking }, {
      write: true,
      status: true,
      retry,
      repeat: `Repeat it with exactly the values in "retry_with" (the same request_id, and the date and the people as resolved): it cannot book twice. Or look at hushaut_expenses first.`,
    });
    return reply([
      status === 201 ? `Entered expense ${booked.id}: ${rappenText(booked.amount)} CHF on ${booked.day}. ${SAVED_NOTE}` : `Expense ${booked.id} is the answer to this request_id. ${REPEAT_NOTE}`,
      ...used,
      `request_id: ${requestId}`,
    ], { household: id, currency: 'CHF', request_id: requestId, entered: status === 201, expense: expenseOut(booked, profile) });
  },
};

const eventAdd = {
  name: 'hushaut_event_add',
  title: 'Enter a calendar event',
  description: 'Enters one calendar event for the whole household, either all day ("day") or from "start" to "end".',
  inputSchema: input({
    title: { type: 'string', minLength: 1, maxLength: 80 },
    day: DAY('The day of an all-day event. Use this or start and end.'),
    start: { type: 'string', format: 'local-datetime', description: 'YYYY-MM-DDTHH:MM in the household\'s zone. Needs "end".' },
    end: { type: 'string', format: 'local-datetime', description: 'YYYY-MM-DDTHH:MM in the household\'s zone. Needs "start". At most 62 days after it.' },
    category: { type: 'string', enum: EVENT_CATEGORIES, default: 'other' },
    request_id: { type: 'string', pattern: REQUEST_ID, description: 'Optional. Repeating a call with the same request_id and the same values cannot enter it twice. Given back in the answer.' },
  }, ['title']),
  annotations: write(false),
  async run(ctx, args) {
    const title = args.title.trim();
    if (title === '') refuse('"title" is empty.');
    const timed = args.start !== undefined || args.end !== undefined;
    if (timed && (args.start === undefined || args.end === undefined)) refuse('"start" and "end" go together.');
    if (timed === (args.day !== undefined)) refuse('Give either "day" (all day) or "start" and "end", not both and not neither.');
    if (timed && args.end <= args.start) refuse('"end" must be after "start".');
    const id = await householdOf(ctx, args);
    const requestId = args.request_id ?? newRequestId();
    const when = timed
      ? { start_day: args.start.slice(0, 10), start_time: args.start.slice(11), end_day: args.end.slice(0, 10), end_time: args.end.slice(11) }
      : { start_day: args.day, start_time: null, end_day: args.day, end_time: null };
    const { data: made, status } = await ask(ctx, 'POST', `${base(id)}/api/events`, {
      client_id: requestId, title, place: '', note: '', ...when, recurrence: 'none', category: args.category ?? 'other', members: [],
    }, { write: true, status: true, repeat: `Repeat it with request_id "${requestId}" and the same values: it cannot enter it twice. Or look at hushaut_calendar first.` });
    return reply([
      status === 201 ? `Entered event ${made.id} on ${made.start_day}. ${SAVED_NOTE}` : `Event ${made.id} is the answer to this request_id. ${REPEAT_NOTE}`,
      `request_id: ${requestId}`,
    ], {
      household: id,
      request_id: requestId,
      entered: status === 201,
      event: { id: made.id, title: made.title, category: made.category, all_day: made.start_time === null, start_day: made.start_day, start_time: made.start_time, end_day: made.end_day, end_time: made.end_time },
    });
  },
};

/** Every tool, in the order tools/list shows them. */
export const TOOLS = Object.freeze([households, balance, expenses, expense, list, chores, calendar, listAdd, expenseAdd, eventAdd]);
