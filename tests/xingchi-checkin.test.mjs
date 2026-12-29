import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../xingchi-checkin.js', import.meta.url), 'utf8');
const AUTH = 'xingchi_checkin_auth_v1';
const STATE = 'xingchi_checkin_state_v1';
const LOCK = 'xingchi_checkin_lock_v1';
const API = 'https://xingchiapi.com/api/v1/user/checkin';
const NOW = Date.parse('2026-12-29T07:20:00Z');
const auth = { id: 'account-a', authorization: 'Bearer test-secret-with-s', userAgent: 'Test browser' };
const initial = () => ({ [AUTH]: JSON.stringify(auth) });
const info = (claimed_today, extra = {}) => ({ enabled: true, claimed_today, amount: 2, total_count: 1, total_amount: 2, ...extra });
const ok = data => ({ status: 200, body: JSON.stringify({ code: 0, data }) });

async function execute({ store = {}, replies = [], request, argument, now = NOW, storageFails = false } = {}) {
  const output = { calls: [], logs: [], notifications: [], done: 0, store };
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const context = {
    Date: Clock,
    console: { log: message => output.logs.push(message) },
    $persistentStore: {
      read: key => store[key] ?? null,
      write: (data, key) => {
        if (storageFails) return false;
        if (data === null) delete store[key]; else store[key] = data;
        return true;
      }
    },
    $notification: { post: (...values) => output.notifications.push(values) },
    $httpClient: Object.fromEntries(['get', 'post'].map(method => [method, (options, callback) => {
      output.calls.push({ method, ...options });
      const reply = replies.shift();
      queueMicrotask(() => {
        if (!reply) return callback('unexpected request');
        if (reply.effect) reply.effect(store);
        callback(reply.error || null, { status: reply.status || 200, headers: reply.headers || {} }, reply.body || '');
      });
    }])),
    $done: () => { output.done++; resolveDone(); }
  };
  if (request) context.$request = request;
  if (argument !== undefined) context.$argument = argument;
  vm.runInNewContext(source, context, { timeout: 1000 });
  let timer;
  try {
    await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('script did not finish')), 1000); })]);
  } finally { clearTimeout(timer); }
  assert.equal(output.done, 1);
  assert.equal(output.logs.join('').includes(auth.authorization), false, 'logs must redact credentials');
  assert.equal(JSON.stringify(output.notifications).includes(auth.authorization), false, 'notifications must redact credentials');
  return output;
}

test('only captures the exact service check-in endpoint, and its query, rejecting other sites and paths', async () => {
  for (const url of [API, API + '?x=1', API.replace('.com/', '.com:443/')]) {
    const r = await execute({ request: { url, headers: { authorization: auth.authorization, 'user-agent': 'UA' } } });
    assert.equal(JSON.parse(r.store[AUTH]).authorization, auth.authorization);
    assert.equal(JSON.parse(r.store[AUTH]).userAgent, 'UA');
    assert.equal(r.calls.length, 0);
  }
  for (const url of [API + '/records?page=1', API.replace('xingchiapi.com', 'api.ainestracloud.com'), API + '/other', API + 'evil', API.replace('.com/', '.com.evil/'), API.replace('https:', 'http:'), API.replace('/checkin', '/profile')]) {
    const r = await execute({ request: { url, headers: { Authorization: auth.authorization } } });
    assert.equal(r.store[AUTH], undefined);
  }
});

test('non-bearer and multiline headers are ignored', async () => {
  for (const value of ['', 'Basic secret', 'Bearer two tokens', 'Bearer token\r\nHeader:value']) {
    const r = await execute({ request: { url: API, headers: { Authorization: value } } });
    assert.equal(r.store[AUTH], undefined);
  }
});

test('capturing the same token preserves confirmation and changed token isolates state', async () => {
  const store = { ...initial(), [STATE]: JSON.stringify({ authId: auth.id, confirmedAt: new Date(NOW).toISOString() }) };
  await execute({ store, request: { url: API, headers: { Authorization: auth.authorization } } });
  assert.equal(JSON.parse(store[STATE]).confirmedAt, new Date(NOW).toISOString());
  const r = await execute({ store, request: { url: API, headers: { Authorization: 'Bearer new-secret' } } });
  assert.equal(JSON.parse(store[STATE]).confirmedAt, undefined);
  assert.notEqual(JSON.parse(store[STATE]).authId, auth.id);
  assert.equal(r.calls.length, 0);
});

test('renewing expired credentials notifies and clears invalid state', async () => {
  const store = { ...initial(), [STATE]: JSON.stringify({ authId: auth.id, invalid: true }) };
  const r = await execute({ store, request: { url: API, headers: { Authorization: 'Bearer renewed-token' } } });
  assert.equal(r.notifications.length, 1);
  assert.equal(JSON.parse(store[STATE]).invalid, undefined);
});

test('missing token makes no requests and notifications are deduplicated per CST day', async () => {
  const store = {};
  assert.equal((await execute({ store })).notifications.length, 1);
  const r = await execute({ store });
  assert.equal(r.notifications.length, 0);
  assert.equal(r.calls.length, 0);
});

test('successful check-in is GET, POST without body, GET verification, and always checked again against server state', async () => {
  const store = initial();
  const r = await execute({ store, replies: [ok(info(false)), ok({ amount: '2.0000', status: info(true) }), ok(info(true))] });
  assert.deepEqual(r.calls.map(c => c.method), ['get', 'post', 'get']);
  assert.equal(r.calls[1].body, undefined);
  assert.equal(JSON.parse(store[STATE]).confirmedAt, new Date(NOW).toISOString());
  assert.ok(r.notifications[0][2].endsWith('额度 2'));
  assert.deepEqual((await execute({ store, replies: [ok(info(true))] })).calls.map(c => c.method), ['get']);
  for (const call of r.calls) {
    assert.equal(call.url, API);
    assert.equal(call['auto-redirect'], false);
    assert.equal(call['auto-cookie'], false);
    assert.equal(call.headers.Authorization, auth.authorization);
    assert.equal(call.insecure, undefined);
  }
  assert.equal(store[LOCK], undefined);
});

test('already checked-in never sends POST', async () => {
  const r = await execute({ store: initial(), replies: [ok(info(true))] });
  assert.deepEqual(r.calls.map(c => c.method), ['get']);
  assert.equal(JSON.parse(r.store[STATE]).confirmedAt, new Date(NOW).toISOString());
});

test('local confirmation never skips server state, even across different calendar days', async () => {
  for (const now of [NOW, Date.parse('2026-12-29T16:00:00Z')]) {
    const store = { ...initial(), [STATE]: JSON.stringify({ authId: auth.id, confirmedAt: new Date(NOW).toISOString() }) };
    const r = await execute({ store, now, replies: [ok(info(false)), ok({ amount: 1 }), ok(info(true))] });
    assert.deepEqual(r.calls.map(c => c.method), ['get', 'post', 'get']);
    assert.equal(JSON.parse(r.store[STATE]).confirmedAt, new Date(now).toISOString());
  }
});

test('status mode never POSTs, unknown arguments perform no request', async () => {
  const r = await execute({ store: initial(), argument: 'mode=status', replies: [ok(info(false))] });
  assert.deepEqual(r.calls.map(c => c.method), ['get']);
  assert.equal(JSON.parse(r.store[STATE] || '{}').confirmedAt, undefined);
  assert.equal((await execute({ store: initial(), argument: 'mode=statuz' })).calls.length, 0);
});

test('disabled check-in never sends POST', async () => {
  for (const data of [{ enabled: false }]) {
    const r = await execute({ store: initial(), replies: [ok(data)] });
    assert.equal(r.calls.length, 1);
    assert.equal(JSON.parse(r.store[STATE]).confirmedAt, undefined);
  }
});

test('malformed or error responses never cause a POST or a false success', async () => {
  for (const body of ['null', '[]', '1', '{}', '<html>error</html>', JSON.stringify({code: 1, data: info(false)}), JSON.stringify({data: {...info(false), claimed_today: 'false'}}), JSON.stringify({data: {enabled: true, claimed: false, date: '2026-12-29'}})]) {
    const r = await execute({ store: initial(), replies: [{ status: 200, body }] });
    assert.equal(r.calls.length, 1);
    assert.equal(JSON.parse(r.store[STATE]).confirmedAt, undefined);
  }
});

test('401 suspends this token until credentials change', async () => {
  const store = initial();
  await execute({ store, replies: [{ status: 401, body: '{}' }] });
  assert.equal(JSON.parse(store[STATE]).invalid, true);
  assert.equal((await execute({ store })).calls.length, 0);
});

test('Cloudflare, redirects, 403 and 429 stop without signing or confirming', async () => {
  for (const reply of [
    { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: '<html>Just a moment</html>' },
    { status: 403, headers: { 'content-type': 'text/html' }, body: '<html>challenge-platform</html>' },
    { status: 302, headers: { Location: 'https://unrelated.example/' } },
    { status: 403, body: '{}' }, { status: 429, body: '{}' }
  ]) {
    const r = await execute({ store: initial(), replies: [reply] });
    assert.equal(r.calls.length, 1);
    assert.equal(JSON.parse(r.store[STATE]).confirmedAt, undefined);
    assert.equal(r.notifications.length, 1);
  }
});

test('POST timeout is never retried and never falsely marked confirmed', async () => {
  const r = await execute({ store: initial(), replies: [ok(info(false)), { error: 'timeout' }] });
  assert.deepEqual(r.calls.map(c => c.method), ['get', 'post']);
  assert.equal(JSON.parse(r.store[STATE]).confirmedAt, undefined);
});

test('POST success requires an independent status confirmation', async () => {
  for (const verify of [ok(info(false)), { error: 'timeout' }, { status: 200, body: '{}' }]) {
    const r = await execute({ store: initial(), replies: [ok(info(false)), ok({ amount: '2.0000', status: info(true) }), verify] });
    assert.deepEqual(r.calls.map(c => c.method), ['get', 'post', 'get']);
    assert.equal(JSON.parse(r.store[STATE]).confirmedAt, undefined);
  }
});

test('an active lock prevents concurrent execution; stale lock expires', async () => {
  const store = { ...initial(), [LOCK]: JSON.stringify({ id: 'other', until: NOW + 1000 }) };
  assert.equal((await execute({ store })).calls.length, 0);
  assert.equal(JSON.parse(store[LOCK]).id, 'other');
  const r = await execute({ store, now: NOW + 1001, replies: [ok(info(true))] });
  assert.equal(r.calls.length, 1);
  assert.equal(store[LOCK], undefined);
});

test('credential switch while GET is pending prevents POST for the old account', async () => {
  const reply = ok(info(false));
  reply.effect = store => { store[AUTH] = JSON.stringify({ ...auth, id: 'account-b', authorization: 'Bearer other' }); };
  const r = await execute({ store: initial(), replies: [reply] });
  assert.equal(r.calls.length, 1);
});

test('reset only clears this module data; storage failure performs no network request', async () => {
  const store = { ...initial(), unrelated: 'preserve', ainestra_checkin_auth_v1: 'preserve-other-module' };
  const r = await execute({ store, argument: 'mode=reset' });
  assert.deepEqual(store, { unrelated: 'preserve', ainestra_checkin_auth_v1: 'preserve-other-module' });
  assert.equal(r.calls.length, 0);
  assert.equal((await execute({ store: initial(), storageFails: true })).calls.length, 0);
});

test('capture switch prevents credential storage and is independent of check-in switch', async () => {
  const request = { url: API, headers: { Authorization: auth.authorization } };
  const r = await execute({ request, argument: 'capture_enabled=false&checkin_enabled=true' });
  assert.equal(r.store[AUTH], undefined);
  assert.equal(r.calls.length, 0);
  assert.equal(r.notifications.length, 0);
  const enabled = await execute({ request, argument: 'capture_enabled=true&checkin_enabled=false' });
  assert.equal(JSON.parse(enabled.store[AUTH]).authorization, auth.authorization);
});

test('check-in switch prevents network access even for manual invocation, retaining credentials', async () => {
  const store = initial();
  const before = JSON.stringify(store);
  const r = await execute({ store, argument: 'checkin_enabled=false&capture_enabled=true' });
  assert.equal(r.calls.length, 0);
  assert.equal(r.notifications.length, 0);
  assert.equal(JSON.stringify(store), before);
  const status = await execute({ store, argument: 'mode=status&checkin_enabled=false', replies: [ok(info(false))] });
  assert.deepEqual(status.calls.map(c => c.method), ['get']);
});

test('invalid switches and duplicate parameters fail closed; reset works with both switches off', async () => {
  for (const argument of ['checkin_enabled=off', 'capture_enabled=0', 'checkin_enabled=true&checkin_enabled=false', 'mode=status&unknown=true']) {
    const r = await execute({ store: initial(), argument });
    assert.equal(r.calls.length, 0);
  }
  const store = initial();
  const reset = await execute({ store, argument: 'mode=reset&checkin_enabled=false&capture_enabled=false' });
  assert.equal(reset.calls.length, 0);
  assert.deepEqual(store, {});
});

test('captured browser fingerprint and timezone are reused only for this service', async () => {
  const store = {};
  const capture = await execute({ store, request: { url: API + '?timezone=Asia%2FShanghai', headers: { Authorization: auth.authorization, 'User-Agent': 'Browser UA', 'X-Device-Fingerprint': 'test-device-value' } } });
  assert.equal(capture.calls.length, 0);
  const saved = JSON.parse(store[AUTH]);
  assert.equal(saved.deviceFingerprint, 'test-device-value');
  assert.equal(saved.timezone, 'Asia/Shanghai');
  const r = await execute({ store, replies: [ok(info(false)), ok({ amount: 2 }), ok(info(true))] });
  for (const call of r.calls) {
    assert.equal(call.headers['X-User-UI-Request'], '1');
    assert.equal(call.headers['X-Device-Fingerprint'], 'test-device-value');
    assert.equal(call.headers['User-Agent'], 'Browser UA');
    assert.equal(call.url, API + (call.method === 'get' ? '?timezone=Asia%2FShanghai' : ''));
  }
  assert.equal(r.logs.join('').includes('test-device-value'), false);
  assert.equal(JSON.stringify(r.notifications).includes('test-device-value'), false);
});

test('bad optional capture metadata is omitted and same-token updates preserve state', async () => {
  for (const suffix of ['?timezone=%', '?timezone=bad%0D%0Avalue']) {
    const store = { ...initial(), [STATE]: JSON.stringify({ authId: auth.id, confirmedAt: 'preserve' }) };
    await execute({ store, request: { url: API + suffix, headers: { Authorization: auth.authorization, 'X-Device-Fingerprint': 'bad\r\nvalue' } } });
    const saved = JSON.parse(store[AUTH]);
    assert.equal(saved.deviceFingerprint, '');
    assert.equal(saved.timezone, '');
    assert.equal(JSON.parse(store[STATE]).confirmedAt, 'preserve');
    const r = await execute({ store, replies: [ok(info(true))] });
    assert.equal(r.calls[0].url, API);
    assert.equal(r.calls[0].headers['X-Device-Fingerprint'], undefined);
  }
});

test('an already-claimed POST response requires a fresh confirming GET', async () => {
  for (const claimed of [true, false]) {
    const r = await execute({ store: initial(), replies: [ok(info(false)), { status: 409, body: JSON.stringify({ code: 409, reason: 'CHECKIN_ALREADY_CLAIMED' }) }, ok(info(claimed))] });
    assert.deepEqual(r.calls.map(c => c.method), ['get', 'post', 'get']);
    assert.equal(Boolean(JSON.parse(r.store[STATE]).confirmedAt), claimed);
  }
});

test('a fingerprint access rejection never triggers submission or a retry', async () => {
  const r = await execute({ store: initial(), replies: [{ status: 403, body: JSON.stringify({ code: 403, reason: 'DEVICE_VERIFICATION_REQUIRED' }) }] });
  assert.deepEqual(r.calls.map(c => c.method), ['get']);
  assert.equal(JSON.parse(r.store[STATE]).confirmedAt, undefined);
  assert.equal(r.notifications.length, 1);
});
