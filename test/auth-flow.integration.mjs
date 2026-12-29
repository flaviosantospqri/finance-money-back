// Run only against an isolated database with a disposable admin account.
// Required: AUTH_TEST_BASE_URL, AUTH_TEST_EMAIL, AUTH_TEST_PASSWORD, AUTH_TEST_ORIGIN.
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

const base = process.env.AUTH_TEST_BASE_URL;
const email = process.env.AUTH_TEST_EMAIL;
const password = process.env.AUTH_TEST_PASSWORD;
const origin = process.env.AUTH_TEST_ORIGIN;
if (!base || !email || !password || !origin) throw new Error('Missing auth integration test configuration.');

const cookies = new Map();
async function call(path, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      Origin: origin,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookies.size ? { Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; ') } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  for (const entry of response.headers.getSetCookie()) {
    const [pair] = entry.split(';');
    const separator = pair.indexOf('=');
    if (separator < 0) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (value) cookies.set(name, value);
    else cookies.delete(name);
  }
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: response.status, data };
}

function totp(uri) {
  const url = new URL(uri);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const input = url.searchParams.get('secret')?.toUpperCase() ?? '';
  let bits = 0, value = 0;
  const bytes = [];
  for (const character of input) {
    value = (value << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  const period = Number(url.searchParams.get('period') ?? 30);
  const digits = Number(url.searchParams.get('digits') ?? 6);
  const algorithm = (url.searchParams.get('algorithm') ?? 'SHA1').toLowerCase().replace('-', '');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / period)));
  const digest = createHmac(algorithm, Buffer.from(bytes)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits).toString().padStart(digits, '0');
}

const results = [];
function record(name, result, expected) {
  assert.equal(result.status, expected, `${name}: HTTP ${result.status}, expected ${expected}`);
  results.push(`${name}: ${result.status}`);
}

record('finance without session', await call('/financial-accounts'), 401);
record('mutation without session', await call('/financial-accounts', {}), 401);
const signUp = await call('/api/auth/sign-up/email', { name: 'Unknown', email: 'unknown@example.invalid', password });
record('public sign-up closed', signUp, 400);
assert.equal(signUp.data?.code, 'EMAIL_PASSWORD_SIGN_UP_DISABLED');
record('admin HTTP endpoints closed', await call('/api/auth/admin/list-users'), 404);
record('invalid password', await call('/api/auth/sign-in/email', { email, password: `${password}wrong` }), 401);
const login = await call('/api/auth/sign-in/email', { email, password });
record('password login', login, 200);
record('finance before MFA', await call('/financial-accounts'), 403);
const enabled = await call('/api/auth/two-factor/enable', { password, method: 'totp' });
record('MFA enrollment', enabled, 200);
assert.equal(enabled.data?.method, 'totp');
assert.ok(enabled.data.totpURI);
const code = totp(enabled.data.totpURI);
record('MFA activation', await call('/api/auth/two-factor/verify-totp', { code }), 200);
const accounts = await call('/financial-accounts');
record('finance after MFA', accounts, 200);
assert.ok(Array.isArray(accounts.data));
record('categories after MFA', await call('/financial-categories'), 200);
record('forecasts after MFA', await call('/financial-forecasts/groups'), 200);
record('investments after MFA', await call('/investments'), 200);
record('cash book after MFA', await call(`/cash-book?accountId=${accounts.data[0].id}&month=2026-12`), 200);
record('financial input validation', await call('/financial-accounts', {}), 400);
record('reports require same session', await call('/reports/options'), 200);
record('logout', await call('/api/auth/sign-out', {}), 200);
record('finance after logout', await call('/financial-accounts'), 401);
const secondLogin = await call('/api/auth/sign-in/email', { email, password });
record('login with MFA challenge', secondLogin, 200);
assert.equal(secondLogin.data?.twoFactorRedirect, true);
record('finance during MFA challenge', await call('/financial-accounts'), 401);
record('invalid MFA code', await call('/api/auth/two-factor/verify-totp', { code: '000000' }), 401);
record('valid MFA code', await call('/api/auth/two-factor/verify-totp', { code: totp(enabled.data.totpURI) }), 200);
record('finance after second factor', await call('/financial-accounts'), 200);
record('logout before recovery test', await call('/api/auth/sign-out', {}), 200);
// Better Auth allows three sign-in attempts per ten seconds, even in this disposable test.
await new Promise((resolve) => setTimeout(resolve, 10_100));
const recoveryLogin = await call('/api/auth/sign-in/email', { email, password });
record('login before recovery code', recoveryLogin, 200);
assert.equal(recoveryLogin.data?.twoFactorRedirect, true);
record('recovery code', await call('/api/auth/two-factor/verify-backup-code', { code: enabled.data.backupCodes[0] }), 200);
record('finance after recovery code', await call('/financial-accounts'), 200);

process.stdout.write(`${results.join('\n')}\n`);
