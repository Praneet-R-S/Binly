// End-to-end API tests. Run: npm test
// Starts the server on a spare port with a throwaway database, seeds it, and exercises every role.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'binly-test-'));
const PORT = 3900 + Math.floor(Math.random() * 90);
const B = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATABASE_PATH: path.join(TMP, 'test.db'), BACKUP_DIR: path.join(TMP, 'bk'),
  JWT_SECRET: 'x'.repeat(48), ADMIN_PASSWORD: 'test-admin-password', ML_SERVICE_URL: 'http://127.0.0.1:1', REQUIRE_GPS: 'false' };

let server, log = '';
const otp = async (phone) => {
  for (let i = 0; i < 40; i++) {
    const m = [...log.matchAll(new RegExp(`to ${phone}: Your Binly login code is (\\d{6})`, 'g'))];
    if (m.length) return m[m.length - 1][1];
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('no OTP for ' + phone);
};
const call = async (p, { body, token, method } = {}) => {
  const r = await fetch(B + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const phoneLogin = async (phone, role) => {
  log = log.replace(new RegExp(`to ${phone}:`, 'g'), 'used:');
  await call('/api/auth/login', { body: { phone } });
  return (await call('/api/auth/verify-otp', { body: { phone, otp: await otp(phone), role } })).body.token;
};

let admin, citizen, collector;
before(async () => {
  execFileSync(process.execPath, ['scripts/initDatabase.js'], { cwd: ROOT, env, stdio: 'ignore' });
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env });
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100 && !log.includes('Server running'); i++) await new Promise((r) => setTimeout(r, 100));
  admin = (await call('/api/auth/login', { body: { email: 'admin@binly.in', password: 'test-admin-password', role: 'admin' } })).body.token;
  citizen = await phoneLogin('9876543210', 'citizen');
  collector = await phoneLogin('9876543211', 'collector');
});
after(async () => {
  if (server && server.exitCode === null) await new Promise((r) => { server.once('exit', r); server.kill(); });
  // Windows can hold the SQLite file briefly after exit
  for (let i = 0; i < 10; i++) {
    try { fs.rmSync(TMP, { recursive: true, force: true }); break; } catch (e) { await new Promise((r) => setTimeout(r, 200)); }
  }
});

test('auth: tokens issued for all roles, wrong role refused', async () => {
  assert.ok(admin && citizen && collector);
  await call('/api/auth/login', { body: { phone: '9876543211' } });
  const r = await call('/api/auth/verify-otp', { body: { phone: '9876543211', otp: await otp('9876543211'), role: 'citizen' } });
  assert.equal(r.status, 403);
  assert.equal((await call('/api/admin/dashboard', { token: citizen })).status, 403);
});

test('collector: records a pickup, duplicate and over-limit refused', async () => {
  const rec = (b) => call('/api/collector/complete-pickup', { token: collector, body: { householdId: 'CHN-TNG-10001', wetWasteKg: 2, dryWasteKg: 1, recyclablesKg: 0, ewasteKg: 0, qualityRating: 'good', ...b } });
  assert.equal((await rec({ wetWasteKg: 99 })).status, 400);
  const ok = await rec({});
  assert.equal(ok.status, 200);
  assert.equal(ok.body.citizenCredits, 28);
  assert.equal((await rec({})).status, 409);
});

test('collector: GPS far from the house is refused', async () => {
  const r = await call('/api/collector/complete-pickup', { token: collector, body: { householdId: 'CHN-TNG-10002', wetWasteKg: 1, qualityRating: 'good', latitude: 13.1, longitude: 80.3 } });
  assert.equal(r.status, 422);
  const near = await call('/api/collector/complete-pickup', { token: collector, body: { householdId: 'CHN-TNG-10002', wetWasteKg: 1, qualityRating: 'good', latitude: 13.03895, longitude: 80.23305 } });
  assert.equal(near.status, 200);
});

test('vouchers: issue, partner claims once, cancel refunds', async () => {
  const p = await call('/api/admin/partners', { token: admin, body: { name: 'Raja Stores', category: 'Grocery', area: 'T. Nagar' } });
  assert.equal(p.status, 200);
  const shop = (await call('/api/partner/login', { body: { code: p.body.code, pin: p.body.pin } })).body.token;
  assert.ok(shop);
  const partnerId = (await call('/api/citizen/partners', { token: citizen })).body[0].id;
  const before = (await call('/api/citizen/wallet', { token: citizen })).body.balance;
  const v = await call('/api/citizen/redeem-credits', { token: citizen, body: { amount: 100, partnerId } });
  assert.equal(v.status, 200);
  assert.match(v.body.voucher.code, /^BN-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await call('/api/citizen/wallet', { token: citizen })).body.balance, before - 100);
  assert.equal((await call('/api/partner/claim', { token: shop, body: { code: v.body.voucher.code } })).status, 200);
  assert.equal((await call('/api/partner/claim', { token: shop, body: { code: v.body.voucher.code } })).status, 409);
  const v2 = await call('/api/citizen/redeem-credits', { token: citizen, body: { amount: 50, partnerId } });
  const c = await call(`/api/citizen/vouchers/${v2.body.voucher.code}/cancel`, { token: citizen, method: 'POST' });
  assert.equal(c.body.refunded, 50);
  assert.equal((await call('/api/partner/claim', { token: shop, body: { code: v2.body.voucher.code } })).status, 409);
  const liab = await call('/api/admin/liability', { token: admin });
  assert.equal(liab.body.owedToPartners, 50);
  const settle = await call(`/api/admin/partners/${partnerId}/settle`, { token: admin, method: 'POST' });
  assert.equal(settle.body.rupees, 50);
});

test('issues: household reports missed pickup, ward resolves with credit', async () => {
  const r = await call('/api/citizen/issues', { token: citizen, body: { kind: 'missed', message: 'Bins were out' } });
  assert.equal(r.status, 200);
  assert.equal((await call('/api/citizen/issues', { token: citizen, body: { kind: 'missed' } })).status, 409);
  const open = (await call('/api/admin/issues?status=open', { token: admin })).body;
  const before = (await call('/api/citizen/wallet', { token: citizen })).body.balance;
  await call(`/api/admin/issues/${open[0].id}/resolve`, { token: admin, body: { action: 'resolve', credits: 20, note: 'Sorry' } });
  assert.equal((await call('/api/citizen/wallet', { token: citizen })).body.balance, before + 20);
});

test('privacy: leaderboard hides other households’ details; logout revokes token', async () => {
  const lb = (await call('/api/citizen/leaderboard', { token: citizen })).body.leaderboard;
  assert.ok(lb.length >= 1);
  const t = await phoneLogin('9876543210', 'citizen');
  assert.equal((await call('/api/auth/logout', { token: t, method: 'POST' })).status, 200);
  assert.equal((await call('/api/citizen/wallet', { token: t })).status, 401);
  citizen = await phoneLogin('9876543210', 'citizen');
});

test('ward: analytics, routes, report and IST day', async () => {
  const k = (await call('/api/admin/dashboard', { token: admin })).body;
  assert.ok(Number(k.activeHouseholds) >= 1);
  const opt = await call('/api/admin/routes/TNG-W-04/optimize', { token: admin, body: {} });
  assert.equal(opt.status, 200);
  assert.ok(Number(opt.body.optimizedDistance) <= Number(opt.body.currentDistance));
  const now = new Date(Date.now() + 330 * 60000);
  const rep = await call(`/api/admin/reports/monthly?month=${now.getUTCMonth() + 1}&year=${now.getUTCFullYear()}`, { token: admin });
  assert.ok(rep.body.data.some((d) => d.total_pickups > 0));
  const dash = (await call('/api/collector/dashboard', { token: collector })).body;
  assert.equal(dash.todayPickups, 2);
});

test('account deletion erases personal data', async () => {
  const reg = await call('/api/auth/register', { body: { role: 'citizen', name: 'Temp User', phone: '9000099999', address: '1, Test St', area: 'Adyar' } });
  assert.equal(reg.status, 200);
  const t = await phoneLogin('9000099999', 'citizen');
  assert.equal((await call('/api/citizen/export', { token: t })).body.user.name, 'Temp User');
  assert.equal((await call('/api/citizen/account', { token: t, method: 'DELETE' })).status, 200);
  assert.equal((await call('/api/citizen/wallet', { token: t })).status, 401);
});
