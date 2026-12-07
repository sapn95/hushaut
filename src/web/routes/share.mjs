// The target of "Share to hushaut" on a phone. The web app manifest names
// /share (share_target), and the installed app's service worker answers that
// POST itself and keeps the file on the device (public/sw.js). What reaches
// the server is only a GET with a marker, after the worker has redirected, or
// a POST from a browser that has no worker for it (the app is not installed,
// or the worker is not running yet). The POST is answered without reading its
// body (see SHARE_PATH in server.mjs), so a shared file is never buffered.
//
// The route knows no household, because the manifest is one per installation.
// It picks the household as every path without one does: the only one, or the
// one the hint cookie names, else the choice page.
import { chosen, landing } from '../choice.mjs';
import { redirect } from '../answers.mjs';

/** Where a person goes: the form for a new expense of their household, with a marker, or the usual landing page. */
function target(ctx, marker) {
  const id = chosen(ctx.memberships, ctx.hint);
  return redirect(id === null ? landing(ctx) : `/h/${id}/expenses/new?shared=${marker}`);
}

export const routes = [
  {
    // The worker redirects here with `?shared=1` once it holds the item. Without the marker nothing was handed over.
    method: 'GET',
    path: '/share',
    scope: 'person',
    handler: ctx => target(ctx, ctx.query.get('shared') === '1' ? '1' : 'none'),
  },
  {
    // A share with no worker: the body is not read, and the answer says what works.
    method: 'POST',
    path: '/share',
    scope: 'person',
    handler: ctx => target(ctx, 'none'),
  },
];
