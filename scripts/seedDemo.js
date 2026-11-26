// Adds realistic demo data on top of the existing database.
// Run: npm run seed-demo        (safe to run once; it stops if demo data already exists)
// All demo phone numbers start with 90000, demo shop codes with P-DEMO.
require('dotenv').config();
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const { initDatabase, runQuery, getOne, getAll } = require('../config/database');
const creditEngine = require('../services/creditEngine');

// deterministic random so every run looks the same
let seed = 42;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + rnd() * (b - a);
const round1 = (n) => Math.round(n * 2) / 2;

const AREAS = [
  { area: 'T. Nagar', ward: 'Ward 1', code: 'TNA', lat: 13.0418, lng: 80.2341, streets: ['Usman Road', 'Ranganathan Street', 'Burkit Road', 'Thyagaraya Road', 'Bazullah Road', 'GN Chetty Road'] },
  { area: 'Adyar', ward: 'Ward 13', code: 'ADY', lat: 13.0012, lng: 80.2565, streets: ['Gandhi Nagar 2nd Main', 'Kasturba Nagar 1st St', 'LB Road', 'Indira Nagar 3rd Ave', 'Sardar Patel Road'] },
  { area: 'Mylapore', ward: 'Ward 9', code: 'MYL', lat: 13.0339, lng: 80.2619, streets: ['Luz Church Road', 'Kutchery Road', 'RK Mutt Road', 'Royapettah High Road', 'North Mada Street'] },
  { area: 'Anna Nagar', ward: 'Ward 8', code: 'ANN', lat: 13.0850, lng: 80.2101, streets: ['2nd Avenue', '6th Main Road', 'Shanthi Colony', 'Thirumangalam Road', 'Q Block 4th St'] },
];
const FIRST = ['Lakshmi', 'Arun', 'Priya', 'Karthik', 'Divya', 'Suresh', 'Meena', 'Vignesh', 'Anitha', 'Rahul', 'Kavitha', 'Senthil', 'Deepa', 'Ganesh', 'Revathi', 'Prakash', 'Sangeetha', 'Bala', 'Nithya', 'Ramesh', 'Janani', 'Mohan', 'Swathi', 'Hari'];
const LAST = ['Raman', 'Iyer', 'Krishnan', 'Subramanian', 'Natarajan', 'Pillai', 'Sundaram', 'Venkatesh', 'Murthy', 'Rajan', 'Chandran', 'Selvam'];
const COLLECTORS = [['Selvi Murugan', 'Adyar'], ['Kannan Raju', 'Mylapore'], ['Muthu Pandian', 'Anna Nagar']];
const SHOPS = [
  ['Sri Ganesh Stores', 'Grocery', 'T. Nagar'], ['Aavin Milk Booth', 'Milk booth', 'Adyar'], ['Apollo Pharmacy', 'Pharmacy', 'Mylapore'],
  ['Green Basket Veggies', 'Vegetables', 'Anna Nagar'], ['Saravana Stationery', 'Stationery', 'T. Nagar'],
];
// how carefully each household sorts: shapes quality ratings
const HABITS = [
  { good: 0.85, med: 0.12, contam: 0.02 }, { good: 0.65, med: 0.28, contam: 0.06 },
  { good: 0.4, med: 0.4, contam: 0.15 }, { good: 0.2, med: 0.45, contam: 0.3 },
];

(async () => {
  await initDatabase();
  if (await getOne("SELECT id FROM users WHERE phone LIKE '90000%' AND phone = '9000010001'")) {
    console.log('Demo data already present. Nothing to do.');
    process.exit(0);
  }
  const istDate = (daysAgo, hour, min) => {
    // stored as UTC; hour/min are IST
    const d = new Date(Date.now() - daysAgo * 864e5);
    const ist = new Date(d.getTime() + 330 * 60000);
    ist.setUTCHours(hour, min, 0, 0);
    return new Date(ist.getTime() - 330 * 60000).toISOString().replace('T', ' ').slice(0, 19);
  };

  // ---------- collectors ----------
  let phoneN = 10001;
  const collectorIds = {};
  const existingTNG = await getOne("SELECT collector_id FROM routes WHERE area = 'T. Nagar' AND collector_id IS NOT NULL");
  if (existingTNG) collectorIds['T. Nagar'] = existingTNG.collector_id;
  for (const [name, area] of COLLECTORS) {
    const r = await runQuery("INSERT INTO users (phone, name, role, created_at) VALUES (?, ?, 'collector', ?)", ['90000' + phoneN++, name, istDate(60, 9, 0)]);
    collectorIds[area] = r.id;
  }

  // ---------- households + citizens ----------
  const households = [];
  for (const A of AREAS) {
    const count = A.area === 'T. Nagar' ? 8 : 12;
    for (let i = 0; i < count; i++) {
      const name = pick(FIRST) + ' ' + pick(LAST);
      const address = `${Math.floor(between(1, 90))}, ${pick(A.streets)}`;
      const lat = +(A.lat + between(-0.006, 0.006)).toFixed(6), lng = +(A.lng + between(-0.006, 0.006)).toFixed(6);
      const u = await runQuery("INSERT INTO users (phone, name, role, created_at) VALUES (?, ?, 'citizen', ?)", ['90000' + phoneN++, name, istDate(Math.floor(between(32, 70)), 10, 0)]);
      let hid;
      do { hid = `CHN-${A.code}-${Math.floor(between(10000, 99999))}`; } while (await getOne('SELECT id FROM households WHERE household_id = ?', [hid]));
      const h = await runQuery('INSERT INTO households (household_id, user_id, address, area, ward, qr_code, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [hid, u.id, address, A.area, A.ward, await QRCode.toDataURL(JSON.stringify({ household_id: hid })), lat, lng]);
      await runQuery('INSERT INTO credits (user_id, balance, total_earned, total_redeemed) VALUES (?, 0, 0, 0)', [u.id]);
      households.push({ id: h.id, userId: u.id, area: A.area, habit: pick(HABITS), lat, lng, size: between(0.7, 1.5) });
    }
  }

  // ---------- routes ----------
  for (const A of AREAS) {
    const existing = await getOne('SELECT id, collector_id FROM routes WHERE area = ?', [A.area]);
    if (existing) {
      if (!existing.collector_id && collectorIds[A.area]) await runQuery('UPDATE routes SET collector_id = ? WHERE id = ?', [collectorIds[A.area], existing.id]);
      continue;
    }
    const n = (await getOne('SELECT COUNT(*) AS n FROM households WHERE area = ?', [A.area])).n;
    await runQuery("INSERT INTO routes (route_id, route_name, collector_id, area, household_count, distance_km, estimated_time_minutes, status) VALUES (?, ?, ?, ?, ?, 0, 0, 'active')",
      [`${A.code}-R1`, `${A.area} morning round`, collectorIds[A.area] || null, A.area, n]);
  }

  // ---------- 30 days of pickups ----------
  let pickups = 0;
  const wallet = {};
  for (let day = 30; day >= 1; day--) {
    for (const h of households) {
      if (rnd() < 0.18) continue; // not every house every day
      const r = rnd();
      const quality = r < h.habit.good ? 'good' : r < h.habit.good + h.habit.med ? 'medium' : 'poor';
      const contaminated = rnd() < h.habit.contam;
      const data = {
        wetWasteKg: round1(between(0.8, 3.2) * h.size), dryWasteKg: round1(between(0.3, 1.6) * h.size),
        recyclablesKg: rnd() < 0.6 ? round1(between(0.2, 1.2)) : 0, ewasteKg: rnd() < 0.04 ? round1(between(0.2, 1)) : 0,
        qualityRating: quality, contaminationDetected: contaminated,
      };
      const c = creditEngine.calculateCredits(data);
      const when = istDate(day, Math.floor(between(6, 10)), Math.floor(between(0, 59)));
      const collector = collectorIds[h.area] || Object.values(collectorIds)[0];
      const near = Math.round(between(5, 60));
      const far = rnd() < 0.01; // a rare suspicious one for the GPS flag list
      const p = await runQuery(`INSERT INTO waste_pickups (household_id, collector_id, pickup_date, wet_waste_kg, dry_waste_kg, recyclables_kg, ewaste_kg,
          quality_rating, contamination_detected, credits_earned, collector_earnings, bonus_amount, gps_distance_m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [h.id, collector, when, data.wetWasteKg, data.dryWasteKg, data.recyclablesKg, data.ewasteKg, quality, contaminated ? 1 : 0, c.credits, c.collectorEarnings, c.bonus, far ? Math.round(between(170, 280)) : near]);
      if (c.credits > 0) {
        await runQuery("INSERT INTO credit_transactions (user_id, transaction_type, amount, description, reference_id, transaction_date) VALUES (?, 'earned', ?, ?, ?, ?)",
          [h.userId, c.credits, `Pickup #${p.id}`, p.id, when]);
        wallet[h.userId] = (wallet[h.userId] || 0) + c.credits;
      }
      pickups++;
    }
  }
  for (const [uid, earned] of Object.entries(wallet)) {
    await runQuery('UPDATE credits SET balance = ?, total_earned = ? WHERE user_id = ?', [earned, earned, uid]);
  }

  // ---------- partner shops (demo PIN 123456) ----------
  const pinHash = await bcrypt.hash('123456', 10);
  const shopIds = [];
  for (let i = 0; i < SHOPS.length; i++) {
    const [name, category, area] = SHOPS[i];
    const r = await runQuery('INSERT INTO partners (code, name, category, area, pin_hash) VALUES (?, ?, ?, ?, ?)', [`P-DEMO-${101 + i}`, name, category, area, pinHash]);
    shopIds.push(r.id);
  }

  // ---------- vouchers: some used (paid / owed), some open ----------
  const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = () => 'BN-' + [0, 0].map(() => Array.from({ length: 4 }, () => ALPH[Math.floor(rnd() * ALPH.length)]).join('')).join('-');
  let vouchers = 0;
  const savers = households.filter((h) => (wallet[h.userId] || 0) > 600);
  for (const h of savers.slice(0, 18)) {
    const amount = pick([100, 150, 200, 250, 300]);
    const status = rnd() < 0.7 ? 'claimed' : 'issued';
    const daysAgo = Math.floor(between(1, 20));
    const created = istDate(daysAgo, 18, Math.floor(between(0, 59)));
    const shop = pick(shopIds);
    const vc = code();
    await runQuery("UPDATE credits SET balance = balance - ?, total_redeemed = total_redeemed + ? WHERE user_id = ?", [amount, amount, h.userId]);
    await runQuery("INSERT INTO credit_transactions (user_id, transaction_type, amount, description, transaction_date) VALUES (?, 'redeemed', ?, ?, ?)", [h.userId, amount, `Voucher ${vc}`, created]);
    await runQuery(`INSERT INTO vouchers (code, user_id, partner_id, credits, rupees, status, created_at, expires_at, claimed_at, settled)
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime(?, '+30 days'), ?, ?)`,
      [vc, h.userId, shop, amount, amount * 0.5, status, created, created, status === 'claimed' ? istDate(Math.max(0, daysAgo - 1), 11, 15) : null, status === 'claimed' && daysAgo > 10 ? 1 : 0]);
    vouchers++;
  }

  // ---------- issues: open and resolved ----------
  const sloppy = households.filter((h) => h.habit.good < 0.5);
  const recentPickup = async (hid) => getOne("SELECT id FROM waste_pickups WHERE household_id = ? AND pickup_date >= datetime('now', '-6 days') ORDER BY id DESC LIMIT 1", [hid]);
  const issueRows = [
    ['dispute', 'My bags were sorted properly but the collector marked them poor.', 'open'],
    ['missed', 'Bins were out at 7 am, nobody came.', 'open'],
    ['dispute', 'Weight looks too low, I had two full bags of dry waste.', 'open'],
    ['missed', 'Second day in a row without a pickup on our street.', 'resolved', 'Collector was on leave; route covered from tomorrow (+20 credits)'],
    ['dispute', 'Rated medium but there was no mixing.', 'rejected', 'Collector photo showed plastic in the wet bin'],
  ];
  let issues = 0;
  for (let i = 0; i < issueRows.length; i++) {
    const h = sloppy[i] || households[i];
    const [kind, msg, status, resolution] = issueRows[i];
    const p = kind === 'dispute' ? await recentPickup(h.id) : null;
    if (kind === 'dispute' && !p) continue;
    await runQuery(`INSERT INTO issues (user_id, household_id, pickup_id, kind, message, status, resolution, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [h.userId, h.id, p ? p.id : null, kind, msg, status, resolution || null, istDate(i + 1, 9, 30), status === 'open' ? null : istDate(i, 15, 0)]);
    if (status === 'resolved') {
      await runQuery("UPDATE credits SET balance = balance + 20, total_earned = total_earned + 20 WHERE user_id = ?", [h.userId]);
      await runQuery("INSERT INTO credit_transactions (user_id, transaction_type, amount, description) VALUES (?, 'bonus', 20, 'Adjustment for missed pickup')", [h.userId]);
    }
    issues++;
  }

  // optimise every route so the collector app has a real stop order
  const ro = require('../services/routeOptimizer');
  for (const r of await getAll('SELECT route_id FROM routes')) { try { await ro.optimizeRoute(r.route_id); } catch (e) {} }

  console.log('\nDemo data added');
  console.log(`  ${households.length} households across ${AREAS.length} areas, ${COLLECTORS.length} collectors, ${pickups} pickups over 30 days`);
  console.log(`  ${SHOPS.length} partner shops, ${vouchers} vouchers, ${issues} issues\n`);
  console.log('Demo sign-ins (OTP prints in the server console in development):');
  console.log('  Household  9000010004  (any number from 9000010004 upwards)');
  console.log('  Collector  9000010001 (Adyar) · 9000010002 (Mylapore) · 9000010003 (Anna Nagar)');
  console.log('  Shop       P-DEMO-101 … P-DEMO-105, PIN 123456');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
