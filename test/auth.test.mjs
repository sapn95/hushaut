import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccessVerifier, AccessError } from '../src/web/auth.mjs';
import { AUD, TEAM, jwk, otherKey, startCerts, token } from './fixtures/access.mjs';

/** A verifier against a fake Access whose fetches are counted. */
async function verifier(opts = {}) {
  const certs = await startCerts();
  const verify = createAccessVerifier({ teamDomain: TEAM, audience: AUD, allowedEmails: ['luca@example.com'], fetchImpl: certs.fetchImpl, ...opts });
  return { verify, certs };
}

test('a token Access signed for this app and an allowed address passes, with the address in lower case', async () => {
  const { verify, certs } = await verifier();
  try {
    assert.deepEqual(await verify(token({ email: 'Luca@Example.com' })), { email: 'luca@example.com' });
    await verify(token());
    assert.equal(certs.state.hits, 1, 'keys are cached');
  } finally {
    await certs.close();
  }
});

test('every way a token can be wrong is refused, with a reason that holds no part of the token', async () => {
  const { verify, certs } = await verifier();
  try {
    const nowS = Math.floor(Date.now() / 1000);
    const cases = [
      [undefined, /no Access token/],
      ['a.b', /no Access token/],
      ['a.b.c', /malformed/],
      [`${Buffer.from('[1]').toString('base64url')}.e30.c`, /malformed/],
      [token({}, { header: { alg: 'none' } }), /algorithm/],
      [token({}, { header: { alg: 'HS256' } }), /algorithm/],
      [token({}, { key: otherKey }), /bad signature/],
      [token({}, { header: { kid: 'k9' } }), /unknown key/],
      [token({ exp: nowS - 600 }), /expired/],
      [token({ exp: undefined }), /expired/],
      [token({ nbf: nowS + 600 }), /not yet valid/],
      [token({ iss: 'https://evil.example.com' }), /issuer/],
      [token({ aud: ['other-app'] }), /another application/],
      [token({ email: 'someone@example.com' }), /allow list/],
      [token({ email: undefined }), /no address/],
      [token({ email: ['luca@example.com'] }), /no address/],
      [token({ email: 7 }), /no address/],
    ];
    for (const [t, re] of cases) {
      await assert.rejects(verify(t), err => {
        assert.ok(err instanceof AccessError);
        assert.match(err.message, re);
        assert.doesNotMatch(err.message, /example\.com|@/, 'no address in the reason');
        return true;
      }, String(re));
    }
  } finally {
    await certs.close();
  }
});

test('a single string aud is accepted', async () => {
  const { verify, certs } = await verifier();
  try {
    assert.equal((await verify(token({ aud: AUD }))).email, 'luca@example.com');
  } finally {
    await certs.close();
  }
});

test('an unknown kid refetches the keys, but not more than once a minute', async () => {
  let t = 1_000_000_000_000;
  const { verify, certs } = await verifier({ now: () => t });
  try {
    const unknown = () => token({ exp: t / 1000 + 600, nbf: t / 1000 }, { header: { kid: 'new' } });
    await assert.rejects(verify(unknown()), /unknown key/);
    await assert.rejects(verify(unknown()), /unknown key/);
    assert.equal(certs.state.hits, 1);
    t += 61_000;
    await assert.rejects(verify(unknown()), /unknown key/);
    assert.equal(certs.state.hits, 2);
  } finally {
    await certs.close();
  }
});

test('a key Access publishes later is picked up when a token names it', async () => {
  let t = 1_000_000_000_000;
  const { verify, certs } = await verifier({ now: () => t });
  try {
    certs.state.keys = [];
    await assert.rejects(verify(token({ exp: t / 1000 + 600, nbf: t / 1000 })), /no usable key/);
    certs.state.keys = [jwk];
    t += 61_000;
    assert.equal((await verify(token({ exp: t / 1000 + 600, nbf: t / 1000 }))).email, 'luca@example.com');
  } finally {
    await certs.close();
  }
});

test('a failing certs endpoint is an error, and setup needs all three settings', async () => {
  const failing = createAccessVerifier({ teamDomain: TEAM, audience: AUD, allowedEmails: ['a@example.com'], fetchImpl: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(failing(token()), /certs answered 503/);
  const unreachable = createAccessVerifier({ teamDomain: TEAM, audience: AUD, allowedEmails: ['a@example.com'], fetchImpl: async () => { throw new TypeError('fetch failed: secret detail'); } });
  await assert.rejects(unreachable(token()), err => err instanceof AccessError && /could not be fetched \(TypeError\)$/.test(err.message));
  const notJson = createAccessVerifier({ teamDomain: TEAM, audience: AUD, allowedEmails: ['a@example.com'], fetchImpl: async () => new Response('not json') });
  await assert.rejects(notJson(token()), /could not be fetched \(SyntaxError\)/);
  assert.throws(() => createAccessVerifier({ teamDomain: TEAM, audience: AUD, allowedEmails: [] }), /at least one/);
  assert.throws(() => createAccessVerifier({ teamDomain: '', audience: AUD, allowedEmails: ['a@example.com'] }));
  assert.throws(() => createAccessVerifier({ teamDomain: TEAM, audience: '', allowedEmails: ['a@example.com'] }));
});

test('a failed refresh keeps the keys already held, and one fetch serves concurrent callers', async () => {
  let t = 1_000_000_000_000;
  let fail = false;
  let calls = 0;
  const fetchImpl = async (_url, opts) => {
    calls += 1;
    assert.ok(opts.signal, 'the fetch has a timeout');
    if (fail) return { ok: false, status: 503 };
    return Response.json({ keys: [jwk] });
  };
  const verify = createAccessVerifier({ teamDomain: TEAM, audience: AUD, allowedEmails: ['luca@example.com'], fetchImpl, now: () => t });
  const fresh = () => token({ exp: t / 1000 + 600, nbf: t / 1000 });
  await Promise.all([verify(fresh()), verify(fresh()), verify(fresh())]);
  assert.equal(calls, 1, 'one fetch for three concurrent first requests');
  t += 2 * 60 * 60_000;
  fail = true;
  assert.equal((await verify(fresh())).email, 'luca@example.com', 'stale keys still verify');
  assert.equal(calls, 2);
});

/** A verifier whose key endpoint answers with what `answer()` returns, a Response. */
function scripted(answer, clock) {
  const state = { calls: 0 };
  const verify = createAccessVerifier({
    teamDomain: TEAM,
    audience: AUD,
    allowedEmails: ['luca@example.com'],
    fetchImpl: async () => { state.calls += 1; return answer(); },
    now: () => clock.t,
  });
  const fresh = () => token({ exp: clock.t / 1000 + 600, nbf: clock.t / 1000 });
  return { verify, fresh, state };
}

test('an answer without keys leaves the keys already held in use', async () => {
  for (const empty of [{ keys: [] }, {}, { keys: 'x' }, []]) {
    const clock = { t: 1_000_000_000_000 };
    let body = { keys: [jwk] };
    const { verify, fresh, state } = scripted(() => Response.json(body), clock);
    assert.equal((await verify(fresh())).email, 'luca@example.com');
    body = empty;
    clock.t += 2 * 60 * 60_000;
    assert.equal((await verify(fresh())).email, 'luca@example.com', `after ${JSON.stringify(empty)}`);
    assert.equal(state.calls, 2, 'the stale keys were refreshed, and the empty answer refused');
    // The unknown-kid path is throttled for a minute, then asks again and still keeps the keys.
    clock.t += 61_000;
    await assert.rejects(verify(token({ exp: clock.t / 1000 + 600, nbf: clock.t / 1000 }, { header: { kid: 'new' } })), /unknown key/);
    assert.equal((await verify(fresh())).email, 'luca@example.com');
  }
});

test('one unusable key next to a good one leaves the good one usable', async () => {
  const bad = [
    { kty: 'RSA', kid: 'broken', n: '!!', e: 'AQAB' },
    { kty: 'RSA', kid: 'throws', n: 5, e: 'AQAB' },
    { kty: 'EC', kid: 'ec', crv: 'P-256', x: 'AA', y: 'AA' },
    { ...jwk, kid: undefined },
    { ...jwk, kid: '' },
    { ...jwk, kid: 7 },
    null,
    'text',
  ];
  const clock = { t: 1_000_000_000_000 };
  const { verify, fresh } = scripted(() => Response.json({ keys: [...bad, jwk] }), clock);
  assert.equal((await verify(fresh())).email, 'luca@example.com');
  for (const kid of ['broken', 'throws', '', 7]) {
    await assert.rejects(verify(token({ exp: clock.t / 1000 + 600, nbf: clock.t / 1000 }, { header: { kid } })), /unknown key/, String(kid));
    clock.t += 61_000;
  }
});

test('a cold cache with only unusable keys refuses, with the cause', async () => {
  const clock = { t: 1_000_000_000_000 };
  const { verify, fresh } = scripted(() => Response.json({ keys: [{ kty: 'RSA', kid: 'k1', n: '!!', e: 'AQAB' }, { kty: 'oct', kid: 'k2' }] }), clock);
  await assert.rejects(verify(fresh()), err => err instanceof AccessError && /no usable key/.test(err.message));
});

test('an oversized key answer is refused while it is read, and the keys already held stay', async () => {
  const clock = { t: 1_000_000_000_000 };
  let pulled = 0;
  const endless = () => new Response(new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new TextEncoder().encode(' '.repeat(16 * 1024)));
    },
  }));
  let answer = () => Response.json({ keys: [jwk] });
  const { verify, fresh } = scripted(() => answer(), clock);
  assert.equal((await verify(fresh())).email, 'luca@example.com');
  answer = endless;
  clock.t += 2 * 60 * 60_000;
  assert.equal((await verify(fresh())).email, 'luca@example.com', 'old keys kept');
  assert.ok(pulled > 0 && pulled < 20, `the read stopped early (${pulled} chunks)`);
  // Cold cache: the refusal names the size, not a parse error.
  const cold = scripted(endless, { t: 1_000_000_000_000 });
  await assert.rejects(cold.verify(cold.fresh()), /too large/);
  // A declared length is enough to refuse without reading.
  const declared = scripted(() => new Response('{}', { headers: { 'content-length': String(1024 * 1024) } }), { t: 1_000_000_000_000 });
  await assert.rejects(declared.verify(declared.fresh()), /too large/);
});

test('a refused key fetch names the keys, not the token, on the next request within the pause', async () => {
  const clock = { t: 1_000_000_000_000 };
  const { verify, fresh, state } = scripted(() => ({ ok: false, status: 503 }), clock);
  await assert.rejects(verify(fresh()), /certs answered 503/);
  await assert.rejects(verify(fresh()), /Access keys are not available/);
  assert.equal(state.calls, 1, 'the pause held');
});

test('the clock skew is 60 seconds on both sides: 30 seconds outside passes, 90 seconds outside is refused', async () => {
  const clock = { t: 1_000_000_000_000 };
  const { verify } = scripted(() => Response.json({ keys: [jwk] }), clock);
  const sec = clock.t / 1000;
  const ok = claims => verify(token(claims));
  assert.equal((await ok({ exp: sec - 30, nbf: sec - 600 })).email, 'luca@example.com', 'expired 30 s ago');
  await assert.rejects(ok({ exp: sec - 90, nbf: sec - 600 }), /expired/, 'expired 90 s ago');
  assert.equal((await ok({ exp: sec + 600, nbf: sec + 30 })).email, 'luca@example.com', 'valid in 30 s');
  await assert.rejects(ok({ exp: sec + 600, nbf: sec + 90 }), /not yet valid/, 'valid in 90 s');
});
