import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../xingchi-checkin.js', import.meta.url), 'utf8');
const AUTH = 'xingchi_checkin_auth_v1';
const STATE = 'xingchi_checkin_state_v1';
const LOCK = 'xingchi_checkin_lock_v1';
const ACCOUNTS = 'xingchi_checkin_accounts_v2';
const API = 'https://xingchiapi.com/api/v1/user/checkin';
const NOW = Date.parse('2026-12-29T07:20:00Z');
const auth = { id: 'account-a', authorization: 'Bearer test-secret-with-s', userAgent: 'Test browser' };
const otherAuth = { id: 'account-b', authorization: 'Bearer second-secret', userAgent: 'Second browser' };
const initial = state => ({ [AUTH]: JSON.stringify(auth), ...(state ? { [STATE]: JSON.stringify(state) } : {}) });
const entry = (name, credentials = auth, state = {}) => ({
  name, auth: { ...credentials }, state: { authId: credentials.id, notices: {}, ...state }
});
const accountStore = accounts => ({ [ACCOUNTS]: JSON.stringify({ version: 2, accounts, notices: {} }) });
const documentOf = store => JSON.parse(store[ACCOUNTS] || '{"accounts":[]}');
const saved = (store, name = '1') => documentOf(store).accounts.find(account => account.name === name);
const stateOf = (store, name = '1') => saved(store, name)?.state || {};
const mutate = (store, change) => {
  const data = documentOf(store); change(data); store[ACCOUNTS] = JSON.stringify(data);
};
const info = (claimed_today, extra = {}) => ({ enabled: true, claimed_today, ...extra });
const ok = data => ({ status: 200, body: JSON.stringify({ code: 0, data }) });
const browserRequest = (authorization = auth.authorization, extra = {}) => ({
  url: API, headers: { Authorization: authorization }, ...extra
});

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
      write: (value, key) => {
        if (typeof storageFails === 'function' ? storageFails(value, key, store) : storageFails) return false;
        if (value === null) delete store[key]; else store[key] = value;
        return true;
      }
    },
    $notification: { post: (...values) => output.notifications.push(values) },
    $httpClient: Object.fromEntries(['get', 'post'].map(method => [method, (options, callback) => {
      output.calls.push({ method, ...options });
      const reply = Array.isArray(replies) ? replies.shift() : replies[options.headers.Authorization]?.shift();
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
    await Promise.race([done, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('script did not finish')), 1000);
    })]);
  } finally { clearTimeout(timer); }
  assert.equal(output.done, 1);
  const secrets = new Set([
    auth.authorization, otherAuth.authorization, request?.headers?.Authorization, request?.headers?.authorization,
    ...output.calls.map(call => call.headers.Authorization)
  ].filter(Boolean));
  for (const secret of secrets) {
    assert.equal(output.logs.join('').includes(secret), false, 'logs must redact credentials');
    assert.equal(JSON.stringify(output.notifications).includes(secret), false, 'notifications must redact credentials');
  }
  return output;
}

test('capture accepts only the exact service check-in endpoint and its query', async () => {
  for (const url of [API, API + '?x=1', API.replace('.com/', '.com:443/')]) {
    const r = await execute({ request: { url, headers: { authorization: auth.authorization, 'user-agent': 'UA' } } });
    assert.equal(saved(r.store).auth.authorization, auth.authorization);
    assert.equal(saved(r.store).auth.userAgent, 'UA'); assert.equal(r.calls.length, 0);
  }
  for (const url of [API + '/records?page=1', API + '/other', API + 'evil',
    API.replace('xingchiapi.com', 'api.ainestracloud.com'), API.replace('.com/', '.com.evil/'),
    API.replace('https:', 'http:'), API.replace('/checkin', '/profile')]) {
    const r = await execute({ request: browserRequest(auth.authorization, { url }) });
    assert.deepEqual(r.store, {});
  }
});

test('capture ignores missing, non-bearer and multiline authorization', async () => {
  for (const value of ['', 'Basic secret', 'Bearer two tokens', 'Bearer token\r\nHeader:value']) {
    const r = await execute({ request: browserRequest(value) }); assert.deepEqual(r.store, {});
  }
});

test('same-token capture preserves state and changed-token capture replaces only the selected revision', async () => {
  const store = initial({ authId: auth.id, confirmedAt: 'preserve' });
  await execute({ store, request: browserRequest() }); assert.equal(stateOf(store).confirmedAt, 'preserve');
  await execute({ store, request: browserRequest('Bearer changed-token') });
  assert.equal(stateOf(store).confirmedAt, undefined); assert.notEqual(saved(store).auth.id, auth.id);
  assert.equal(stateOf(store).authId, saved(store).auth.id);
});

test('renewing expired credentials notifies and clears the invalid marker', async () => {
  const store = initial({ authId: auth.id, invalid: true });
  const r = await execute({ store, request: browserRequest('Bearer renewed-token') });
  assert.equal(r.notifications.length, 1); assert.equal(stateOf(store).invalid, undefined);
});

test('missing credentials make no requests and notify once per CST day', async () => {
  const store = {}; assert.equal((await execute({ store })).notifications.length, 1);
  const again = await execute({ store });
  assert.equal(again.notifications.length, 0); assert.equal(again.calls.length, 0);
  assert.equal((await execute({ store, now: NOW + 86400000 })).notifications.length, 1);
});

test('successful check-in uses GET POST GET and independently confirms the reward', async () => {
  const store = initial();
  const r = await execute({ store, replies: [ok(info(false)), ok({ amount: '2.0000' }), ok(info(true))] });
  assert.deepEqual(r.calls.map(call => call.method), ['get', 'post', 'get']);
  assert.equal(r.calls[1].body, undefined); assert.equal(stateOf(store).confirmedAt, new Date(NOW).toISOString());
  assert.ok(r.notifications[0][2].endsWith('额度 2'));
  for (const call of r.calls) {
    assert.equal(call.url, API); assert.equal(call.headers.Authorization, auth.authorization);
    assert.equal(call['auto-redirect'], false); assert.equal(call['auto-cookie'], false);
    assert.equal(call.insecure, undefined);
  }
  assert.equal(store[LOCK], undefined);
});

test('already-claimed status never sends POST', async () => {
  const r = await execute({ store: initial(), replies: [ok(info(true))] });
  assert.deepEqual(r.calls.map(call => call.method), ['get']);
  assert.equal(stateOf(r.store).confirmedAt, new Date(NOW).toISOString());
});

test('local confirmation never skips authoritative server status across calendar days', async () => {
  for (const now of [NOW, Date.parse('2026-12-29T16:00:00Z')]) {
    const store = initial({ authId: auth.id, confirmedAt: 'earlier-confirmation' });
    const r = await execute({ store, now, replies: [ok(info(false)), ok({ amount: 1 }), ok(info(true))] });
    assert.deepEqual(r.calls.map(call => call.method), ['get', 'post', 'get']);
    assert.equal(stateOf(store).confirmedAt, new Date(now).toISOString());
  }
});

test('status mode never submits and an invalid mode makes no request', async () => {
  const r = await execute({ store: initial(), argument: 'mode=status', replies: [ok(info(false))] });
  assert.deepEqual(r.calls.map(call => call.method), ['get']); assert.equal(stateOf(r.store).confirmedAt, undefined);
  assert.equal((await execute({ store: initial(), argument: 'mode=statuz' })).calls.length, 0);
});

test('server-disabled check-in never submits or marks success', async () => {
  const r = await execute({ store: initial(), replies: [ok({ enabled: false })] });
  assert.equal(r.calls.length, 1); assert.equal(stateOf(r.store).confirmedAt, undefined);
});

test('malformed and error responses cannot cause POST or false confirmation', async () => {
  for (const body of ['null', '[]', '1', '{}', '<html>error</html>', JSON.stringify({ code: 1, data: info(false) }),
    JSON.stringify({ data: info('false') }), JSON.stringify({ data: { enabled: true, claimed: false, date: '2026-12-29' } })]) {
    const r = await execute({ store: initial(), replies: [{ status: 200, body }] });
    assert.equal(r.calls.length, 1); assert.equal(stateOf(r.store).confirmedAt, undefined);
  }
});

test('401 suspends the failed credential until it changes', async () => {
  const store = initial(); await execute({ store, replies: [{ status: 401, body: '{}' }] });
  assert.equal(stateOf(store).invalid, true); assert.equal((await execute({ store })).calls.length, 0);
});

test('Cloudflare challenges, redirects, forbidden responses and rate limits stop submission', async () => {
  for (const reply of [
    { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: '<html>Just a moment</html>' },
    { status: 403, headers: { 'content-type': 'text/html' }, body: '<html>challenge-platform</html>' },
    { status: 302, headers: { Location: 'https://unrelated.example/' } },
    { status: 403, body: '{}' }, { status: 429, body: '{}' }
  ]) {
    const r = await execute({ store: initial(), replies: [reply] });
    assert.equal(r.calls.length, 1); assert.equal(stateOf(r.store).confirmedAt, undefined);
    assert.equal(r.notifications.length, 1);
  }
});

test('a timed-out POST is never retried or falsely marked confirmed', async () => {
  const r = await execute({ store: initial(), replies: [ok(info(false)), { error: 'timeout' }] });
  assert.deepEqual(r.calls.map(call => call.method), ['get', 'post']); assert.equal(stateOf(r.store).confirmedAt, undefined);
});

test('POST success always requires an independent confirming GET', async () => {
  for (const verify of [ok(info(false)), { error: 'timeout' }, { status: 200, body: '{}' }]) {
    const r = await execute({ store: initial(), replies: [ok(info(false)), ok({ amount: 2, status: info(true) }), verify] });
    assert.deepEqual(r.calls.map(call => call.method), ['get', 'post', 'get']); assert.equal(stateOf(r.store).confirmedAt, undefined);
  }
});

test('a live batch lock suppresses requests while a stale lock expires', async () => {
  const store = { ...initial(), [LOCK]: JSON.stringify({ id: 'other', until: NOW + 1000 }) };
  assert.equal((await execute({ store })).calls.length, 0); assert.equal(JSON.parse(store[LOCK]).id, 'other');
  assert.equal((await execute({ store, now: NOW + 1001, replies: [ok(info(true))] })).calls.length, 1);
  assert.equal(store[LOCK], undefined);
});

test('a credential replacement during GET prevents POST with the old revision', async () => {
  const store = accountStore([entry('1')]);
  const replacement = entry('1', { ...auth, id: 'replacement', authorization: 'Bearer replacement-token' });
  const reply = ok(info(false)); reply.effect = current => mutate(current, data => { data.accounts[0] = replacement; });
  const r = await execute({ store, replies: [reply] });
  assert.equal(r.calls.length, 1); assert.deepEqual(saved(store), replacement);
});

test('reset clears both storage generations and retains other modules and unrelated values', async () => {
  const store = { ...initial({ authId: auth.id, invalid: true }), ...accountStore([entry('1'), entry('2', otherAuth)]),
    [LOCK]: JSON.stringify({ id: 'old', until: NOW + 90000 }), unrelated: 'preserve', ainestra_checkin_auth_v1: 'preserve-ainestra' };
  const r = await execute({ store, argument: 'mode=reset&account=2&checkin_enabled=false&capture_enabled=false' });
  assert.equal(r.calls.length, 0);
  assert.deepEqual(store, { unrelated: 'preserve', ainestra_checkin_auth_v1: 'preserve-ainestra' });
});

test('capture and check-in switches remain independent and disabled branches preserve storage', async () => {
  const blocked = await execute({ request: browserRequest(), argument: 'capture_enabled=false&checkin_enabled=true' });
  assert.deepEqual(blocked.store, {}); assert.equal(blocked.notifications.length, 0);
  const captured = await execute({ request: browserRequest(), argument: 'capture_enabled=true&checkin_enabled=false' });
  assert.equal(saved(captured.store).auth.authorization, auth.authorization);
  const store = initial(), before = JSON.stringify(store);
  const r = await execute({ store, argument: 'checkin_enabled=false&capture_enabled=true' });
  assert.equal(r.calls.length, 0); assert.equal(r.notifications.length, 0); assert.equal(JSON.stringify(store), before);
});

test('invalid switches, duplicate parameters and invalid slot names cause no storage changes', async () => {
  for (const argument of ['checkin_enabled=off', 'capture_enabled=0', 'checkin_enabled=true&checkin_enabled=false',
    'mode=status&unknown=true', 'account=', 'account=two words', 'account=../other',
    'account=' + 'a'.repeat(33), 'account=1&account=2']) {
    const store = initial(), before = JSON.stringify(store);
    const r = await execute({ store, argument, request: browserRequest(otherAuth.authorization) });
    assert.equal(r.calls.length, 0); assert.equal(JSON.stringify(store), before);
  }
});

test('captured fingerprint and timezone are reused only in this service request', async () => {
  const store = {};
  await execute({ store, request: { url: API + '?timezone=Asia%2FShanghai', headers: {
    Authorization: auth.authorization, 'User-Agent': 'Browser UA', 'X-Device-Fingerprint': 'test-device-value' } } });
  const r = await execute({ store, replies: [ok(info(false)), ok({ amount: 2 }), ok(info(true))] });
  for (const call of r.calls) {
    assert.equal(call.headers['X-User-UI-Request'], '1'); assert.equal(call.headers['X-Device-Fingerprint'], 'test-device-value');
    assert.equal(call.headers['User-Agent'], 'Browser UA');
    assert.equal(call.url, API + (call.method === 'get' ? '?timezone=Asia%2FShanghai' : ''));
  }
  assert.equal(r.logs.join('').includes('test-device-value'), false);
  assert.equal(JSON.stringify(r.notifications).includes('test-device-value'), false);
});

test('invalid optional capture metadata is omitted without resetting same-token state', async () => {
  for (const suffix of ['?timezone=%', '?timezone=bad%0D%0Avalue']) {
    const store = initial({ authId: auth.id, confirmedAt: 'preserve' });
    await execute({ store, request: { url: API + suffix, headers: {
      Authorization: auth.authorization, 'X-Device-Fingerprint': 'bad\r\nvalue' } } });
    assert.equal(saved(store).auth.deviceFingerprint, ''); assert.equal(saved(store).auth.timezone, '');
    assert.equal(stateOf(store).confirmedAt, 'preserve');
    const r = await execute({ store, replies: [ok(info(true))] });
    assert.equal(r.calls[0].url, API); assert.equal(r.calls[0].headers['X-Device-Fingerprint'], undefined);
  }
});

test('an already-claimed POST response still requires a fresh confirming GET', async () => {
  for (const claimed of [true, false]) {
    const r = await execute({ store: initial(), replies: [ok(info(false)),
      { status: 409, body: JSON.stringify({ code: 409, reason: 'CHECKIN_ALREADY_CLAIMED' }) }, ok(info(claimed))] });
    assert.deepEqual(r.calls.map(call => call.method), ['get', 'post', 'get']);
    assert.equal(Boolean(stateOf(r.store).confirmedAt), claimed);
  }
});

test('device verification rejection never triggers submission or a retry', async () => {
  const r = await execute({ store: initial(), replies: [{ status: 403,
    body: JSON.stringify({ code: 403, reason: 'DEVICE_VERIFICATION_REQUIRED' }) }] });
  assert.deepEqual(r.calls.map(call => call.method), ['get']); assert.equal(stateOf(r.store).confirmedAt, undefined);
  assert.equal(r.notifications.length, 1);
});

test('v1 credentials and matching state migrate to slot 1 before legacy keys are removed', async () => {
  const previous = { authId: auth.id, confirmedAt: 'previous', notices: { expired: '2026-12-28' } };
  const store = initial(previous); await execute({ store, argument: 'mode=status', replies: [ok(info(false))] });
  assert.equal(documentOf(store).version, 2); assert.equal(documentOf(store).accounts.length, 1);
  assert.equal(saved(store).auth.authorization, auth.authorization); assert.deepEqual(stateOf(store), previous);
  assert.equal(store[AUTH], undefined); assert.equal(store[STATE], undefined);
});

test('migration discards state belonging to another credential revision', async () => {
  const store = initial({ authId: 'other', invalid: true, confirmedAt: 'must-not-copy', notices: { expired: '2026-12-29' } });
  const r = await execute({ store, argument: 'mode=status', replies: [ok(info(false))] });
  assert.equal(r.calls.length, 1); assert.equal(stateOf(store).authId, auth.id);
  assert.equal(stateOf(store).invalid, undefined); assert.equal(stateOf(store).confirmedAt, undefined);
  assert.deepEqual(stateOf(store).notices, {});
});

test('failed migration preserves the complete legacy data and makes no network request', async () => {
  const store = initial({ authId: auth.id, confirmedAt: 'preserve' }), before = JSON.stringify(store);
  const r = await execute({ store, storageFails: (_value, key) => key === ACCOUNTS });
  assert.equal(r.calls.length, 0); assert.equal(JSON.stringify(store), before); assert.equal(store[ACCOUNTS], undefined);
});

test('corrupt v2 storage is preserved instead of overwritten or replaced with legacy data', async () => {
  for (const value of ['{bad json', 'null', '[]', '{"version":2,"accounts":{}}']) {
    const store = { ...initial(), [ACCOUNTS]: value }, before = JSON.stringify(store);
    const r = await execute({ store }); assert.equal(r.calls.length, 0); assert.equal(JSON.stringify(store), before);
  }
});

test('named capture slots retain separate credentials and name their notifications', async () => {
  const store = {};
  const first = await execute({ store, argument: 'account=主号', request: browserRequest() });
  const second = await execute({ store, argument: 'account=backup-2', request: browserRequest(otherAuth.authorization) });
  assert.deepEqual(documentOf(store).accounts.map(account => account.name), ['主号', 'backup-2']);
  assert.equal(saved(store, '主号').auth.authorization, auth.authorization);
  assert.equal(saved(store, 'backup-2').auth.authorization, otherAuth.authorization);
  assert.ok(JSON.stringify(first.notifications).includes('主号')); assert.ok(JSON.stringify(second.notifications).includes('backup-2'));
});

test('same-token capture under another slot updates the original slot without duplication', async () => {
  const store = accountStore([entry('主号', auth, { confirmedAt: 'preserve' })]);
  await execute({ store, argument: 'account=another', request: { url: API + '?timezone=Asia%2FTokyo', headers: {
    Authorization: auth.authorization, 'User-Agent': 'Updated browser', 'X-Device-Fingerprint': 'updated-device' } } });
  assert.equal(documentOf(store).accounts.length, 1); assert.equal(saved(store, 'another'), undefined);
  assert.equal(saved(store, '主号').auth.id, auth.id); assert.equal(saved(store, '主号').auth.userAgent, 'Updated browser');
  assert.equal(saved(store, '主号').auth.deviceFingerprint, 'updated-device');
  assert.equal(saved(store, '主号').auth.timezone, 'Asia/Tokyo'); assert.equal(stateOf(store, '主号').confirmedAt, 'preserve');
  assert.equal((await execute({ store, replies: [ok(info(true))] })).calls.length, 1);
});

test('renewing one named slot leaves the other account and its state untouched', async () => {
  const second = entry('2', otherAuth, { confirmedAt: 'other-confirmation', invalid: true });
  const store = accountStore([entry('1', auth, { invalid: true, confirmedAt: 'old' }), second]);
  const r = await execute({ store, argument: 'account=1', request: browserRequest('Bearer renewed-slot-one') });
  assert.equal(documentOf(store).accounts.length, 2); assert.notEqual(saved(store).auth.id, auth.id);
  assert.equal(stateOf(store).authId, saved(store).auth.id); assert.equal(stateOf(store).invalid, undefined);
  assert.equal(stateOf(store).confirmedAt, undefined); assert.deepEqual(saved(store, '2'), second);
  assert.equal(r.notifications.length, 1);
});

test('accounts start independently and each uses its own GET POST GET sequence and metadata', async () => {
  const first = { ...auth, deviceFingerprint: 'first-device', timezone: 'Asia/Shanghai' };
  const second = { ...otherAuth, deviceFingerprint: 'second-device', timezone: 'Asia/Tokyo' };
  const store = accountStore([entry('主号', first), entry('备用', second)]);
  const r = await execute({ store, replies: {
    [auth.authorization]: [ok(info(false)), ok({ amount: 1 }), ok(info(true))],
    [otherAuth.authorization]: [ok(info(false)), ok({ amount: 3 }), ok(info(true))]
  } });
  assert.deepEqual(r.calls.slice(0, 2).map(call => call.method), ['get', 'get']);
  for (const credentials of [first, second]) {
    const calls = r.calls.filter(call => call.headers.Authorization === credentials.authorization);
    assert.deepEqual(calls.map(call => call.method), ['get', 'post', 'get']);
    for (const call of calls) {
      assert.equal(call.headers['User-Agent'], credentials.userAgent);
      assert.equal(call.headers['X-Device-Fingerprint'], credentials.deviceFingerprint);
      assert.equal(call.url, API + (call.method === 'get' ? '?timezone=' + encodeURIComponent(credentials.timezone) : ''));
    }
  }
  assert.equal(stateOf(store, '主号').confirmedAt, new Date(NOW).toISOString());
  assert.equal(stateOf(store, '备用').confirmedAt, new Date(NOW).toISOString()); assert.equal(r.notifications.length, 2);
  assert.ok(r.notifications.some(value => JSON.stringify(value).includes('主号')));
  assert.ok(r.notifications.some(value => JSON.stringify(value).includes('备用'))); assert.equal(store[LOCK], undefined);
});

test('an expired account does not block or invalidate the other account', async () => {
  const store = accountStore([entry('1'), entry('2', otherAuth)]);
  const r = await execute({ store, replies: {
    [auth.authorization]: [{ status: 401, body: '{}' }],
    [otherAuth.authorization]: [ok(info(false)), ok({ amount: 2 }), ok(info(true))]
  } });
  assert.equal(stateOf(store).invalid, true); assert.equal(stateOf(store, '2').invalid, false);
  assert.equal(stateOf(store).confirmedAt, undefined); assert.equal(stateOf(store, '2').confirmedAt, new Date(NOW).toISOString());
  assert.equal(r.calls.filter(call => call.headers.Authorization === auth.authorization).length, 1);
  const next = await execute({ store, replies: { [otherAuth.authorization]: [ok(info(true))] } });
  assert.equal(next.calls.length, 1); assert.equal(next.calls[0].headers.Authorization, otherAuth.authorization);
});

test('notification deduplication is independent for each account and day', async () => {
  const store = accountStore([entry('1'), entry('2', otherAuth)]);
  const replies = () => ({ [auth.authorization]: [ok(info(true))], [otherAuth.authorization]: [ok(info(true))] });
  assert.equal((await execute({ store, replies: replies() })).notifications.length, 2);
  assert.equal((await execute({ store, replies: replies() })).notifications.length, 0);
  const nextDay = await execute({ store, now: NOW + 86400000, replies: replies() });
  assert.equal(nextDay.notifications.length, 2); assert.equal(nextDay.calls.length, 2);
});

test('status checks every account even when account selects a capture slot and check-in is disabled', async () => {
  const store = accountStore([entry('1'), entry('2', otherAuth)]);
  const r = await execute({ store, argument: 'mode=status&account=1&checkin_enabled=false', replies: {
    [auth.authorization]: [ok(info(false))], [otherAuth.authorization]: [ok(info(false))]
  } });
  assert.equal(r.calls.length, 2); assert.ok(r.calls.every(call => call.method === 'get'));
  assert.equal(stateOf(store).confirmedAt, undefined); assert.equal(stateOf(store, '2').confirmedAt, undefined);
});

test('adding an account during GET neither cancels the running account nor gets overwritten', async () => {
  const store = accountStore([entry('1')]), added = entry('2', otherAuth, { confirmedAt: 'preserve-new-account' });
  const reply = ok(info(false)); reply.effect = current => mutate(current, data => { data.accounts.push(added); });
  const r = await execute({ store, replies: [reply, ok({ amount: 2 }), ok(info(true))] });
  assert.deepEqual(r.calls.map(call => call.method), ['get', 'post', 'get']);
  assert.ok(r.calls.every(call => call.headers.Authorization === auth.authorization));
  assert.deepEqual(saved(store, '2'), added); assert.equal(stateOf(store).confirmedAt, new Date(NOW).toISOString());
});

test('replacement during verification prevents stale state and stale success notifications', async () => {
  const store = accountStore([entry('1')]);
  const renewed = entry('1', { ...auth, id: 'renewed-id', authorization: 'Bearer renewed-during-verification' });
  const verify = ok(info(true)); verify.effect = current => mutate(current, data => { data.accounts[0] = renewed; });
  const r = await execute({ store, replies: [ok(info(false)), ok({ amount: 2 }), verify] });
  assert.deepEqual(r.calls.map(call => call.method), ['get', 'post', 'get']);
  assert.deepEqual(saved(store), renewed); assert.equal(r.notifications.length, 0);
});

test('notices captured during GET survive completion and remain deduplicated', async () => {
  const store = accountStore([entry('1', auth, { notices: { duplicate: '2026-12-28' } })]);
  const reply = ok(info(true));
  reply.effect = current => mutate(current, data => {
    data.accounts[0].state.notices.duplicate = '2026-12-29';
    data.accounts[0].state.notices.confirmed = '2026-12-29';
  });
  const r = await execute({ store, replies: [reply] });
  assert.equal(stateOf(store).notices.duplicate, '2026-12-29');
  assert.equal(stateOf(store).notices.confirmed, '2026-12-29');
  assert.equal(r.notifications.length, 0);
  const capture = await execute({ store, argument: 'account=another', request: browserRequest() });
  assert.equal(capture.notifications.length, 0);
});

test('reset during GET prevents POST and never recreates cleared credentials or state', async () => {
  const store = accountStore([entry('1')]), reply = ok(info(false));
  reply.effect = current => { for (const key of [AUTH, STATE, LOCK, ACCOUNTS]) delete current[key]; };
  const r = await execute({ store, replies: [reply] });
  assert.deepEqual(r.calls.map(call => call.method), ['get']); assert.deepEqual(store, {});
  assert.equal(r.notifications.length, 0);
});

test('finishing a batch preserves a lock now owned by another batch', async () => {
  const store = accountStore([entry('1')]), reply = ok(info(true));
  reply.effect = current => { current[LOCK] = JSON.stringify({ id: 'new-owner', until: NOW + 90000 }); };
  await execute({ store, replies: [reply] }); assert.equal(JSON.parse(store[LOCK]).id, 'new-owner');
});
