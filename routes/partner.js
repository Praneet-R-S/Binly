const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('../config/config');
const { runQuery, getOne, getAll } = require('../config/database');
const auth = require('../middleware/auth');
const roleCheck = require('../middleware/roleCheck');
const rateLimit = require('../middleware/rateLimit');

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many attempts. Try again in 15 minutes.' });
const claimLimiter = rateLimit({ windowMs: 60 * 1000, max: 30, key: (req) => `claim:${req.user && req.user.id}`, message: 'Too many lookups. Wait a minute.' });

// POST /api/partner/login  { code, pin }
router.post('/login', loginLimiter, async (req, res) => {
    try {
        const code = String(req.body.code || '').trim().toUpperCase();
        const pin = String(req.body.pin || '');
        const p = code && await getOne('SELECT * FROM partners WHERE code = ? AND is_active = 1', [code]);
        if (!p || !(await bcrypt.compare(pin, p.pin_hash))) return res.status(401).json({ error: 'Wrong shop code or PIN' });
        const token = jwt.sign({ id: p.id, role: 'partner' }, config.jwt.secret, { expiresIn: '7d' });
        res.json({ token, partner: { role: 'partner', id: p.id, code: p.code, name: p.name, area: p.area, category: p.category } });
    } catch (e) {
        console.error('Partner login error:', e);
        res.status(500).json({ error: 'Login failed' });
    }
});

router.use(auth, roleCheck(['partner']));

const findVoucher = (code, partnerId) => getOne(`
    SELECT v.*, u.name AS customer FROM vouchers v JOIN users u ON u.id = v.user_id
    WHERE v.code = ? AND v.partner_id = ?`, [code, partnerId]);

// GET /api/partner/voucher/:code — check before accepting
router.get('/voucher/:code', claimLimiter, async (req, res) => {
    const v = await findVoucher(String(req.params.code).trim().toUpperCase(), req.user.id);
    if (!v) return res.status(404).json({ error: 'No voucher with that code for your shop' });
    const expired = v.status === 'issued' && new Date(v.expires_at.replace(' ', 'T') + 'Z') <= new Date();
    res.json({
        code: v.code, credits: v.credits, rupees: v.rupees, customer: v.customer.split(' ')[0],
        status: expired ? 'expired' : v.status, expiresAt: v.expires_at, claimedAt: v.claimed_at
    });
});

// POST /api/partner/claim { code }
router.post('/claim', claimLimiter, async (req, res) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const r = await runQuery(
        `UPDATE vouchers SET status = 'claimed', claimed_at = CURRENT_TIMESTAMP
         WHERE code = ? AND partner_id = ? AND status = 'issued' AND expires_at > datetime('now')`,
        [code, req.user.id]
    );
    if (r.changes !== 1) {
        const v = await findVoucher(code, req.user.id);
        if (!v) return res.status(404).json({ error: 'No voucher with that code for your shop' });
        return res.status(409).json({ error: v.status === 'claimed' ? 'Already used' : v.status === 'cancelled' ? 'Cancelled by the customer' : 'Expired' });
    }
    const v = await findVoucher(code, req.user.id);
    res.json({ message: 'Voucher accepted', code, rupees: v.rupees, credits: v.credits });
});

// GET /api/partner/summary
router.get('/summary', async (req, res) => {
    const id = req.user.id;
    const totals = await getOne(`
        SELECT COUNT(*) AS claimed, COALESCE(SUM(rupees),0) AS rupees,
               COALESCE(SUM(CASE WHEN settled = 0 THEN rupees END),0) AS owed
        FROM vouchers WHERE partner_id = ? AND status = 'claimed'`, [id]);
    const today = await getOne(`
        SELECT COUNT(*) AS n, COALESCE(SUM(rupees),0) AS rupees FROM vouchers
        WHERE partner_id = ? AND status = 'claimed' AND DATE(claimed_at, '+330 minutes') = DATE('now', '+330 minutes')`, [id]);
    const recent = await getAll(`
        SELECT v.code, v.rupees, v.credits, v.claimed_at, v.settled, u.name AS customer
        FROM vouchers v JOIN users u ON u.id = v.user_id
        WHERE v.partner_id = ? AND v.status = 'claimed' ORDER BY v.claimed_at DESC LIMIT 200`, [id]);
    res.json({ ...totals, today, recent: recent.map((r) => ({ ...r, customer: r.customer.split(' ')[0] })) });
});

module.exports = router;
