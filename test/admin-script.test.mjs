// public/admin.js in a node:vm context with a fake document. `call` and `go`
// are fakes here: what these tests check is the script's own logic, which
// path and body it sends for each button, where it goes on success, and what
// it shows for a refusal. That `call` puts the household in front of a path
// is tested with the other scripts (sw and links tests of the frame).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plain, run, settle } from './fixtures/dom.mjs';
import { control, element, fakeForm, withSelectors } from './fixtures/people-dom.mjs';

/** The world of one page: forms as the server writes them, in the lists the script asks for. */
function page({ answer = () => ({ status: 200, data: {} }) } = {}) {
  const sent = [];
  const went = [];
  const call = async (method, path, body) => { sent.push({ method, path, body }); return answer(method, path); };
  const go = path => went.push(path);

  const named = (names, values, dataset) => fakeForm({ names, values, dataset });
  const household = named(['name'], { name: 'Example_Home' });
  const invite = named(['email', 'name', 'short', 'language', 'role'], { email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'de', role: 'member' });
  invite.fields.short.dataset.taken = 'LU,MA';
  const attach = named(['email'], { email: 'second@example.com' }, { attach: '2' });
  const edit = named(['name', 'short', 'language'], { name: 'Mara', short: 'MR', language: 'en' }, { edit: '2', version: '4' });
  const deactivate = named([], {}, { deactivate: '2', version: '4' });
  const remove = named([], {}, { remove: '3' });
  const signin = named([], {}, { signin: '12' });
  const picture = named([], {}, { picture: '2' });
  const row = named([], {}, { person: '2', version: '4', msgStale: 'Stale.' });
  const toRole = control({ dataset: { role: 'admin' } });
  const toActive = control({ dataset: { active: 'true' } });
  withSelectors(row.form, { '[data-role]': [toRole], '[data-active]': [toActive] });

  const ids = { household: household.form, invite: invite.form };
  const lists = {
    '[data-open]': [], '[data-close]': [],
    'form[data-attach]': [attach.form], 'form[data-edit]': [edit.form], 'form[data-deactivate]': [deactivate.form],
    'form[data-remove]': [remove.form], 'form[data-signin]': [signin.form], 'form[data-picture]': [picture.form], 'form[data-person]': [row.form],
  };
  const document = {
    getElementById: id => ids[id] ?? household.document.getElementById(id) ?? invite.document.getElementById(id) ?? null,
    querySelectorAll: selector => lists[selector] ?? [],
    createElement: tag => element({ tag, href: '', textContent: '' }),
  };
  const calls = run(['lib/form.js', 'people.js', 'admin.js'], { document, call, go });
  const fire = async form => {
    let prevented = false;
    await form.listeners.submit({ preventDefault: () => { prevented = true; } });
    await settle();
    return prevented;
  };
  return { sent, went, fire, calls, household, invite, attach, edit, deactivate, remove, signin, picture, row, toRole, toActive, document };
}

test('the household form sends the name and goes back to the page with the notice', async () => {
  const p = page();
  assert.equal(await p.fire(p.household.form), true, 'the browser\'s own submit is stopped');
  assert.deepEqual(plain(p.sent), [{ method: 'PUT', path: '/api/household', body: { name: 'Example_Home' } }]);
  assert.deepEqual(p.went, ['/more/admin?saved=1']);
});

test('invite sends the five fields, goes on 201 only, and proposes a short code from the name', async () => {
  const p = page({ answer: () => ({ status: 201, data: { id: 5 } }) });
  await p.fire(p.invite.form);
  assert.deepEqual(plain(p.sent), [{ method: 'POST', path: '/api/members/invite', body: { email: 'noah@example.com', name: 'Noah', short: 'NO', language: 'de', role: 'member' } }]);
  assert.deepEqual(p.went, ['/more/admin?saved=1']);
  p.invite.fields.name.value = 'Mara';
  p.invite.fields.name.listeners.input();
  assert.equal(p.invite.fields.short.value, 'MR', 'MA is in use');
  const odd = page({ answer: () => ({ status: 200, data: {} }) });
  await odd.fire(odd.invite.form);
  assert.deepEqual(odd.went, [], 'invite makes a person: 200 is not what it expects');
});

test('a refusal on a field shows under the field, and one without a field in the banner, and the page stays', async () => {
  const p = page({ answer: () => ({ status: 409, data: { error: 'A person with this address exists already in this household.', field: 'email' } }) });
  await p.fire(p.invite.form);
  assert.equal(p.invite.slots['email-error'].textContent, 'A person with this address exists already in this household.');
  assert.equal(p.invite.fields.email.attributes['aria-invalid'], 'true');
  assert.deepEqual(p.went, []);
  const other = page({ answer: () => ({ status: 409, data: { error: 'The household needs at least one active administrator with a sign-in.', field: 'member' } }) });
  await other.fire(other.attach.form);
  assert.equal(other.attach.banner.textContent, 'The household needs at least one active administrator with a sign-in.');
  assert.deepEqual(other.went, []);
});

test('add address, edit, deactivate, remove person and remove sign-in each send their call with the ids and the version the server wrote', async () => {
  const p = page();
  for (const form of [p.attach.form, p.edit.form, p.deactivate.form, p.remove.form, p.signin.form]) await p.fire(form);
  assert.deepEqual(plain(p.sent), [
    { method: 'POST', path: '/api/members/2/attach', body: { email: 'second@example.com' } },
    { method: 'PUT', path: '/api/members/2', body: { name: 'Mara', short: 'MR', language: 'en', version: 4 } },
    { method: 'POST', path: '/api/members/2/active', body: { active: false, version: 4 } },
    { method: 'POST', path: '/api/members/3/remove', body: {} },
    { method: 'POST', path: '/api/signins/12/remove', body: {} },
  ]);
  assert.equal(p.went.length, 5);
});

test('the role and reactivate buttons send from the row\'s version and show a refusal in the row\'s own notice', async () => {
  const p = page();
  p.toRole.click();
  await settle();
  p.toActive.click();
  await settle();
  assert.deepEqual(plain(p.sent), [
    { method: 'POST', path: '/api/members/2/role', body: { role: 'admin', version: 4 } },
    { method: 'POST', path: '/api/members/2/active', body: { active: true, version: 4 } },
  ]);
  const refused = page({ answer: () => ({ status: 409, data: { error: 'You cannot do this to yourself.', field: 'member' } }) });
  refused.toRole.click();
  await settle();
  assert.equal(refused.row.banner.textContent, 'You cannot do this to yourself.');
  assert.deepEqual(refused.went, []);
});

test('a stale version asks for a reload and does not retry or reload by itself', async () => {
  const p = page({ answer: () => ({ status: 409, data: { error: 'old', field: 'version' } }) });
  p.toRole.click();
  await settle();
  assert.equal(p.row.banner.textContent.startsWith('Stale.'), true);
  assert.deepEqual(p.went, []);
  assert.equal(p.sent.length, 1);
});

test('an id that is not a whole number is sent nowhere', async () => {
  for (const bad of ['0', '01', '2/../3', '', 'x', '1e3']) {
    const p = page();
    p.attach.form.dataset.attach = bad;
    p.edit.form.dataset.edit = bad;
    p.deactivate.form.dataset.deactivate = bad;
    p.remove.form.dataset.remove = bad;
    p.signin.form.dataset.signin = bad;
    p.row.form.dataset.person = bad;
    for (const form of [p.attach.form, p.edit.form, p.deactivate.form, p.remove.form, p.signin.form]) await p.fire(form);
    p.toRole.click();
    p.toActive.click();
    await settle();
    assert.deepEqual(p.sent, [], JSON.stringify(bad));
  }
});

test('a role button that names another role is sent nowhere', async () => {
  const p = page();
  p.toRole.dataset.role = 'owner';
  p.toRole.click();
  await settle();
  assert.deepEqual(p.sent, []);
});

test('the script never reads an address from the page: it has no way to find the text of a row', () => {
  const text = readFileSync(new URL('../public/admin.js', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /signin-address|textContent|innerText|innerHTML/);
});

test('removing a picture is a DELETE of that member\'s picture, and a made-up id sends nothing', async () => {
  const p = page();
  await p.fire(p.picture.form);
  assert.deepEqual(plain(p.sent), [{ method: 'DELETE', path: '/api/members/2/picture', body: {} }]);
  assert.deepEqual(p.went, ['/more/admin?saved=1']);
  const bad = page();
  bad.picture.form.dataset.picture = '2/../x';
  await bad.fire(bad.picture.form);
  assert.deepEqual(bad.sent, []);
});
