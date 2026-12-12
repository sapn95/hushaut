// What this server says about itself, read from its own package.json so that
// the version has one home.
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const EXPECTED = Object.freeze({ name: 'hushaut-mcp', version: pkg.version });
