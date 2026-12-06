// GET / : the overview.
import { page } from '../answers.mjs';
import { overviewPage } from '../pages/overview.mjs';

export const routes = [
  { method: 'GET', path: '/', handler: ctx => page(overviewPage(ctx)) },
];
