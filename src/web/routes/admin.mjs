// The administration of one household: the one page that shows sign-in
// addresses, and the calls that invite, add, attach, remove, promote and
// deactivate. Every route here is flagged `admin: true`, so the dispatcher
// answers 403 to a member who is no administrator before a handler runs. The
// store checks the role again (`requireAdmin`): the flag is the first line, the
// store the second.
//
// No answer below repeats an address. The handlers pick the fields they send
// one by one instead of spreading what the store returned, so that a field a
// later store version adds can never reach the wire by accident.
import { json, page } from '../answers.mjs';
import { ValidationError } from '../../store/errors.mjs';
import { adminPage } from '../pages/admin.mjs';

/** The write context of the person who is acting. */
const by = ({ member, now }) => ({ by: member.id, now });

/**
 * The ids of everybody who appears in a booking, deleted ones included, or in
 * the carry (start balance or a close). The store refuses to remove them, so the page does not
 * offer it. The same rule as on the members page of 0.2, now in the one place
 * that offers removal.
 */
function usedIds(stores) {
  const data = stores.exporter.data({ includeDeleted: true });
  const used = new Set(data.carry.map(row => row.member));
  for (const expense of data.expenses) {
    used.add(expense.paid_by);
    if (expense.created_by !== null) used.add(expense.created_by);
    for (const share of expense.shares) used.add(share.member);
  }
  for (const settlement of data.settlements) {
    used.add(settlement.from_member);
    used.add(settlement.to_member);
    if (settlement.created_by !== null) used.add(settlement.created_by);
  }
  return used;
}

export const routes = [
  {
    method: 'GET',
    path: '/more/admin',
    admin: true,
    handler: ctx => {
      const { stores } = ctx;
      return page(adminPage({
        ...ctx,
        household: stores.household.get(),
        people: stores.members.adminList(by(ctx)),
        used: usedIds(stores),
        saved: ctx.query.get('saved') === '1',
      }));
    },
  },
  {
    method: 'PUT',
    path: '/api/household',
    admin: true,
    handler: ctx => {
      ctx.stores.household.rename(ctx.body.name, by(ctx));
      return json(200, { name: ctx.stores.household.get().name });
    },
  },
  {
    method: 'POST',
    path: '/api/members/invite',
    admin: true,
    handler: ctx => {
      // Only these six fields go to the store: a body with more is not passed on.
      const { email, name, short, language, role, moved_in: movedIn } = ctx.body;
      const invited = ctx.stores.members.invite({ email, name, short, language, role, moved_in: movedIn }, by(ctx));
      return json(201, { id: invited.id, name: invited.name, short: invited.short, language: invited.language, role: invited.role });
    },
  },
  {
    // A person without a sign-in: nothing on the page offers it, an address is
    // added to them afterwards. The call stays for scripts and for the person
    // who is invited later by an address.
    method: 'POST',
    path: '/api/members/add',
    admin: true,
    handler: ctx => {
      const { name, short, language, moved_in: movedIn, moved_out: movedOut } = ctx.body;
      const added = ctx.stores.members.add({ name, short, language, moved_in: movedIn, moved_out: movedOut }, by(ctx));
      return json(201, { id: added.id, name: added.name, short: added.short, language: added.language, moved_in: added.moved_in, moved_out: added.moved_out });
    },
  },
  {
    // The store refuses the caller themselves (`error.member.self`), anybody
    // with a sign-in and anybody who appears in a booking.
    method: 'POST',
    path: '/api/members/:id/remove',
    admin: true,
    handler: ctx => {
      ctx.stores.members.remove(ctx.params.id, by(ctx));
      return json(200, { id: ctx.params.id });
    },
  },
  {
    method: 'PUT',
    path: '/api/members/:id',
    admin: true,
    handler: ctx => {
      // A stay left out of the body stays as it is stored: the store reads `undefined` as "keep".
      const { name, short, language, version, moved_in: movedIn, moved_out: movedOut } = ctx.body;
      const updated = ctx.stores.members.update(ctx.params.id, { name, short, language, version, moved_in: movedIn, moved_out: movedOut }, by(ctx));
      return json(200, { name: updated.name, short: updated.short, language: updated.language, version: updated.version, moved_in: updated.moved_in, moved_out: updated.moved_out });
    },
  },
  {
    method: 'POST',
    path: '/api/members/:id/attach',
    admin: true,
    handler: ctx => {
      ctx.stores.members.attach(ctx.params.id, ctx.body.email, by(ctx));
      // The answer names the member and never the address that was just typed.
      return json(200, { id: ctx.params.id });
    },
  },
  {
    method: 'POST',
    path: '/api/signins/:id/remove',
    admin: true,
    handler: ctx => {
      ctx.stores.members.detach(ctx.params.id, by(ctx));
      return json(200, { id: ctx.params.id });
    },
  },
  {
    method: 'POST',
    path: '/api/members/:id/role',
    admin: true,
    handler: ctx => {
      const { role, version } = ctx.body;
      ctx.stores.members.setRole(ctx.params.id, { role, version }, by(ctx));
      // Read back, so that the answer carries the new version whatever the store returns.
      const stored = ctx.stores.members.get(ctx.params.id);
      return json(200, { role: stored.role, version: stored.version });
    },
  },
  {
    method: 'POST',
    path: '/api/members/:id/active',
    admin: true,
    handler: ctx => {
      const { active, version } = ctx.body;
      // The store treats a non-boolean as a caller bug (a 500), so the body is checked here.
      if (typeof active !== 'boolean') throw new ValidationError('active', 'error.body');
      ctx.stores.members.setActive(ctx.params.id, { active, version }, by(ctx));
      const stored = ctx.stores.members.get(ctx.params.id);
      return json(200, { active: Boolean(stored.active), version: stored.version });
    },
  },
];
