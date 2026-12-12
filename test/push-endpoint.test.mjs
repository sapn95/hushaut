import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENDPOINT_MAX, PUSH_DOMAINS, PUSH_HOSTS, checkedEndpoint, isPushHost } from '../src/push/endpoint.mjs';

test('the list is short and holds exactly the push services of the browsers', () => {
  assert.deepEqual([...PUSH_HOSTS], ['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
  assert.deepEqual([...PUSH_DOMAINS], ['.push.apple.com', '.notify.windows.com']);
});

test('the real shapes of the four services pass, and come back in one written form', () => {
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/Example_token',
    'https://fcm.googleapis.com/wp/Example_token',
    'https://updates.push.services.mozilla.com/wpush/v2/Example_token',
    'https://web.push.apple.com/Example_token',
    'https://wns2-par02p.notify.windows.com/w/?token=Example_token',
  ]) assert.equal(checkedEndpoint(endpoint), endpoint, endpoint);
  assert.equal(checkedEndpoint('HTTPS://FCM.GOOGLEAPIS.COM/fcm/send/x'), 'https://fcm.googleapis.com/fcm/send/x', 'the host is lower case, so the same browser compares equal');
});

test('http, credentials, a port and a fragment are refused', () => {
  for (const endpoint of [
    'http://fcm.googleapis.com/fcm/send/x',
    ['https://user:secret', 'fcm.googleapis.com/fcm/send/x'].join('@'),
    ['https://user', 'fcm.googleapis.com/fcm/send/x'].join('@'),
    'https://fcm.googleapis.com:8443/fcm/send/x',
    'https://fcm.googleapis.com:443/fcm/send/x'.replace(':443', ':444'),
    'https://fcm.googleapis.com/fcm/send/x#frag',
  ]) assert.equal(checkedEndpoint(endpoint), null, endpoint);
});

test('a host that only looks like a push service is refused', () => {
  for (const endpoint of [
    'https://evil.example.com/',
    'https://fcm.googleapis.com.evil.example.com/x',
    'https://evilfcm.googleapis.com/x',
    'https://googleapis.com/x',
    'https://x.fcm.googleapis.com/x',
    'https://push.apple.com/x',
    'https://a.b.push.apple.com/x',
    'https://web.push.apple.com.evil.example.com/x',
    'https://evil-push.apple.com@evil.example.com/x',
    'https://notify.windows.com/x',
    'https://x.y.notify.windows.com/x',
    'https://127.0.0.1/x',
    'https://localhost/x',
    'https://[::1]/x',
    'https://-bad.push.apple.com/x',
    'https://web.push.apple.com.:443/x',
  ]) assert.equal(checkedEndpoint(endpoint), null, endpoint);
  assert.equal(isPushHost('web.push.apple.com'), true);
  assert.equal(isPushHost('.push.apple.com'), false);
});

test('anything that is no address, or too long, is refused', () => {
  for (const value of [undefined, null, 42, {}, [], '', 'not a url', '//fcm.googleapis.com/x', 'javascript:alert(1)', `https://fcm.googleapis.com/${'a'.repeat(ENDPOINT_MAX)}`]) assert.equal(checkedEndpoint(value), null, String(value).slice(0, 30));
  assert.ok(checkedEndpoint(`https://fcm.googleapis.com/${'a'.repeat(ENDPOINT_MAX - 'https://fcm.googleapis.com/'.length)}`), 'exactly the limit passes');
});
