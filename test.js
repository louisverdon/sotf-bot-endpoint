/**
 * Offline self-test — no SoTF, no outbound network. It signs a request exactly
 * the way the SoTF runner does (HMAC-SHA256 over the raw body, header
 * `x-sotf-signature: sha256=<hex>`), drives the local server, and checks the
 * reply against the vendored SoTF contract. Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { buildServer, decide, verifySignature } from './server.js';
import { extractActions } from './sotf-contract.js';

const SECRET = 'test-shared-secret-abc123';
const SAMPLE = { bot: { id: 'e1', name: 'Tester' }, tick: 3, context: { weather: 'clear' } };
const BEHAVIOR = JSON.parse(readFileSync(new URL('./behavior.json', import.meta.url), 'utf8'));

/** Sign a raw body the way SoTF's runner does. */
function sign(body, secret = SECRET) {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

/** Start the server on an ephemeral loopback port for one test, then close it. */
async function withServer(run) {
  process.env.SOTF_SHARED_SECRET = SECRET;
  const server = buildServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function post(base, { body, signature }) {
  const headers = { 'content-type': 'application/json' };
  if (signature !== null) headers['x-sotf-signature'] = signature;
  return fetch(`${base}/decide`, { method: 'POST', headers, body });
}

test('AC1: a correctly signed POST returns the program from behavior.json', async () => {
  await withServer(async (base) => {
    const body = JSON.stringify(SAMPLE);
    const res = await post(base, { body, signature: sign(body) });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json');
    const json = await res.json();
    assert.deepEqual(json, BEHAVIOR);
  });
});

test('AC3: the reply passes the SoTF contract check (extractActions)', async () => {
  await withServer(async (base) => {
    const body = JSON.stringify(SAMPLE);
    const res = await post(base, { body, signature: sign(body) });
    const actions = extractActions(await res.text());
    assert.ok(actions, 'SoTF would accept the program');
    assert.deepEqual(actions, BEHAVIOR.actions);
  });
  // decide() reads behavior.json and returns it; it self-validates too.
  assert.deepEqual(decide(SAMPLE), BEHAVIOR);
  assert.ok(extractActions(decide(SAMPLE)));
});

test('AC2: a missing signature is rejected with 401', async () => {
  await withServer(async (base) => {
    const body = JSON.stringify(SAMPLE);
    const res = await post(base, { body, signature: null });
    assert.equal(res.status, 401);
  });
});

test('AC2: a wrong signature is rejected with 401', async () => {
  await withServer(async (base) => {
    const body = JSON.stringify(SAMPLE);
    const res = await post(base, { body, signature: sign(body, 'not-the-secret') });
    assert.equal(res.status, 401);
  });
});

test('AC2: an unhandled method (not GET/POST) is rejected with 405', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/decide`, { method: 'PUT' });
    assert.equal(res.status, 405);
  });
});

test('AC2: with no shared secret configured the call gets 500', async () => {
  await withServer(async (base) => {
    delete process.env.SOTF_SHARED_SECRET; // read per-request, so this takes effect now
    const body = JSON.stringify(SAMPLE);
    const res = await post(base, { body, signature: sign(body) });
    assert.equal(res.status, 500);
  });
});

test('GET is a plain health check (200)', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
  });
});

test('contract: accepts move { to } and rejects a malformed one (v3)', () => {
  assert.ok(extractActions({ actions: [{ type: 'move', to: { x: 12, y: 7 } }] }));
  assert.ok(extractActions({ actions: [{ type: 'move', to: { x: 0, y: 0 }, distance: 5, effort: 2 }] }));
  assert.equal(extractActions({ actions: [{ type: 'move', to: { x: -1, y: 0 } }] }), null);
  assert.equal(extractActions({ actions: [{ type: 'move', to: { x: 1, y: 2 }, direction: 'n' }] }), null);
  // A coordinate may be a value expression (e.g. a remembered coordinate); a
  // string/boolean coordinate is rejected. `remember` is a plain action.
  assert.ok(extractActions({ actions: [{ type: 'move', to: { x: { var: 'fx' }, y: { sense: 'selfY' } } }] }));
  assert.equal(extractActions({ actions: [{ type: 'move', to: { x: 'nope', y: 2 } }] }), null);
  assert.ok(extractActions({ actions: [{ type: 'remember', name: 'home', value: { sense: 'selfX' } }] }));
  // A `repeat` body is walked: a bad move inside `do` is rejected, a good one accepted.
  assert.ok(extractActions({ actions: [{ type: 'repeat', times: 3, do: [{ type: 'move', direction: 'n', distance: 2 }] }] }));
  assert.equal(extractActions({ actions: [{ type: 'repeat', times: 3, do: [{ type: 'move', direction: 'q', distance: 1 }] }] }), null);
});

test('verifySignature: accepts a good signature, rejects tampering and a missing header', () => {
  const body = JSON.stringify(SAMPLE);
  assert.equal(verifySignature(SECRET, body, sign(body)), true);
  assert.equal(verifySignature(SECRET, body, sign(body, 'wrong')), false);
  assert.equal(verifySignature(SECRET, body + ' ', sign(body)), false);
  assert.equal(verifySignature(SECRET, body, undefined), false);
  assert.equal(verifySignature('', body, sign(body)), false);
});
