// GET /more : install hints, reset, version.
import { page } from '../answers.mjs';
import { morePage } from '../pages/more.mjs';

export const routes = [
  { method: 'GET', path: '/more', handler: ctx => page(morePage(ctx)) },
];
