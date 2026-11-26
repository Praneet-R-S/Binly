const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const roleCheck = require('../middleware/roleCheck');
const { getOne, getAll, runQuery } = require('../config/database');
const routeOptimizer = require('../services/routeOptimizer');
const GPS_REJECT_M = parseInt(process.env.GPS_REJECT_METERS) || 300;
// In production a household with coordinates can only be logged with the collector's location
const REQUIRE_GPS = process.env.REQUIRE_GPS ? process.env.REQUIRE_GPS === 'true' : process.env.NODE_ENV === 'production';
const Household = require('../models/Household');
const Pickup = require('../models/Pickup');
const Credit = require('../models/Credit');
const creditEngine = require('../services/creditEngine');
const config = require('../config/config');

router.use(auth);
router.use(roleCheck(['collector']));

const getRoute = (collectorId) =>
    getOne('SELECT * FROM routes WHERE collector_id = ? ORDER BY id DESC LIMIT 1', [collectorId]);

const sumEarnings = async (collectorId, since) => {
    const row = await getOne(
        `SELECT COUNT(*) AS n, COALESCE(SUM(collector_earnings),0) AS base, COALESCE(SUM(bonus_amount),0) AS bonus
         FROM waste_pickups WHERE collector_id = ? AND pickup_date >= datetime('now', '+330 minutes', ?, '-330 minutes')`,
        [collectorId, since]
    );
    return row;
};

// GET /api/collector/dashboard
router.get('/dashboard', async (req, res) => {
    try {
        const id = req.user.id;
        const route = await getRoute(id);
        const today = await Pickup.getTodayPickups(id);
        const good = today.filter(p => p.quality_rating === 'good').length;
        const earnings = today.reduce((s, p) => s + (p.collector_earnings || 0) + (p.bonus_amount || 0), 0);
        res.json({
            todayPickups: today.length,
            pickupsCompleted: today.length,
            todayEarnings: earnings.toFixed(2),
            qualityScore: today.length ? Math.round((good / today.length) * 100) : 0,
            route: route ? {
                routeId: route.route_id,
                area: route.area,
                household_count: route.household_count,
                totalHouseholds: route.household_count
            } : null
        });
    } catch (error) {
        console.error('Collector dashboard error:', error);
        res.status(500).json({ error: 'Failed to load dashboard' });
    }
});

// GET /api/collector/route
router.get('/route', async (req, res) => {
    try {
        const id = req.user.id;
        const route = await getRoute(id);
        if (!route) return res.json({ routeId: null, completed: [], pending: [] });

        let households = await getAll('SELECT * FROM households WHERE area = ? ORDER BY id', [route.area]);
        if (route.route_sequence) {
            const pos = new Map(JSON.parse(route.route_sequence).map((id, i) => [id, i]));
            households.sort((a, b) => (pos.get(a.household_id) ?? 1e9) - (pos.get(b.household_id) ?? 1e9));
        }
        const done = await getAll(
            `SELECT household_id, quality_rating, collector_earnings, bonus_amount, pickup_date
             FROM waste_pickups WHERE collector_id = ? AND DATE(pickup_date, '+330 minutes') = DATE('now', '+330 minutes')`,
            [id]
        );
        const doneMap = new Map(done.map(d => [d.household_id, d]));
        const toStop = (h) => {
            const d = doneMap.get(h.id);
            return {
                householdId: h.household_id,
                address: h.address,
                area: h.area,
                qualityRating: d ? d.quality_rating : null,
                earnings: d ? ((d.collector_earnings || 0) + (d.bonus_amount || 0)).toFixed(2) : null,
                time: d ? d.pickup_date : null
            };
        };
        res.json({
            routeId: route.route_id,
            completed: households.filter(h => doneMap.has(h.id)).map(toStop),
            pending: households.filter(h => !doneMap.has(h.id)).map(toStop)
        });
    } catch (error) {
        console.error('Route error:', error);
        res.status(500).json({ error: 'Failed to load route' });
    }
});

// POST /api/collector/complete-pickup
router.post('/complete-pickup', async (req, res) => {
    try {
        const b = req.body;
        const household = await Household.findByHouseholdId(String(b.householdId || '').trim());
        if (!household) return res.status(404).json({ error: 'Household not found' });

        const data = {
            wetWasteKg: Math.max(0, parseFloat(b.wetWasteKg) || 0),
            dryWasteKg: Math.max(0, parseFloat(b.dryWasteKg) || 0),
            recyclablesKg: Math.max(0, parseFloat(b.recyclablesKg) || 0),
            ewasteKg: Math.max(0, parseFloat(b.ewasteKg) || 0),
            qualityRating: ['good', 'medium', 'poor'].includes(b.qualityRating) ? b.qualityRating : 'medium',
            contaminationDetected: b.contaminationDetected === true || b.contaminationDetected === 'true'
        };
        const total = data.wetWasteKg + data.dryWasteKg + data.recyclablesKg + data.ewasteKg;
        if (total === 0) {
            return res.status(400).json({ error: 'Enter at least one waste weight' });
        }
        // Household daily waste is a few kg; anything above these caps needs admin review
        const CAPS = { wetWasteKg: 15, dryWasteKg: 10, recyclablesKg: 10, ewasteKg: 5 };
        for (const [k, cap] of Object.entries(CAPS)) {
            if (data[k] > cap) return res.status(400).json({ error: `${k} exceeds the ${cap} kg limit per pickup` });
        }

        // Collector may only record pickups on their own assigned route area
        const route = await getRoute(req.user.id);
        if (!route || route.area !== household.area) {
            return res.status(403).json({ error: 'This household is not on your assigned route' });
        }

        // One pickup per household per day
        const already = await getOne(
            `SELECT id FROM waste_pickups WHERE household_id = ? AND DATE(pickup_date, '+330 minutes') = DATE('now', '+330 minutes')`,
            [household.id]
        );
        if (already) {
            return res.status(409).json({ error: 'A pickup has already been recorded for this household today' });
        }

        // Proof of presence: compare the collector's phone location with the household's
        let gpsDistance = null;
        const lat = parseFloat(b.latitude), lng = parseFloat(b.longitude);
        if (household.latitude != null && household.longitude != null) {
            if (!isNaN(lat) && !isNaN(lng)) {
                gpsDistance = Math.round(routeOptimizer.haversine(
                    { latitude: lat, longitude: lng },
                    { latitude: Number(household.latitude), longitude: Number(household.longitude) }) * 1000);
                if (gpsDistance > GPS_REJECT_M) {
                    return res.status(422).json({ error: `You seem to be ${gpsDistance} m from this house. Record the pickup at the gate.` });
                }
            } else if (REQUIRE_GPS) {
                return res.status(422).json({ error: 'Turn on location to record this pickup' });
            }
        }

        const calc = creditEngine.calculateCredits(data);
        const pickupId = await Pickup.create({
            ...data,
            householdId: household.id,
            collectorId: req.user.id,
            creditsEarned: calc.credits,
            collectorEarnings: calc.collectorEarnings,
            bonusAmount: calc.bonus,
            photoUrl: null
        });
        if (gpsDistance != null) await runQuery('UPDATE waste_pickups SET gps_distance_m = ? WHERE id = ?', [gpsDistance, pickupId]);

        if (household.user_id && calc.credits > 0) {
            await Credit.addCredits(household.user_id, calc.credits, `Pickup #${pickupId}`, pickupId);
        }

        res.json({
            message: 'Pickup recorded',
            pickupId,
            citizenCredits: calc.credits,
            creditsEarned: calc.credits,
            citizenRupees: (calc.credits * config.creditRules.toRupeeRate).toFixed(2),
            totalCollectorPayout: Number(calc.totalCollectorPayout).toFixed(2)
        });
    } catch (error) {
        console.error('Complete pickup error:', error);
        res.status(500).json({ error: 'Failed to record pickup' });
    }
});

// GET /api/collector/wallet
router.get('/wallet', async (req, res) => {
    try {
        const id = req.user.id;
        const [today, week, month] = await Promise.all([
            sumEarnings(id, 'start of day'),
            sumEarnings(id, '-7 days'),
            sumEarnings(id, 'start of month')
        ]);
        res.json({
            today: (today.base + today.bonus).toFixed(2),
            week: (week.base + week.bonus).toFixed(2),
            month: (month.base + month.bonus).toFixed(2),
            pickupsThisMonth: month.n,
            breakdown: { base: month.base.toFixed(2), bonuses: month.bonus.toFixed(2) }
        });
    } catch (error) {
        console.error('Collector wallet error:', error);
        res.status(500).json({ error: 'Failed to load wallet' });
    }
});

module.exports = router;
