const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const roleCheck = require('../middleware/roleCheck');
const User = require('../models/user');
const Household = require('../models/Household');
const Credit = require('../models/Credit');
const Pickup = require('../models/Pickup');
const analytics = require('../services/analytics');
const routeOptimizer = require('../services/routeOptimizer');

router.use(auth);
router.use(roleCheck(['admin']));

// IST calendar date, offsetDays ago
const day = (offsetDays) => new Date(Date.now() + 330 * 60000 - offsetDays * 864e5).toISOString().split('T')[0];

const wrap = (name, fn) => async (req, res) => {
    try {
        res.json(await fn(req));
    } catch (error) {
        console.error(`Admin ${name} error:`, error);
        res.status(error.status || 500).json({ error: error.message || `Failed: ${name}` });
    }
};

// KPIs
router.get('/dashboard', wrap('dashboard', () => analytics.getKPIs()));

// Daily trends + summary (optional ward / date filters)
router.get('/analytics', wrap('analytics', (req) => analytics.getDetailedAnalytics({
    ward: req.query.ward || null,
    startDate: req.query.startDate || day(30),
    endDate: req.query.endDate || day(0)
})));

router.get('/contamination-hotspots', wrap('hotspots', () => analytics.getContaminationHotspots()));

router.get('/map', wrap('map', () => analytics.getMapData()));

router.get('/routes', wrap('routes', () => routeOptimizer.getAllRoutes()));

router.post('/routes/:routeId/optimize', wrap('optimize', (req) => routeOptimizer.optimizeRoute(
    req.params.routeId,
    req.body && req.body.latitude != null && req.body.longitude != null
        ? { latitude: Number(req.body.latitude), longitude: Number(req.body.longitude) }
        : null
)));

router.get('/users', wrap('users', async (req) => {
    const { role } = req.query;
    if (role === 'citizen') return User.getAllCitizens();
    if (role === 'collector') return User.getAllCollectors();
    return [...await User.getAllCitizens(), ...await User.getAllCollectors()];
}));

router.get('/pickups', wrap('pickups', (req) => {
    const { ward, startDate, endDate } = req.query;
    return ward
        ? Pickup.getStatsByWard(ward, startDate || day(7), endDate || day(0))
        : analytics.getKPIs();
}));

router.get('/reports/monthly', wrap('monthly report', (req) => {
    const now = new Date();
    return analytics.generateMonthlyReport(
        parseInt(req.query.month) || now.getMonth() + 1,
        parseInt(req.query.year) || now.getFullYear()
    );
}));

const { getAll, getOne, runQuery } = require('../config/database');
const badRequest = (msg, status = 400) => Object.assign(new Error(msg), { status });

// Collectors with their assigned route
router.get('/collectors', wrap('collectors', () => getAll(`
    SELECT u.id, u.name, u.phone, u.created_at, r.route_id, r.route_name, r.area
    FROM users u LEFT JOIN routes r ON r.collector_id = u.id
    WHERE u.role = 'collector' AND u.is_active = 1 ORDER BY u.name`)));

// Households, optionally by area
router.get('/households', wrap('households', (req) => {
    const area = req.query.area;
    return getAll(`
        SELECT h.household_id, h.address, h.area, h.ward, h.latitude, h.longitude, u.name, u.phone
        FROM households h LEFT JOIN users u ON u.id = h.user_id
        ${area ? 'WHERE h.area = ?' : ''} ORDER BY h.area, h.id`, area ? [area] : []);
}));

// Areas that have households (for route creation)
router.get('/areas', wrap('areas', () => getAll(
    'SELECT area, ward, COUNT(*) AS households FROM households GROUP BY area, ward ORDER BY area')));

// Create a route for an area and assign a collector
router.post('/routes', wrap('route create', async (req) => {
    const name = String(req.body.name || '').trim().slice(0, 80);
    const area = String(req.body.area || '').trim().slice(0, 60);
    const collectorId = req.body.collectorId ? Number(req.body.collectorId) : null;
    if (!name || !area) throw badRequest('Route name and area are required');
    const count = (await getOne('SELECT COUNT(*) AS n FROM households WHERE area = ?', [area])).n;
    if (!count) throw badRequest('No households in that area yet');
    if (collectorId) {
        const c = await getOne("SELECT id FROM users WHERE id = ? AND role = 'collector'", [collectorId]);
        if (!c) throw badRequest('Collector not found');
        await runQuery('UPDATE routes SET collector_id = NULL WHERE collector_id = ?', [collectorId]);
    }
    const routeId = `${area.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase()}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
    await runQuery(`INSERT INTO routes (route_id, route_name, collector_id, area, household_count, distance_km, estimated_time_minutes, status)
                    VALUES (?, ?, ?, ?, ?, 0, 0, 'active')`, [routeId, name, collectorId, area, count]);
    return { message: 'Route created', routeId };
}));

// Assign / change the collector on a route
router.post('/routes/:routeId/assign', wrap('route assign', async (req) => {
    const route = await getOne('SELECT * FROM routes WHERE route_id = ?', [req.params.routeId]);
    if (!route) throw badRequest('Route not found', 404);
    const collectorId = req.body.collectorId ? Number(req.body.collectorId) : null;
    if (collectorId) {
        const c = await getOne("SELECT id FROM users WHERE id = ? AND role = 'collector'", [collectorId]);
        if (!c) throw badRequest('Collector not found');
        await runQuery('UPDATE routes SET collector_id = NULL WHERE collector_id = ?', [collectorId]);
    }
    await runQuery('UPDATE routes SET collector_id = ? WHERE route_id = ?', [collectorId, route.route_id]);
    return { message: collectorId ? 'Collector assigned' : 'Collector removed' };
}));

// ---------- Partner shops ----------
router.get('/partners', wrap('partners', () => getAll(`
    SELECT p.id, p.code, p.name, p.category, p.area, p.is_active, p.created_at,
      (SELECT COUNT(*) FROM vouchers v WHERE v.partner_id = p.id AND v.status = 'claimed') AS claimed,
      (SELECT COALESCE(SUM(rupees),0) FROM vouchers v WHERE v.partner_id = p.id AND v.status = 'claimed' AND v.settled = 0) AS owed,
      (SELECT COALESCE(SUM(rupees),0) FROM vouchers v WHERE v.partner_id = p.id AND v.status = 'claimed') AS total
    FROM partners p ORDER BY p.is_active DESC, p.name`)));

router.post('/partners', wrap('partner create', async (req) => {
    const name = String(req.body.name || '').trim().slice(0, 120);
    const category = String(req.body.category || '').trim().slice(0, 40) || null;
    const area = String(req.body.area || '').trim().slice(0, 60) || null;
    if (!name) throw badRequest('Shop name is required');
    const bcrypt = require('bcryptjs');
    const crypto = require('crypto');
    const letters = (name.replace(/[^A-Za-z]/g, '').toUpperCase() + 'SHOP').slice(0, 4);
    let code;
    for (let i = 0; i < 20 && !code; i++) {
        const c = 'P-' + letters + '-' + crypto.randomInt(100, 1000);
        if (!(await getOne('SELECT id FROM partners WHERE code = ?', [c]))) code = c;
    }
    const pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await runQuery('INSERT INTO partners (code, name, category, area, pin_hash) VALUES (?, ?, ?, ?, ?)',
        [code, name, category, area, await bcrypt.hash(pin, 10)]);
    return { message: 'Partner added', code, pin };
}));

router.post('/partners/:id/reset-pin', wrap('partner pin', async (req) => {
    const p = await getOne('SELECT id FROM partners WHERE id = ?', [Number(req.params.id)]);
    if (!p) throw badRequest('Partner not found', 404);
    const pin = String(require('crypto').randomInt(0, 1000000)).padStart(6, '0');
    await runQuery('UPDATE partners SET pin_hash = ? WHERE id = ?', [await require('bcryptjs').hash(pin, 10), p.id]);
    return { message: 'New PIN issued', pin };
}));

router.post('/partners/:id/toggle', wrap('partner toggle', async (req) => {
    const r = await runQuery('UPDATE partners SET is_active = 1 - is_active WHERE id = ?', [Number(req.params.id)]);
    if (!r.changes) throw badRequest('Partner not found', 404);
    return { message: 'Updated' };
}));

// Mark every claimed, unsettled voucher for a partner as paid out
router.post('/partners/:id/settle', wrap('partner settle', async (req) => {
    const id = Number(req.params.id);
    const due = await getOne("SELECT COUNT(*) AS n, COALESCE(SUM(rupees),0) AS rupees FROM vouchers WHERE partner_id = ? AND status = 'claimed' AND settled = 0", [id]);
    await runQuery("UPDATE vouchers SET settled = 1 WHERE partner_id = ? AND status = 'claimed' AND settled = 0", [id]);
    return { message: 'Settled ' + due.n + ' vouchers', rupees: due.rupees };
}));

// Credit liability: what the programme owes
router.get('/liability', wrap('liability', async () => {
    const rate = require('../config/config').creditRules.toRupeeRate;
    const wallets = await getOne('SELECT COALESCE(SUM(balance),0) AS credits FROM credits');
    const open = await getOne("SELECT COALESCE(SUM(rupees),0) AS rupees, COUNT(*) AS n FROM vouchers WHERE status = 'issued'");
    const owed = await getOne("SELECT COALESCE(SUM(rupees),0) AS rupees FROM vouchers WHERE status = 'claimed' AND settled = 0");
    const paid = await getOne("SELECT COALESCE(SUM(rupees),0) AS rupees FROM vouchers WHERE status = 'claimed' AND settled = 1");
    return {
        walletCredits: wallets.credits, walletRupees: +(wallets.credits * rate).toFixed(2),
        openVouchers: open.n, openVoucherRupees: open.rupees,
        owedToPartners: owed.rupees, paidToPartners: paid.rupees,
        totalExposure: +(wallets.credits * rate + open.rupees + owed.rupees).toFixed(2)
    };
}));

// ---------- Disputes & missed pickups ----------
router.get('/issues', wrap('issues', (req) => {
    const status = ['open', 'resolved', 'rejected'].includes(req.query.status) ? req.query.status : 'open';
    return getAll(`
        SELECT i.id, i.kind, i.message, i.status, i.resolution, i.created_at, i.resolved_at,
               h.household_id, h.address, h.area, u.name,
               p.id AS pickup_id, p.pickup_date, p.quality_rating, p.credits_earned, p.gps_distance_m,
               p.wet_waste_kg, p.dry_waste_kg, p.recyclables_kg, p.ewaste_kg, c.name AS collector
        FROM issues i JOIN households h ON h.id = i.household_id LEFT JOIN users u ON u.id = i.user_id
        LEFT JOIN waste_pickups p ON p.id = i.pickup_id LEFT JOIN users c ON c.id = p.collector_id
        WHERE i.status = ? ORDER BY i.id DESC LIMIT 100`, [status]);
}));

// Resolve: optionally credit the household (goodwill or corrected rating)
router.post('/issues/:id/resolve', wrap('issue resolve', async (req) => {
    const issue = await getOne("SELECT * FROM issues WHERE id = ? AND status = 'open'", [Number(req.params.id)]);
    if (!issue) throw badRequest('Issue not found or already closed', 404);
    const action = req.body.action === 'reject' ? 'rejected' : 'resolved';
    const note = String(req.body.note || '').trim().slice(0, 300) || null;
    const credits = Math.max(0, Math.min(500, parseInt(req.body.credits) || 0));
    if (action === 'resolved' && credits > 0 && issue.user_id) {
        await require('../models/Credit').addCredits(issue.user_id, credits, 'Adjustment for ' + (issue.kind === 'missed' ? 'missed pickup' : 'disputed pickup #' + issue.pickup_id), issue.id);
    }
    await runQuery('UPDATE issues SET status = ?, resolution = ?, resolved_at = CURRENT_TIMESTAMP WHERE id = ?',
        [action, (note || '') + (credits && action === 'resolved' ? ' (+' + credits + ' credits)' : ''), issue.id]);
    return { message: action === 'resolved' ? 'Resolved' : 'Rejected' };
}));

// Pickups recorded far from the household's GPS location
router.get('/flags', wrap('flags', () => getAll(`
    SELECT p.id, p.pickup_date, p.gps_distance_m, p.credits_earned, h.household_id, h.address, c.name AS collector
    FROM waste_pickups p JOIN households h ON h.id = p.household_id JOIN users c ON c.id = p.collector_id
    WHERE p.gps_distance_m > 150 ORDER BY p.id DESC LIMIT 50`)));

// Create citizen + household + wallet in one step
router.post('/household/create', wrap('household create', async (req) => {
    const { name, phone, address, area, ward, latitude, longitude } = req.body;
    if (!name || !phone || !address || !area) {
        throw Object.assign(new Error('Name, phone, address and area are required'), { status: 400 });
    }
    if (await User.findByPhone(phone)) {
        throw Object.assign(new Error('Phone already registered'), { status: 409 });
    }
    const userId = await User.create({ name, phone, role: 'citizen' });
    const householdId = await Household.generateHouseholdId(area);
    await Household.create({
        householdId, userId, address, area, ward: ward || 'Ward 1',
        latitude: latitude ?? null, longitude: longitude ?? null
    });
    await Credit.createWallet(userId);
    return { message: 'Household created', householdId, userId };
}));

module.exports = router;
