#!/usr/bin/env node
// The command: an MCP server on stdin and stdout. See mcp/README.md.
//
// Standard output carries protocol messages and nothing else. Whatever this
// process has to say about itself goes to standard error as a fixed line.
import { createClient } from '../src/client.mjs';
import { ConfigError, loadConfig } from '../src/config.mjs';
import { createProtocol, serve } from '../src/protocol.mjs';
import { createFileTokens, createTokens } from '../src/token.mjs';
import { TOOLS } from '../src/tools.mjs';

const log = line => process.stderr.write(`${line}\n`);

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  // The message names the setting and never its value.
  log(`hushaut-mcp: ${err instanceof ConfigError ? `configuration error: ${err.message}` : 'could not start'}`);
  process.exit(2);
}

let tokens = null;
if (config.tokenCommand) tokens = createTokens({ command: config.tokenCommand, timeoutMs: config.tokenTimeoutMs });
else if (config.tokenFile) tokens = createFileTokens({ file: config.tokenFile });
const client = createClient({ config, tokens });
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const protocol = createProtocol({ tools: TOOLS, ctx: { client, config }, send, log });

// A closed pipe on the other side is the end, not an error to print.
process.stdout.on('error', () => process.exit(0));
process.on('uncaughtException', err => {
  log(`hushaut-mcp: stopped (${err?.constructor?.name ?? 'Error'})`);
  process.exit(1);
});

// The token command runs in a group of its own, so a signal that ends this process must end it too.
process.on('exit', () => tokens?.abort());
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => process.exit(0));

log(`hushaut-mcp: ready (${config.tokenFile ? 'token file set' : tokens ? 'token command set' : 'no token command'})`);
const { abandoned } = await serve({ input: process.stdin, send, protocol, log });
log('hushaut-mcp: input closed');
if (abandoned > 0) {
  // Requests still running: stop the token command (and what it started) and leave.
  tokens?.abort();
  process.exit(0);
}
