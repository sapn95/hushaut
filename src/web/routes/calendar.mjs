// The calendar pages, the API behind them, and the calls that make, renew and
// turn off a member's feed link. The feed itself is not here: it lives under
// /cal/ without a sign-in and is served by the dispatcher (see calendar() in
// server.mjs). A GET reads and never writes: the "Deleted. Undo" line is made
// from a stored row, not from anything the address changes.
import { expand } from '../../cal/occurrences.mjs';
import { addDays, localDate } from '../../cal/zone.mjs';
import { NotFoundError, ValidationError } from '../../store/errors.mjs';
import { FIRST_DAY, LAST_DAY } from '../../store/events.mjs';
import { isDay } from '../../store/shared.mjs';
import { json, page, redirect } from '../answers.mjs';
import { agendaPage, AGENDA_DAYS } from '../pages/calendar-agenda.mjs';
import { eventDetailPage } from '../pages/calendar-detail.mjs';
import { feedPage } from '../pages/calendar-feed.mjs';
import { eventFormPage } from '../pages/calendar-form.mjs';
import { monthPage, FIRST_MONTH, LAST_MONTH } from '../pages/calendar-month.mjs';
import { dayExtras } from '../pages/calendar-chores.mjs';
import { gridOf } from '../pages/calendar-parts.mjs';

/** What a write needs to know about who is acting and when. */
const writer = ({ member, now, via }) => ({ by: member.id, now, via });

const MONTH = /^[0-9]{4}-(?:0[1-9]|1[0-2])$/;

/** A day from the query, or undefined when the query has none. A bad one is a ValidationError, which the dispatcher shows as the "request not possible" page. */
function dayParam(query, name) {
  const value = query.get(name);
  if (value === null || value === '') return undefined;
  if (!isDay(value) || value < FIRST_DAY || value > LAST_DAY) throw new ValidationError(name, 'error.event.day');
  return value;
}

function monthParam(query) {
  const value = query.get('month');
  if (value === null || value === '') return undefined;
  if (!MONTH.test(value) || value < FIRST_MONTH || value > LAST_MONTH) throw new ValidationError('month', 'error.event.day');
  return value;
}

/** The id after `?deleted=`, or null. Anything else is ignored: the page is only a read. */
const deletedId = query => (/^[1-9][0-9]{0,14}$/.test(query.get('deleted') ?? '') ? Number(query.get('deleted')) : null);

const clamp = (day, low, high) => (day < low ? low : day > high ? high : day);

/** One occurrence for the JSON read, field by field, so a field added to the store stays out until it is named here. */
const occurrenceOut = o => ({
  event_id: o.event_id,
  title: o.title,
  place: o.place,
  note: o.note,
  members: [...o.members],
  all_day: o.all_day,
  start_day: o.start_day,
  start_time: o.start_time,
  end_day: o.end_day,
  end_time: o.end_time,
  recurrence: o.recurrence,
  version: o.version,
  category: o.category,
  skipped: o.skipped,
  skip_reason: o.skip_reason,
});

export const routes = [
  {
    // The occurrences of `from` to `to` (both required, at most 62 days apart), the store call behind the agenda.
    method: 'GET',
    path: '/api/events',
    handler: ({ stores, query }) => {
      const from = dayParam(query, 'from');
      const to = dayParam(query, 'to');
      return json(200, { from, to, occurrences: stores.events.occurrences({ from, to }).map(occurrenceOut) });
    },
  },
  {
    method: 'GET',
    path: '/calendar',
    handler: ctx => {
      const { stores, query, now, timeZone } = ctx;
      const today = localDate(now, timeZone);
      const day = dayParam(query, 'day');
      const month = monthParam(query) ?? (day ? day.slice(0, 7) : today.slice(0, 7));
      // A day outside the month is ignored: today in the current month, else the first.
      const selected = day?.startsWith(month) ? day : today.startsWith(month) ? today : `${month}-01`;
      const grid = gridOf(month);
      const occurrences = stores.events.occurrences({ from: clamp(grid.start, FIRST_DAY, LAST_DAY), to: clamp(grid.end, FIRST_DAY, LAST_DAY) });
      let undone = null;
      const id = deletedId(query);
      if (id) {
        try {
          const stored = stores.events.get(id);
          if (stored.deleted_at) undone = stored;
        } catch (err) {
          if (!(err instanceof NotFoundError)) throw err;
        }
      }
      return page(monthPage({ ...ctx, month, selected, occurrences, members: stores.members.list(), undone, extras: dayExtras(stores, grid.start, grid.end, now) }));
    },
  },
  {
    method: 'GET',
    path: '/calendar/agenda',
    handler: ctx => {
      const { stores, query, now, timeZone } = ctx;
      const from = dayParam(query, 'from') ?? localDate(now, timeZone);
      const to = clamp(addDays(from, AGENDA_DAYS - 1), FIRST_DAY, LAST_DAY);
      const earlier = from > FIRST_DAY ? clamp(addDays(from, -AGENDA_DAYS), FIRST_DAY, LAST_DAY) : null;
      const later = to < LAST_DAY ? addDays(to, 1) : null;
      const occurrences = stores.events.occurrences({ from, to });
      // The days a fixed cost falls due are listed with the events, as in the month: the amount is for the members who read the page.
      const fixed = Map.groupBy(stores.repeating.dueOn({ from, to, now }), due => due.day);
      return page(agendaPage({ ...ctx, from, to, earlier, later, occurrences, fixed, members: stores.members.list() }));
    },
  },
  {
    method: 'GET',
    path: '/calendar/new',
    handler: ctx => {
      const { stores, query, now, timeZone } = ctx;
      const day = dayParam(query, 'day') ?? localDate(now, timeZone);
      return page(eventFormPage({ ...ctx, members: stores.members.list(), day }));
    },
  },
  {
    method: 'GET',
    path: '/calendar/feed',
    handler: ctx => page(feedPage({ ...ctx, status: ctx.stores.feeds.status(ctx.member.id) })),
  },
  {
    method: 'GET',
    path: '/calendar/:id',
    handler: ctx => {
      const { stores, params } = ctx;
      const event = stores.events.get(params.id);
      // The day of one occurrence, for the button that leaves it out. A day that is none (an old link, a series that changed since) is no error: the page is the whole event's.
      const asked = ctx.query.get('day');
      const day = isDay(asked) && event.recurrence !== 'none' && expand(event, asked, asked).some(o => o.start_day === asked) ? asked : null;
      return page(eventDetailPage({ ...ctx, event, day, history: stores.events.history(params.id), members: stores.members.list(), saved: ctx.query.get('saved') === '1' }));
    },
  },
  {
    method: 'GET',
    path: '/calendar/:id/edit',
    handler: ctx => {
      const { stores, params } = ctx;
      const event = stores.events.get(params.id);
      // Nothing to edit on a deleted event: its page says so and offers the restore.
      if (event.deleted_at) return redirect(`${ctx.base}/calendar/${event.id}`);
      return page(eventFormPage({ ...ctx, event, members: stores.members.list(), day: event.start_day }));
    },
  },
  {
    method: 'POST',
    path: '/api/events',
    handler: ctx => {
      const { event, created } = ctx.stores.events.create(ctx.body, writer(ctx));
      return json(created ? 201 : 200, event);
    },
  },
  {
    method: 'PUT',
    path: '/api/events/:id',
    handler: ctx => json(200, ctx.stores.events.update(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/events/:id/skip',
    handler: ctx => json(200, ctx.stores.events.skip(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/events/:id/unskip',
    handler: ctx => json(200, ctx.stores.events.unskip(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/events/:id/remove',
    handler: ctx => json(200, ctx.stores.events.remove(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    method: 'POST',
    path: '/api/events/:id/restore',
    handler: ctx => json(200, ctx.stores.events.restore(ctx.params.id, ctx.body, writer(ctx))),
  },
  {
    // The only answer that holds the token. Every answer carries `no-store`
    // (see send() in server.mjs), so no cache keeps it.
    method: 'POST',
    path: '/api/calendar/feed',
    handler: ctx => {
      const { token, created } = ctx.stores.feeds.issue(writer(ctx));
      return json(created ? 201 : 200, { token });
    },
  },
  {
    method: 'POST',
    path: '/api/calendar/feed/remove',
    handler: ctx => json(200, ctx.stores.feeds.revoke(writer(ctx))),
  },
];
