// The route table. Every other file in this folder is one feature's routes,
// exported as `routes`; they are all read here, in name order, so a feature is
// added by adding a file and no builder edits a line another one edits.
// buildTable() refuses a second route with the same method and path.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = new URL('./', import.meta.url);
const files = readdirSync(fileURLToPath(here)).filter(name => name.endsWith('.mjs') && name !== 'index.mjs').sort();

export const ROUTES = (await Promise.all(files.map(async name => {
  const { routes } = await import(new URL(name, here).href);
  if (!Array.isArray(routes)) throw new Error(`src/web/routes/${name} must export \`routes\`, an array`);
  return routes;
}))).flat();
