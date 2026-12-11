// The household notes.
//
// - GET /notes       the page
// - GET /api/notes   `{ body, version, updated_by, updated_at }`
// - PUT /api/notes   `{ body, version }`: 200 with the notes, 409 when the
//                    version is stale (`current` is the stored version; the
//                    caller reads the stored text with GET)
//
// Any active member may read and write. The text may hold a password: no route
// here logs it (the dispatcher logs the pattern and the error class, never a
// body), and the feed does not carry it.
import { json, page } from '../answers.mjs';
import { notesPage } from '../pages/notes.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/notes',
    handler: ctx => page(notesPage({ ...ctx, notes: ctx.stores.notes.get(), members: ctx.stores.members.list() })),
  },
  {
    method: 'GET',
    path: '/api/notes',
    handler: ctx => json(200, ctx.stores.notes.get()),
  },
  {
    method: 'PUT',
    path: '/api/notes',
    handler: ctx => json(200, ctx.stores.notes.save(ctx.body, { by: ctx.member.id, now: ctx.now })),
  },
];
