const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const roleCheck = require('../middleware/roleCheck');
const Household = require('../models/Household');
const Credit = require('../models/Credit');
const Pickup = require('../models/Pickup');
const aiClassifier = require('../services/aiClassifier');
const vouchers = require('../services/vouchers');
const { getAll, getOne, runQuery } = require('../config/database');
const rateLimit = require('../middleware/rateLimit');
const classifyLimiter = rateLimit({ windowMs: 60 * 1000, max: 10, key: (req) => `classify:${req.user.id}`, message: 'Too many classifications. Wait a minute.' });

// All citizen routes require authentication
router.use(auth);
router.use(roleCheck(['citizen']));

// GET /api/citizen/dashboard
router.get('/dashboard', async (req, res) => {
    try {
        const userId = req.user.id;
        
        // Get household
        const household = await Household.findByUserId(userId);
        if (!household) {
            return res.status(404).json({ error: 'Household not found' });
        }
        
        // Get credit balance
        const credits = await Credit.getBalance(userId);
        
        // Get today's pickups
        const latest = await Pickup.getByHousehold(household.id, 1);
        const todayStatus = !latest.length ? 'YELLOW' : latest[0].quality_rating === 'good' && !latest[0].contamination_detected ? 'GREEN' : latest[0].quality_rating === 'poor' ? 'RED' : 'YELLOW';
        
        // Get monthly stats
        const monthlyPickups = { length: (await getOne("SELECT COUNT(*) AS n FROM waste_pickups WHERE household_id = ? AND pickup_date >= datetime('now', '+330 minutes', 'start of month', '-330 minutes')", [household.id])).n };
        
        res.json({
            status: todayStatus,
            credits: credits ? credits.balance : 0,
            creditValue: credits ? (credits.balance * 0.5).toFixed(2) : '0.00',
            monthlyPickups: monthlyPickups.length,
            household: {
                id: household.household_id,
                address: household.address,
                area: household.area
            }
        });
    } catch (error) {
        console.error('Dashboard error:', error);
        res.status(500).json({ error: 'Failed to load dashboard' });
    }
});

// POST /api/citizen/classify-waste
router.post('/classify-waste', classifyLimiter, async (req, res) => {
    try {
        const { imageData } = req.body;
        
        if (typeof imageData !== 'string' || !imageData) {
            return res.status(400).json({ error: 'Image data required' });
        }
        
        // Call AI classifier service
        const classification = await aiClassifier.classifyWaste(imageData);
        
        res.json(classification);
    } catch (error) {
        console.error('Classification error:', error.message);
        res.status(error.status || 500).json({ error: error.message || 'Classification failed' });
    }
});

// GET /api/citizen/qr-code
router.get('/qr-code', async (req, res) => {
    try {
        const userId = req.user.id;
        const household = await Household.findByUserId(userId);
        
        if (!household) {
            return res.status(404).json({ error: 'Household not found' });
        }
        
        res.json({
            householdId: household.household_id,
            qrCode: household.qr_code,
            address: household.address,
            area: household.area,
            ward: household.ward
        });
    } catch (error) {
        console.error('QR code error:', error);
        res.status(500).json({ error: 'Failed to get QR code' });
    }
});

// GET /api/citizen/wallet
router.get('/wallet', async (req, res) => {
    try {
        const userId = req.user.id;
        
        const balance = await Credit.getBalance(userId);
        const transactions = await Credit.getTransactions(userId, 20);
        
        res.json({
            balance: balance ? balance.balance : 0,
            totalEarned: balance ? balance.total_earned : 0,
            totalRedeemed: balance ? balance.total_redeemed : 0,
            rupeeValue: balance ? (balance.balance * 0.5).toFixed(2) : '0.00',
            transactions: transactions.map(t => ({
                type: t.transaction_type,
                amount: t.amount,
                description: t.description,
                date: t.transaction_date
            }))
        });
    } catch (error) {
        console.error('Wallet error:', error);
        res.status(500).json({ error: 'Failed to load wallet' });
    }
});

// GET /api/citizen/partners — shops that accept vouchers
router.get('/partners', async (req, res) => {
    const household = await Household.findByUserId(req.user.id);
    const rows = await getAll('SELECT id, name, category, area FROM partners WHERE is_active = 1 ORDER BY (area = ?) DESC, name', [household ? household.area : '']);
    res.json(rows);
});

// POST /api/citizen/redeem-credits { amount, partnerId } -> voucher code to show at the shop
router.post('/redeem-credits', async (req, res) => {
    try {
        const amount = Number(req.body.amount);
        const MAX_REDEEM = 5000;
        if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_REDEEM) {
            return res.status(400).json({ error: 'Amount must be a whole number between 1 and ' + MAX_REDEEM });
        }
        const v = await vouchers.issue(req.user.id, Number(req.body.partnerId), amount);
        res.json({ message: 'Voucher created', amountRedeemed: amount, rupeeValue: v.rupees.toFixed(2), voucher: v });
    } catch (error) {
        res.status(error.status || 400).json({ error: error.message || 'Redemption failed' });
    }
});

// GET /api/citizen/vouchers
router.get('/vouchers', async (req, res) => {
    await vouchers.expireOld().catch(() => {});
    res.json(await vouchers.listForUser(req.user.id));
});

// POST /api/citizen/vouchers/:code/cancel — refund an unused voucher
router.post('/vouchers/:code/cancel', async (req, res) => {
    try { res.json(await vouchers.cancel(req.user.id, String(req.params.code).toUpperCase())); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// GET /api/citizen/vouchers/:code/qr — QR for the shop to scan
router.get('/vouchers/:code/qr', async (req, res) => {
    const v = await getOne("SELECT code FROM vouchers WHERE code = ? AND user_id = ?", [String(req.params.code).toUpperCase(), req.user.id]);
    if (!v) return res.status(404).json({ error: 'Voucher not found' });
    res.json({ qr: await require('qrcode').toDataURL(v.code, { margin: 1, width: 280 }) });
});

// GET /api/citizen/issues
router.get('/issues', async (req, res) => {
    res.json(await getAll('SELECT id, pickup_id, kind, message, status, resolution, created_at, resolved_at FROM issues WHERE user_id = ? ORDER BY id DESC LIMIT 30', [req.user.id]));
});

// POST /api/citizen/issues { kind: 'dispute'|'missed', pickupId?, message }
router.post('/issues', async (req, res) => {
    try {
        const kind = req.body.kind;
        const message = String(req.body.message || '').trim().slice(0, 500);
        if (!['dispute', 'missed'].includes(kind)) return res.status(400).json({ error: 'Unknown issue type' });
        const household = await Household.findByUserId(req.user.id);
        if (!household) return res.status(404).json({ error: 'Household not found' });
        let pickupId = null;
        if (kind === 'dispute') {
            const p = await getOne("SELECT id FROM waste_pickups WHERE id = ? AND household_id = ? AND pickup_date >= datetime('now', '-7 days')", [Number(req.body.pickupId), household.id]);
            if (!p) return res.status(400).json({ error: 'You can dispute pickups from the last 7 days only' });
            if (await getOne("SELECT id FROM issues WHERE pickup_id = ? AND kind = 'dispute'", [p.id])) return res.status(409).json({ error: 'This pickup is already disputed' });
            if (!message) return res.status(400).json({ error: 'Tell us what was wrong' });
            pickupId = p.id;
        } else if (await getOne("SELECT id FROM issues WHERE household_id = ? AND kind = 'missed' AND DATE(created_at, '+330 minutes') = DATE('now', '+330 minutes')", [household.id])) {
            return res.status(409).json({ error: 'You already reported a missed pickup today' });
        }
        const r = await runQuery('INSERT INTO issues (user_id, household_id, pickup_id, kind, message) VALUES (?, ?, ?, ?, ?)', [req.user.id, household.id, pickupId, kind, message || null]);
        res.json({ message: kind === 'missed' ? 'Missed pickup reported to the ward office' : 'Dispute sent to the ward office', id: r.id });
    } catch (e) {
        console.error('Issue error:', e);
        res.status(500).json({ error: 'Could not submit' });
    }
});

// GET /api/citizen/export — everything held about this household (DPDP right of access)
router.get('/export', async (req, res) => {
    const id = req.user.id;
    const household = await Household.findByUserId(id);
    const data = {
        exportedAt: new Date().toISOString(),
        user: await getOne('SELECT id, name, phone, email, role, created_at, last_login FROM users WHERE id = ?', [id]),
        household: household && { ...household, qr_code: undefined },
        wallet: await Credit.getBalance(id),
        transactions: await getAll('SELECT * FROM credit_transactions WHERE user_id = ? ORDER BY id', [id]),
        pickups: household ? await getAll('SELECT * FROM waste_pickups WHERE household_id = ? ORDER BY id', [household.id]) : [],
        vouchers: await vouchers.listForUser(id),
        issues: await getAll('SELECT * FROM issues WHERE user_id = ?', [id]),
    };
    res.set('Content-Disposition', 'attachment; filename="binly-my-data.json"').json(data);
});

// DELETE /api/citizen/account — erase personal data, keep anonymous pickup stats for ward reports
router.delete('/account', async (req, res) => {
    try {
        const id = req.user.id;
        const household = await Household.findByUserId(id);
        await runQuery("UPDATE vouchers SET status = 'cancelled' WHERE user_id = ? AND status = 'issued'", [id]);
        if (household) await runQuery("UPDATE households SET user_id = NULL, address = 'Removed', latitude = NULL, longitude = NULL WHERE id = ?", [household.id]);
        await runQuery('DELETE FROM credits WHERE user_id = ?', [id]);
        await runQuery('DELETE FROM credit_transactions WHERE user_id = ?', [id]);
        await runQuery('UPDATE issues SET message = NULL WHERE user_id = ?', [id]);
        await runQuery("UPDATE users SET name = 'Deleted user', phone = NULL, email = NULL, is_active = 0, token_version = token_version + 1 WHERE id = ?", [id]);
        res.json({ message: 'Your account and personal data have been deleted' });
    } catch (e) {
        console.error('Delete account error:', e);
        res.status(500).json({ error: 'Could not delete account' });
    }
});

// GET /api/citizen/leaderboard
router.get('/leaderboard', async (req, res) => {
    try {
        const userId = req.user.id;
        const household = await Household.findByUserId(userId);
        
        if (!household) {
            return res.status(404).json({ error: 'Household not found' });
        }
        
        const leaderboard = await Credit.getLeaderboard(household.area, 20);
        
        // Find user's rank
        const userRank = leaderboard.findIndex(entry => entry.id === userId) + 1;
        
        res.json({
            leaderboard: leaderboard.map((entry, index) => ({
                rank: index + 1,
                name: entry.id === userId ? entry.name : (entry.name.split(' ')[0] + (entry.name.split(' ')[1] ? ' ' + entry.name.split(' ')[1][0] + '.' : '')),
                credits: entry.total_earned,
                address: entry.id === userId ? entry.address : String(entry.address || '').replace(/^[^,]*,\s*/, '')
            })),
            userRank: userRank || 'Not ranked'
        });
    } catch (error) {
        console.error('Leaderboard error:', error);
        res.status(500).json({ error: 'Failed to load leaderboard' });
    }
});

// GET /api/citizen/history
router.get('/history', async (req, res) => {
    try {
        const household = await Household.findByUserId(req.user.id);
        if (!household) return res.json([]);
        const rows = await Pickup.getByHousehold(household.id, 30);
        const disputed = new Set((await getAll("SELECT pickup_id FROM issues WHERE household_id = ? AND kind = 'dispute'", [household.id])).map((r) => r.pickup_id));
        res.json(rows.map((r) => ({ ...r, disputed: disputed.has(r.id) })));
    } catch (error) {
        console.error('History error:', error);
        res.status(500).json({ error: 'Failed to load history' });
    }
});

// GET /api/citizen/compost-guide
router.get('/compost-guide', async (req, res) => {
    try {
        res.json({
            quickStart: [
                'Choose your container: Use a plastic drum or terracotta pot with holes',
                'Layer the base: Start with coconut coir or dry leaves (5cm)',
                'Add kitchen waste: Vegetable peels, fruit scraps, tea bags',
                'Cover with dry materials: Sawdust, shredded paper, or dry leaves',
                'Mix weekly: Aerate the compost to speed decomposition',
                'Ready in 60-90 days: Dark, crumbly, earthy-smelling compost'
            ],
            canCompost: [
                'Fruit & vegetable scraps',
                'Coffee grounds & tea bags',
                'Eggshells (crushed)',
                'Dry leaves & grass',
                'Shredded newspaper'
            ],
            cannotCompost: [
                'Meat, bones & dairy',
                'Cooked food with oil',
                'Pet waste',
                'Diseased plants',
                'Plastic or metal'
            ],
            troubleshooting: [
                {
                    problem: 'Fruit flies or insects',
                    solution: 'Cover fresh waste with dry leaves immediately. Avoid meat/dairy.'
                },
                {
                    problem: 'Bad smell',
                    solution: 'Too wet. Add more dry materials and mix to aerate.'
                },
                {
                    problem: 'Decomposition too slow',
                    solution: 'Mix more frequently. Chop waste into smaller pieces.'
                }
            ]
        });
    } catch (error) {
        console.error('Compost guide error:', error);
        res.status(500).json({ error: 'Failed to load guide' });
    }
});

module.exports = router;