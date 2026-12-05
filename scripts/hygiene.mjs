#!/usr/bin/env node
// Repo hygiene: nothing secret, nothing personal and nothing accidentally
// tracked may be in this public repository. It reads what git tracks, both the
// staged copy (what a commit would hold) and the working tree (what a package
// would pack), and fails with the place and the kind of every finding, never
// with the finding itself, so the log it writes holds nothing to leak.
// It checks: secret formats, a lockfile that resolves from a registry other
// than npmjs.org, personal data (addresses, phone numbers, IBANs, home paths),
// tracked images and state files, commit identities, and the terms of an
// optional deny list file kept outside the repository.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';

const SECRETS = [
  [/AKIA[0-9A-Z]{16}/, 'AWS access key'],
  [/ghp_[A-Za-z0-9]{36}/, 'GitHub PAT'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/, 'private key'],
  [/github_pat_[A-Za-z0-9_]{20,}/, 'fine-grained GitHub token'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'npm token'],
  [/"?access_token"?\s*[:=]\s*["'][A-Za-z0-9._-]{20,}/, 'hardcoded access token'],
  // A lockfile made against a private registry names it in every "resolved"
  // URL: an internal host in a public repo, and an install that fails anywhere
  // outside that network.
  [/"resolved":\s*"https?:\/\/(?!registry\.npmjs\.org\/)[^"]+"/, 'lockfile resolves from a registry other than npmjs.org'],
];

// Addresses that may appear: the ones that identify nobody. The reserved
// names come from RFC 2606 and RFC 6761 and cannot resolve, which is why
// fixtures use them. Domain names are case-insensitive, so is the match.
//
// noreply@github.com is allowed by address, not by domain: the forge puts it
// on the merge commit it builds for a pull request, which lands in the CI
// checkout and is not ours to choose. A real @github.com address is a person.
//
// The pattern is anchored at both ends and the local part may not hold an @.
// Matching only the tail would let a real address pass by carrying an allowed
// one as a suffix. The subdomain part takes hostname labels only, so a space or
// a slash in front of an allowed domain does not pass. No example address is
// written out here: an address in a tracked file is what the scan is for.
const MAIL_OK = /^(?:noreply@github\.com|[^@\s]+@(?:users\.noreply\.github\.com|(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)*(?:example\.(?:com|org|net)|example|invalid|test|localhost)))$/i;

// Personal detail that has no business in a public repo. Narrow on the German
// side, so ordinary words do not fire, and broad on anything that names or
// reaches a person.
const PERSONAL = [
  [/\bCH\d{2}[ ]?\d{4}[ ]?\d{4}[ ]?\d{4}[ ]?\d{4}[ ]?\d?/, 'looks like an IBAN'],
  [/\b756\.\d{4}\.\d{4}\.\d{2}\b/, 'Swiss social-security number'],
  [/\bBE[ ]?\d{5,6}\b/, 'vehicle plate'],
  [/\+41[ ]?\d{2}[ ]?\d{3}[ ]?\d{2}[ ]?\d{2}|\b07[5-9][ ]?\d{3}[ ]?\d{2}[ ]?\d{2}\b/, 'Swiss phone number'],
  [/\b[A-ZÄÖÜ][a-zäöü]+(strasse|gasse|weg|platz)\s+\d{1,3}\b/, 'street address'],
  // A path into somebody's home directory names the person and the machine.
  [/\/(?:Users|home)\/(?!node\/|runner\/)[A-Za-z0-9._-]+\//, 'local home path'],
];

// The sample accounts of the Swiss QR-bill guidelines (SIX) and the example
// IBAN of the Swiss banks: published test values that belong to nobody, which
// the payment tests need. Exactly these, not a pattern, and in the tests (and
// this list) only.
const PUBLIC_SAMPLES = /\b(?:CH4431999123000889012|CH4431999123000889013|CH5800791123000889012|CH9300762011623852957|CH9300762011623852958)\b/g;

// The lockfile is scanned too: it is where a registry URL with credentials
// ends up. Binary assets are skipped for the text rules, but a tracked PDF or
// screenshot is reported, because this repository has no reason to hold one.
//
// `git ls-files -z`, because without it git prints a path with anything
// outside printable ASCII in quotes with escaped bytes, which neither
// `git cat-file` nor readFileSync can open, and the name rules would see a
// name that ends in a quote. The bytes are kept as bytes: a path is not always
// valid UTF-8, so the staged copy is fetched by object id and the working copy
// is opened by the raw path, and nothing has to survive a round trip through a
// string.
function trackedEntries() {
  const raw = execFileSync('git', ['ls-files', '-sz'], { maxBuffer: 64 * 1024 * 1024 });
  const byPath = new Map();
  for (let start = 0; start < raw.length;) {
    let end = raw.indexOf(0, start);
    if (end < 0) end = raw.length;
    const record = raw.subarray(start, end);
    start = end + 1;
    // `<mode> SP <object> SP <stage> TAB <path>`, everything before the tab is
    // ASCII, the path after it is whatever bytes git holds.
    const tab = record.indexOf(0x09);
    if (tab < 0) continue;
    const [mode, sha, stage] = record.subarray(0, tab).toString('latin1').split(' ');
    const path = record.subarray(tab + 1);
    // latin1 maps bytes one to one, so it is the right key for a path and for
    // the ASCII name rules; the UTF-8 reading is for the report only.
    const bytes = path.toString('latin1');
    const entry = byPath.get(bytes) || { path, bytes, name: path.toString('utf8'), mode, sha: null };
    // Only stage 0 is a staged copy. A conflicted path has none, and its
    // working copy is scanned all the same.
    if (stage === '0') entry.sha = sha;
    byPath.set(bytes, entry);
  }
  return [...byPath.values()];
}

const tracked = trackedEntries();
const BINARY = /\.(png|jpg|jpeg|gif|pdf|ico|zip|gz)$/i;
const files = tracked.filter(e => !BINARY.test(e.bytes));

// Terms that identify people cannot be listed here, because writing them down
// in a public repository is what this guards against. They live in an
// untracked deny list file, one literal per line. CI has no such file and
// skips the check; it runs on the machine that has one.
const DENY_LIST_PATH = process.env.HYGIENE_DENY_LIST || join(homedir(), '.config', 'mcp-hygiene', 'denylist.txt');
const nfc = s => s.normalize('NFC').toLowerCase();
const denyList = existsSync(DENY_LIST_PATH)
  ? readFileSync(DENY_LIST_PATH, 'utf8').split('\n').map(l => l.trim())
      .filter(l => l && !l.startsWith('#')).map(nfc)
  : null;

let bad = 0;
for (const e of files) {
  // A gitlink is another repository's commit id, not a file here: there is
  // nothing to open and nothing to leak.
  if (e.mode === '160000') continue;
  // Both copies, because they are two exposures: a commit holds the index, a
  // package holds the working tree, and a secret staged and then wiped from
  // disk (or the other way round) would pass a scan of only one. Identical
  // content is scanned once, and each copy keeps its own name for the report.
  // git's stderr goes nowhere: an object it cannot resolve is handled below.
  const versions = new Map();
  const note = (body, where) => versions.set(body, versions.has(body) ? `${versions.get(body)}, ${where}` : where);
  if (e.sha) {
    try {
      note(execFileSync('git', ['cat-file', 'blob', e.sha], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }), 'index');
    } catch {
      // The index names this copy and it cannot be read: an object that is
      // gone, or one too large for the buffer. A commit would still hold it,
      // so a clean working tree copy must not stand in for it.
      console.log(`FAIL  ${e.name}: the staged copy could not be read, it was not scanned`); bad++;
    }
  }
  try { note(readFileSync(e.path, 'utf8'), 'working tree'); } catch { /* deleted from disk */ }
  // A tracked path with no readable copy is a failure, not a clean file.
  if (!versions.size) {
    console.log(`FAIL  ${e.name}: tracked, but no copy of it could be read, nothing was scanned`); bad++; continue;
  }
  for (const [body, where] of versions) {
    // Each copy on its own, so a line number is the line in that copy.
    const at = `${e.name} (${where})`;
    // A source file writes a multi-line text as one string with \n in it, two
    // characters, not a break. The word-boundary anchors would see `n` running
    // into the next word, so the escapes are read as the breaks they stand for.
    const samples = e.name.startsWith('test/') || e.name === 'scripts/hygiene.mjs';
    const scan = body.replace(/\\[nrt]/g, ' ').replace(samples ? PUBLIC_SAMPLES : /(?!)/g, ' ');
    for (const [re, what] of [...SECRETS, ...PERSONAL]) {
      const m = re.exec(scan);
      // Location and category only: printing the match would put the secret
      // into the CI log of the job that exists to keep it out.
      if (m) { console.log(`FAIL  ${at}:${scan.slice(0, m.index).split('\n').length}: ${what} (${m[0].length} chars)`); bad++; }
    }
    for (const m of body.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g)) {
      // `git@github.com:owner/repo` is an SSH URL, not somebody's address; the
      // trailing colon is what tells the two apart.
      if (m[0].startsWith('git@') && body[m.index + m[0].length] === ':') continue;
      // The address is the finding, and it is the thing that must not be echoed;
      // the domain is enough to find it.
      if (!MAIL_OK.test(m[0])) { console.log(`FAIL  ${at}: email address at @${m[0].split('@')[1]}`); bad++; }
    }
    // Compared NFC-folded: a name can arrive in NFD, and a byte-exact search
    // would walk past it.
    for (const term of denyList || []) {
      if (nfc(scan).includes(term)) { console.log(`FAIL  ${at}: deny list term (${term.length} chars)`); bad++; }
    }
  }
}

// A session or state file must never be tracked, whatever .gitignore says.
// `.env.local` and `.env.production` count as well as `.env`.
for (const e of tracked) {
  if (/(^|\/)(state\.json|\.env(\..+)?|.*token.*cache.*)$/.test(e.bytes) && !/\.env\.(example|sample|template)$/.test(e.bytes)) {
    console.log(`FAIL  ${e.name}: session/credential file is tracked`); bad++;
  }
  if (/\.(pdf|png|jpg|jpeg)$/i.test(e.bytes)) { console.log(`FAIL  ${e.name}: a tracked document or screenshot, these repos have no reason to hold one`); bad++; }
}

// Commits carry an identity too, and no scan of the working tree can see it.
// On a shallow CI clone only the tip is visible, which is the commit that
// would bring a bad identity in.
try {
  const idents = new Set(execFileSync('git', ['log', '--all', '--format=%ae%n%ce'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n').filter(Boolean));
  for (const mail of idents) {
    if (!MAIL_OK.test(mail)) { console.log(`FAIL  commit identity is not anonymous (@${mail.split('@')[1]})`); bad++; }
  }
} catch { /* no history to inspect, e.g. an export rather than a clone */ }

// The path is shown with ~ for the home directory: this line lands in CI logs
// and in pasted terminal output, and a home directory names its owner.
// HOME may end in a slash, which join() has dropped from the path above.
const home = homedir().replace(/[\\/]+$/, '');
const shownDenyList = DENY_LIST_PATH.startsWith(home + sep) ? `~${DENY_LIST_PATH.slice(home.length)}` : DENY_LIST_PATH;
if (!denyList) console.log(`note  no deny list at ${shownDenyList}, name check skipped`);
console.log(bad ? `\n${bad} problem(s)` : `ok    ${files.length} tracked files clean`);
process.exit(bad ? 1 : 0);
