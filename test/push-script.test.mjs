// public/push.js (the notifications page), public/lib/push.js and the sign-out
// part of public/more.js, run in a node:vm context with a fake browser: what
// the page asks the browser and the server, and in what order. The permission
// prompt must come only from the tap, never from loading the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { element, plain, run, settle } from './fixtures/dom.mjs';
import { control } from './fixtures/people-dom.mjs';

const KEY_TEXT = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'; // gitleaks:allow (public key of RFC 8291, appendix A)
const KEY_BYTES = [...Buffer.from(KEY_TEXT, 'base64url')];
const STATES = ['checking', 'no_service_worker', 'no_push', 'ios_install', 'denied', 'refused', 'elsewhere', 'off', 'on', 'failed'];

/**
 * The notifications page and a browser. `permission` is what Notification says
 * before anything, `asks` what the prompt gives. `existing` is a subscription
 * the browser already has (`{ key }` for another server key), `check` what the
 * server answers to "is this one mine", `answer(method, path, body)` the rest.
 */
function world({
  permission = 'default', asks = 'granted', existing = null, check = true, elsewhere = false, hold = null, answer = () => ({ status: 200, data: {} }),
  userAgent = 'Mozilla/5.0 (X11; Linux x86_64)', standalone = false, worker = true, pushManager = true, notification = true, subscribeFails = false, kindsOn = false,
} = {}) {
  const sent = [];
  const log = [];
  const state = { permission };
  let sub = existing ? makeSub(existing) : null;
  function makeSub({ endpoint = 'https://fcm.googleapis.com/fcm/send/Example_current', key } = {}) {
    return {
      endpoint,
      options: { applicationServerKey: key ? Uint8Array.from(key).buffer : Uint8Array.from(KEY_BYTES).buffer },
      toJSON: () => ({ endpoint, keys: { p256dh: 'Example_p256dh', auth: 'Example_auth' } }),
      unsubscribe: async () => { log.push('unsubscribe'); sub = null; return true; },
    };
  }
  const registration = {
    pushManager: {
      getSubscription: async () => sub,
      subscribe: async options => {
        log.push(`subscribe ${JSON.stringify({ userVisibleOnly: options.userVisibleOnly, key: [...options.applicationServerKey] })}`);
        if (subscribeFails) throw new Error('the browser refused');
        sub = makeSub();
        return sub;
      },
    },
  };
  const call = async (method, path, body) => {
    sent.push({ method, path, body });
    if (path === '/api/push/check') return hold ? hold.then(() => ({ status: 200, data: { subscribed: check, elsewhere } })) : { status: 200, data: { subscribed: check, elsewhere } };
    return answer(method, path, body);
  };
  const blocks = STATES.map(name => element({ dataset: { state: name }, hidden: true }));
  const on = control({ hidden: true });
  const off = control({ hidden: true });
  const device = element({
    dataset: { key: KEY_TEXT },
    querySelectorAll: selector => (selector === '[data-state]' ? blocks : []),
  });
  const answers = {};
  const checkbox = name => {
    answers[name] = element();
    return control({ name, checked: kindsOn, type: 'checkbox', closest: () => ({ querySelector: () => answers[name] }) });
  };
  const boxes = ['expense', 'settlement', 'list', 'chore'].map(checkbox);
  const kinds = element({ dataset: { msgSaved: 'Saved.', msgServer: 'Server error.' }, querySelectorAll: selector => (selector === 'input[type="checkbox"]' ? boxes : selector === '.push-saved' ? Object.values(answers) : []) });
  const ids = { 'push-device': device, 'push-on': on, 'push-off': off, 'push-kinds': kinds };
  const events = {};
  const doc = { hidden: false, getElementById: id => ids[id] ?? null, addEventListener: (type, fn) => { events[`document ${type}`] = fn; } };
  const navigator = { userAgent, platform: 'Linux', maxTouchPoints: 0, ...(worker ? { serviceWorker: { ready: Promise.resolve(registration) } } : {}), ...(standalone ? { standalone: true } : {}) };
  const NotificationFake = { get permission() { return state.permission; }, requestPermission: async () => { log.push('requestPermission'); state.permission = asks; return asks; } };
  const win = { addEventListener: (type, fn) => { events[`window ${type}`] = fn; }, navigator, matchMedia: () => ({ matches: false }), ...(pushManager ? { PushManager: function PushManager() {} } : {}), ...(notification ? { Notification: NotificationFake } : {}) };
  const calls = run(['lib/push.js', 'push.js'], {
    window: win,
    navigator,
    ...(notification ? { Notification: NotificationFake } : {}),
    document: doc,
    call,
    atob: text => Buffer.from(text, 'base64').toString('latin1'),
  });
  const shown = () => blocks.filter(b => !b.hidden).map(b => b.dataset.state);
  return { calls, sent, log, blocks, on, off, device, boxes, answers, events, doc, kinds, shown, state, sub: () => sub };
}

/** Waits for the check the script makes at the start. */
const loaded = async w => { await settle(); await settle(); return w; };

test('loading the page asks the browser nothing that prompts: no permission request, no subscription', async () => {
  const w = await loaded(world());
  assert.deepEqual(w.log, []);
  assert.deepEqual(w.shown(), ['off']);
  assert.equal(w.on.hidden, false);
  assert.equal(w.off.hidden, true);
});

test('each thing a browser cannot do has its own text, and no button', async () => {
  const cases = [
    ['no service worker', { worker: false }, 'no_service_worker'],
    ['no PushManager', { pushManager: false }, 'no_push'],
    ['no Notification', { notification: false }, 'no_push'],
    ['an iPhone in a browser tab, even though it says nothing else is missing', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }, 'ios_install'],
    ['an iPad in a browser tab', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', pushManager: false }, 'ios_install'],
  ];
  for (const [name, options, expected] of cases) {
    const w = await loaded(world(options));
    assert.deepEqual(w.shown(), [expected], name);
    assert.equal(w.on.hidden, true, `${name}: no button to turn on`);
    assert.equal(w.off.hidden, true);
    assert.deepEqual(w.log, [], name);
    assert.equal(w.sent.length, 0, `${name}: the server is not asked`);
  }
});

test('an iPhone app on the home screen can do it', async () => {
  const w = await loaded(world({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', standalone: true }));
  assert.deepEqual(w.shown(), ['off']);
});

test('a refused permission is said so, with no button, and the server is not asked', async () => {
  const w = await loaded(world({ permission: 'denied' }));
  assert.deepEqual(w.shown(), ['denied']);
  assert.equal(w.on.hidden, true);
  assert.equal(w.sent.length, 0);
});

test('a browser that is subscribed and known to the server shows "on" and the button to turn it off', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {} }));
  assert.deepEqual(w.shown(), ['on']);
  assert.equal(w.off.hidden, false);
  assert.equal(w.on.hidden, true);
  assert.deepEqual(plain(w.sent), [{ method: 'POST', path: '/api/push/check', body: { endpoint: 'https://fcm.googleapis.com/fcm/send/Example_current' } }]);
});

test('a browser that is subscribed but unknown to the server (taken over, or cleaned up) shows "off"', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {}, check: false }));
  assert.deepEqual(w.shown(), ['off']);
});

test('the tap on "turn on" asks for the permission first, then subscribes with the server key, and tells the server', async () => {
  const w = await loaded(world());
  await w.on.listeners.click();
  assert.deepEqual(w.log, ['requestPermission', `subscribe ${JSON.stringify({ userVisibleOnly: true, key: KEY_BYTES })}`]);
  assert.deepEqual(plain(w.sent.at(-1)), { method: 'POST', path: '/api/push/subscription', body: { endpoint: 'https://fcm.googleapis.com/fcm/send/Example_current', keys: { p256dh: 'Example_p256dh', auth: 'Example_auth' } } });
  assert.deepEqual(w.shown(), ['on']);
  assert.equal(w.off.hidden, false);
  assert.equal(w.on.disabled, false);
});

test('when the person says no, or closes the prompt, nothing is subscribed and the page says which', async () => {
  const denied = await loaded(world({ asks: 'denied' }));
  await denied.on.listeners.click();
  assert.deepEqual(denied.log, ['requestPermission']);
  assert.deepEqual(denied.shown(), ['refused'], 'said now, not the text for a block of long ago');
  const closed = await loaded(world({ asks: 'default' }));
  await closed.on.listeners.click();
  assert.deepEqual(closed.shown(), ['off'], 'the prompt was closed without an answer: still off, and the button is still there');
  assert.equal(closed.on.hidden, false);
  assert.deepEqual(closed.sent.filter(s => s.path === '/api/push/subscription'), []);
});

test('an allowed permission is not asked again, and a subscription the browser already has is reused', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {}, check: false }));
  await w.on.listeners.click();
  assert.deepEqual(w.log, [], 'no prompt and no new subscription');
  assert.equal(w.sent.at(-1).path, '/api/push/subscription');
  assert.deepEqual(w.shown(), ['on']);
});

test('a subscription made with another server key is dropped and made again', async () => {
  const w = await loaded(world({ permission: 'granted', existing: { key: [1, 2, 3] }, check: false }));
  await w.on.listeners.click();
  assert.deepEqual(w.log, ['unsubscribe', `subscribe ${JSON.stringify({ userVisibleOnly: true, key: KEY_BYTES })}`]);
  assert.deepEqual(w.shown(), ['on']);
});

test('when the server refuses, the new subscription is thrown away again, so none is left that nothing will use', async () => {
  const w = await loaded(world({ answer: () => ({ status: 409, data: { error: 'x' } }) }));
  await w.on.listeners.click();
  assert.deepEqual(w.log.slice(1), [`subscribe ${JSON.stringify({ userVisibleOnly: true, key: KEY_BYTES })}`, 'unsubscribe']);
  assert.deepEqual(w.shown(), ['failed']);
  assert.equal(w.on.hidden, false, 'it can be tried again');
  assert.equal(w.on.disabled, false);
});

test('when the browser refuses to subscribe, the page says it failed and goes on', async () => {
  const w = await loaded(world({ subscribeFails: true }));
  await w.on.listeners.click();
  assert.deepEqual(w.shown(), ['failed']);
  assert.equal(w.on.disabled, false);
});

test('"turn off" tells the server first and then drops the subscription', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {} }));
  await w.off.listeners.click();
  assert.deepEqual(plain(w.sent.at(-1)), { method: 'DELETE', path: '/api/push/subscription', body: { endpoint: 'https://fcm.googleapis.com/fcm/send/Example_current' } });
  assert.deepEqual(w.log, ['unsubscribe']);
  assert.deepEqual(w.shown(), ['off']);
});

test('"turn off" keeps the subscription when the server could not be told, so the page still says "on"', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {}, answer: () => ({ status: 0, data: null }) }));
  await w.off.listeners.click();
  assert.deepEqual(w.log, []);
  assert.deepEqual(w.shown(), ['failed']);
  assert.equal(w.off.disabled, false);
});

test('a kind is saved when its box changes, and a refused save puts the box back', async () => {
  const w = await loaded(world());
  const list = w.boxes.find(b => b.name === 'list');
  list.checked = true;
  await list.listeners.change();
  assert.deepEqual(plain(w.sent.at(-1)), { method: 'PUT', path: '/api/push/kinds', body: { kinds: { list: true } } });
  assert.equal(w.answers.list.textContent, 'Saved.', 'the answer is beside the switch that was tapped');
  assert.equal(list.checked, true);
  const chore = w.boxes.find(b => b.name === 'chore');
  chore.checked = false;
  await chore.listeners.change();
  assert.equal(w.answers.list.textContent, '', 'the old answer is gone');
  assert.equal(w.answers.chore.textContent, 'Saved.');
  const broken = await loaded(world({ answer: () => ({ status: 500, data: null }) }));
  const kept = broken.boxes.find(b => b.name === 'chore');
  kept.checked = true;
  await kept.listeners.change();
  assert.equal(kept.checked, false, 'back to what it was');
  assert.equal(broken.answers.chore.textContent, 'Server error.');
});

test('a switch is disabled while its save is in flight, so two saves of one switch cannot cross', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const w = await loaded(world({ answer: () => held.then(() => ({ status: 200, data: {} })) }));
  const list = w.boxes.find(b => b.name === 'list');
  list.checked = true;
  const saving = list.listeners.change();
  await settle();
  assert.equal(list.disabled, true, 'no second tap while the first save is out');
  release();
  await saving;
  assert.equal(list.disabled, false);
  assert.equal(w.sent.filter(s => s.path === '/api/push/kinds').length, 1);
  const failing = await loaded(world({ answer: () => ({ status: 500, data: null }) }));
  const box = failing.boxes.find(b => b.name === 'chore');
  await box.listeners.change();
  assert.equal(box.disabled, false, 'a failed save frees it too');
});

test('the page without keys on the server has only the kinds, and the script does not fail without the device card', () => {
  const kinds = element({ dataset: { msgSaved: 'Saved.', msgServer: 'x' }, querySelectorAll: () => [] });
  assert.doesNotThrow(() => run(['lib/push.js', 'push.js'], { window: {}, navigator: {}, document: { getElementById: id => (id === 'push-kinds' ? kinds : null) }, call: async () => ({ status: 200, data: {} }), atob: () => '' }));
});

// -- the shared part and the way out ---------------------------------------------

test('keyBytes turns the server key from base64url into the bytes the browser wants', async () => {
  const w = world();
  assert.deepEqual([...w.calls.context.keyBytes(KEY_TEXT)], KEY_BYTES);
});

test('turnOffThisDevice never throws and says whether it found a subscription', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {} }));
  const { turnOffThisDevice } = w.calls.context;
  assert.equal(await turnOffThisDevice(w.calls.context.window), true);
  assert.deepEqual(w.log, ['unsubscribe']);
  assert.equal(await turnOffThisDevice(w.calls.context.window), false, 'nothing left');
  const broken = { navigator: { serviceWorker: { ready: Promise.reject(new Error('no worker')) } } };
  broken.navigator.serviceWorker.ready.catch(() => {});
  assert.equal(await turnOffThisDevice(broken), false);
  assert.equal(await turnOffThisDevice({}), false);
  const stuck = { navigator: { serviceWorker: { ready: new Promise(() => {}) } } };
  assert.equal(await w.calls.context.readyRegistration(stuck, 10), null, 'a worker that never gets ready does not hold the page');
});

test('turnOffThisDevice drops the browser subscription without waiting for the server', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {}, answer: () => new Promise(() => {}) }));
  // The server never answers the DELETE; the sign-out gives up after two seconds.
  w.calls.context.turnOffThisDevice(w.calls.context.window).catch(() => {});
  await settle();
  await settle();
  assert.deepEqual(w.sent.filter(s => s.method === 'DELETE').map(s => s.body.endpoint), ['https://fcm.googleapis.com/fcm/send/Example_current']);
  assert.deepEqual(w.log, ['unsubscribe'], 'the device no longer receives, whatever the server does');
});

/** The More page: the reset button, the sign-out link and a browser with or without a subscription. */
function morePage({ existing = true, deleteStatus = 200 } = {}) {
  const sent = [];
  const events = [];
  const link = control({ href: 'https://hushaut.example.com/cdn-cgi/access/logout' });
  const sub = existing ? { endpoint: 'https://fcm.googleapis.com/fcm/send/Example_current', unsubscribe: async () => { events.push('unsubscribe'); } } : null;
  const navigator = { serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub } }) } };
  const timers = [];
  run(['lib/push.js', 'more.js'], {
    document: { getElementById: () => null, querySelector: selector => (selector === 'a[href="/cdn-cgi/access/logout"]' ? link : null) },
    navigator,
    window: { navigator },
    location: { assign: url => events.push(`assign ${url}`), reload: () => events.push('reload') },
    call: async (method, path, body) => { sent.push({ method, path, body }); return { status: deleteStatus, data: {} }; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
  });
  const click = (event = {}) => {
    const e = { defaultPrevented: false, button: 0, preventDefault() { this.defaultPrevented = true; }, ...event };
    const done = link.listeners.click(e);
    return { e, done };
  };
  return { click, sent, events, timers };
}

test('signing out first turns this device off, then follows the link', async () => {
  const page = morePage();
  const { e, done } = page.click();
  assert.equal(e.defaultPrevented, true, 'the page waits for the server before it leaves');
  await done;
  assert.deepEqual(plain(page.sent), [{ method: 'DELETE', path: '/api/push/subscription', body: { endpoint: 'https://fcm.googleapis.com/fcm/send/Example_current' } }]);
  assert.deepEqual(page.events, ['unsubscribe', 'assign https://hushaut.example.com/cdn-cgi/access/logout']);
});

test('a device with no subscription signs out at once, and a click with a modifier key is left to the browser', async () => {
  const none = morePage({ existing: false });
  await none.click().done;
  assert.deepEqual(none.sent, []);
  assert.deepEqual(none.events, ['assign https://hushaut.example.com/cdn-cgi/access/logout']);
  const modified = morePage();
  for (const event of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }, { defaultPrevented: true }]) {
    const { e, done } = modified.click(event);
    await done;
    assert.equal(e.defaultPrevented, event.defaultPrevented === true, JSON.stringify(event));
  }
  assert.deepEqual(modified.sent, []);
  assert.deepEqual(modified.events, []);
});

test('signing out does not wait for ever: after two seconds the link is followed whatever the browser is doing', async () => {
  const page = morePage();
  // A subscription that never lets go: the fake timer for the two seconds is fired by the test.
  const hung = morePage({ existing: true });
  hung.click();
  const wait = hung.timers.find(t => t.ms === 2000);
  assert.ok(wait, 'a two second limit is set');
  wait.fn();
  await settle();
  await settle();
  assert.ok(hung.events.some(line => line.startsWith('assign ')), 'it left');
  assert.ok(page.timers.length >= 0);
});

test('while the page checks, it says so: the card is never a blank gap, and the wait ends in a state', async () => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const w = world({ permission: 'granted', existing: {}, hold });
  await settle();
  await settle();
  assert.deepEqual(w.shown(), ['checking'], 'the check is still running');
  assert.equal(w.on.hidden, true);
  release();
  await settle();
  await settle();
  assert.deepEqual(w.shown(), ['on']);
});

test('a device that another household or person holds says so and offers to move it here', async () => {
  const w = await loaded(world({ permission: 'granted', existing: {}, check: false, elsewhere: true }));
  assert.deepEqual(w.shown(), ['elsewhere']);
  assert.equal(w.on.hidden, false);
  assert.equal(w.off.hidden, true, 'there is nothing of this household to turn off');
});

test('a blocked or refused permission is looked at again when the person comes back to the tab, with no reload', async () => {
  for (const asks of ['denied', 'blocked']) {
    const w = await loaded(world(asks === 'denied' ? { permission: 'denied' } : { asks: 'denied' }));
    if (asks === 'blocked') await w.on.listeners.click();
    assert.ok(['denied', 'refused'].includes(w.shown()[0]));
    w.state.permission = 'granted';
    w.doc.hidden = true;
    w.events['document visibilitychange']();
    await settle();
    assert.ok(['denied', 'refused'].includes(w.shown()[0]), 'a hidden tab is not looked at');
    w.doc.hidden = false;
    w.events['window focus']();
    await loaded(w);
    assert.deepEqual(w.shown(), ['off'], 'allowed in the settings: the banner goes and the button is there');
    assert.equal(w.on.hidden, false);
  }
  const on = await loaded(world({ permission: 'granted', existing: {} }));
  const asked = on.sent.length;
  on.events['window focus']();
  await loaded(on);
  assert.equal(on.sent.length, asked, 'a page that is not blocked is not asked again for nothing');
});
