// The notifications page: this device on or off, and the kinds. The browser
// is asked for its permission only inside the tap on "Turn on", never when the
// page loads. A page that cannot do push says why and what to do (the server
// wrote every state as a hidden block; this script shows the true one).
import { call } from './lib/api.js';
import { currentSubscription, keyBytes, readyRegistration, unsupportedReason } from './lib/push.js';

const device = document.getElementById('push-device');
const on = document.getElementById('push-on');
const off = document.getElementById('push-off');

/** Shows the state block called `name` and the button that goes with it. */
function show(name) {
  for (const block of device.querySelectorAll('[data-state]')) block.hidden = block.dataset.state !== name;
  on.hidden = !['off', 'failed', 'elsewhere'].includes(name);
  off.hidden = name !== 'on';
  current = name;
}

/** The state block that is shown now. */
let current = '';

/** `on` when this browser's subscription is one the server holds for this person here, `elsewhere` when another household or person holds it, else `off`. */
async function subscribed(subscription) {
  if (!subscription) return 'off';
  const { status, data } = await call('POST', '/api/push/check', { endpoint: subscription.endpoint });
  if (status !== 200) throw new Error('check failed');
  if (data?.subscribed === true) return 'on';
  return data?.elsewhere === true ? 'elsewhere' : 'off';
}

/** What this device is now: reads the permission, the subscription and the server. The wait is shown, never a blank card. */
async function refresh() {
  show('checking');
  const reason = unsupportedReason();
  if (reason) return show(reason);
  if (Notification.permission === 'denied') return show('denied');
  try {
    return show(await subscribed(await currentSubscription()));
  } catch {
    return show('failed');
  }
}

/** The tap on "Turn on". The permission prompt is the first thing that happens, and only here. */
async function turnOn() {
  on.disabled = true;
  try {
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') return show(permission === 'denied' ? 'refused' : 'off');
    const registration = await readyRegistration();
    if (!registration) return show('failed');
    const key = keyBytes(device.dataset.key);
    let subscription = await registration.pushManager.getSubscription();
    // A subscription made with another server key (the operator changed it) cannot be reused.
    if (subscription && !sameKey(subscription.options?.applicationServerKey, key)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    const fresh = !subscription;
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { status } = await call('POST', '/api/push/subscription', subscription.toJSON());
    if (status !== 200) {
      // The server does not know it: do not keep a subscription that nothing will ever use.
      if (fresh) await subscription.unsubscribe().catch(() => {});
      return show('failed');
    }
    show('on');
  } catch {
    show('failed');
  } finally {
    on.disabled = false;
  }
}

/** True when the key of an existing subscription is the server's. */
function sameKey(existing, key) {
  if (!existing) return true;
  const have = new Uint8Array(existing);
  return have.length === key.length && have.every((byte, i) => byte === key[i]);
}

async function turnOff() {
  off.disabled = true;
  try {
    const subscription = await currentSubscription();
    if (subscription) {
      const { status } = await call('DELETE', '/api/push/subscription', { endpoint: subscription.endpoint });
      if (status !== 200) return show('failed');
      await subscription.unsubscribe();
    }
    show('off');
  } catch {
    show('failed');
  } finally {
    off.disabled = false;
  }
}

if (device) {
  on.addEventListener('click', turnOn);
  off.addEventListener('click', turnOff);
  refresh();
  // A person who allows notifications in the settings of the browser comes back to this tab: look again, so that the banner does not wait for a reload.
  const again = () => { if (['denied', 'refused'].includes(current) && !document.hidden) refresh(); };
  document.addEventListener('visibilitychange', again);
  window.addEventListener('focus', again);
}

// The kinds: each switch saves at once, and says so beside itself. It goes back to what it was when the save fails.
const kinds = document.getElementById('push-kinds');
if (kinds) {
  const answers = [...kinds.querySelectorAll('.push-saved')];
  for (const box of kinds.querySelectorAll('input[type="checkbox"]')) {
    const answer = box.closest('.field')?.querySelector('.push-saved');
    box.addEventListener('change', async () => {
      const wanted = box.checked;
      for (const other of answers) other.textContent = '';
      // One save at a time per switch: two in flight could reach the server in the other order, and an older failure would put back what a newer save changed.
      box.disabled = true;
      try {
        const { status: code } = await call('PUT', '/api/push/kinds', { kinds: { [box.name]: wanted } });
        if (code === 200) {
          if (answer) answer.textContent = kinds.dataset.msgSaved;
          return;
        }
        box.checked = !wanted;
        if (answer) answer.textContent = kinds.dataset.msgServer;
      } finally {
        box.disabled = false;
      }
    });
  }
}
