const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('../config/config');
const { runQuery, getOne } = require('../config/database');
const User = require('../models/user');
const Household = require('../models/Household');
const Credit = require('../models/Credit');
const auth = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const { sendSms } = require('../services/sms');

const OTP_TTL_MIN = 5;
const OTP_MAX_ATTEMPTS = 5;
const PHONE_RE = /^\+?\d{10,13}$/;

const ipLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: 'Too many attempts. Try again in 15 minutes.' });
const otpSendLimiter = rateLimit({
    windowMs: 10 * 60 * 1000, max: 3,
    key: (req) => `otp:${req.body && req.body.phone}`,
    message: 'Too many OTP requests for this number. Try again in 10 minutes.'
});

const generateToken = (user) =>
    jwt.sign({ id: user.id, role: user.role, tv: user.token_version || 0 }, config.jwt.secret, { expiresIn: config.jwt.expiresIn });

const publicUser = (u) => ({ id: u.id, name: u.name, role: u.role, phone: u.phone, email: u.email });

const issue = async (res, user, message = 'Login successful') => {
    await User.updateLastLogin(user.id);
    res.json({ message, token: generateToken(user), user: publicUser(user) });
};

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

router.use(ipLimiter);

// POST /api/auth/login — admin: email+password; citizen/collector: phone → sends OTP
router.post('/login', async (req, res, next) => {
    try {
        const { phone, email, password, role } = req.body;

        if (role === 'admin' || email) {
            const user = typeof email === 'string' && await User.findByEmail(email.trim());
            if (!user || !user.password_hash || typeof password !== 'string' ||
                !(await User.verifyPassword(password, user.password_hash))) {
                return res.status(401).json({ error: 'Invalid credentials' });
            }
            if (user.role !== 'admin') return res.status(403).json({ error: 'Not a ward office account' });
            return issue(res, user);
        }
        next();
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ error: 'Login failed' });
    }
}, otpSendLimiter, async (req, res) => {
    try {
        const phone = clean(req.body.phone, 15);
        if (!phone || !PHONE_RE.test(phone)) return res.status(400).json({ error: 'Valid phone required' });

        const user = await User.findByPhone(phone);
        // Same response whether or not the account exists (prevents phone-number enumeration)
        if (user) {
            const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
            await runQuery('DELETE FROM otps WHERE phone = ?', [phone]);
            await runQuery(
                `INSERT INTO otps (phone, code_hash, expires_at) VALUES (?, ?, datetime('now', ?))`,
                [phone, await bcrypt.hash(code, 8), `+${OTP_TTL_MIN} minutes`]
            );
            try {
                await sendSms(phone, `Your Binly login code is ${code}. It expires in ${OTP_TTL_MIN} minutes.`);
            } catch (e) {
                console.error('SMS send failed:', e.message);
                return res.status(503).json({ error: 'Could not send OTP right now' });
            }
        }
        res.json({ message: 'If this number is registered, an OTP has been sent.', otpSent: true });
    } catch (error) {
        console.error('OTP send error:', error);
        res.status(500).json({ error: 'Login failed' });
    }
});

// POST /api/auth/verify-otp
router.post('/verify-otp', async (req, res) => {
    try {
        const phone = clean(req.body.phone, 15);
        const otp = clean(req.body.otp, 6);
        if (!phone || !otp) return res.status(400).json({ error: 'Phone and OTP required' });

        const row = await getOne(
            `SELECT * FROM otps WHERE phone = ? AND expires_at > datetime('now')`, [phone]
        );
        if (!row || row.attempts >= OTP_MAX_ATTEMPTS) {
            return res.status(401).json({ error: 'OTP expired or not requested. Request a new one.' });
        }
        if (!(await bcrypt.compare(otp, row.code_hash))) {
            await runQuery('UPDATE otps SET attempts = attempts + 1 WHERE id = ?', [row.id]);
            return res.status(401).json({ error: 'Invalid OTP' });
        }
        await runQuery('DELETE FROM otps WHERE phone = ?', [phone]);

        const user = await User.findByPhone(phone);
        if (!user) return res.status(401).json({ error: 'Invalid OTP' });
        // Each portal only accepts its own role
        const portalRole = req.body.role;
        if (portalRole && portalRole !== user.role) {
            const names = { citizen: 'Household', collector: 'Collector', admin: 'Ward office' };
            return res.status(403).json({ error: `This number is registered as ${names[user.role]}. Use the ${names[user.role]} portal.` });
        }
        return issue(res, user);
    } catch (error) {
        console.error('OTP error:', error);
        res.status(500).json({ error: 'OTP verification failed' });
    }
});

// POST /api/auth/register (citizens and collectors; admins are created by the seed script)
router.post('/register', async (req, res) => {
    try {
        const name = clean(req.body.name, 80);
        const phone = clean(req.body.phone, 15);
        const email = clean(req.body.email, 120) || null;
        const address = clean(req.body.address, 200);
        const area = clean(req.body.area, 60);
        const ward = clean(req.body.ward, 30) || 'Ward 1';
        const { role } = req.body;

        if (!name || !['citizen', 'collector'].includes(role)) {
            return res.status(400).json({ error: 'Valid name and role (citizen or collector) required' });
        }
        if (!phone || !PHONE_RE.test(phone)) return res.status(400).json({ error: 'Valid phone required' });
        if (role === 'citizen' && (!address || !area)) {
            return res.status(400).json({ error: 'Address and area required for citizens' });
        }
        if (await User.findByPhone(phone)) return res.status(409).json({ error: 'Phone already registered' });
        if (email && await User.findByEmail(email)) return res.status(409).json({ error: 'Email already registered' });

        // Phone accounts log in by OTP only; no password stored
        const id = await User.create({ name, phone, email, password: null, role });

        if (role === 'citizen') {
            const householdId = await Household.generateHouseholdId(area);
            await Household.create({ householdId, userId: id, address, area, ward });
            await Credit.createWallet(id);
        }

        res.json({ message: 'Registered successfully. Log in with an OTP sent to your phone.', registered: true });
    } catch (error) {
        console.error('Register error:', error);
        res.status(500).json({ error: 'Registration failed' });
    }
});

// POST /api/auth/logout — revokes every session for this user
router.post('/logout', auth, async (req, res) => {
    if (req.user.role !== 'partner') await runQuery('UPDATE users SET token_version = COALESCE(token_version, 0) + 1 WHERE id = ?', [req.user.id]);
    res.json({ message: 'Signed out' });
});

// POST /api/auth/change-password (admin accounts)
router.post('/change-password', auth, async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        if (typeof newPassword !== 'string' || newPassword.length < 10) {
            return res.status(400).json({ error: 'New password must be at least 10 characters' });
        }
        const user = await User.findById(req.user.id);
        if (!user || !user.password_hash || typeof currentPassword !== 'string' ||
            !(await User.verifyPassword(currentPassword, user.password_hash))) {
            return res.status(401).json({ error: 'Current password is incorrect' });
        }
        await runQuery('UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 0) + 1 WHERE id = ?', [await bcrypt.hash(newPassword, 10), user.id]);
        const fresh = await User.findById(user.id);
        res.json({ message: 'Password changed', token: generateToken(fresh) });
    } catch (error) {
        console.error('Change password error:', error);
        res.status(500).json({ error: 'Failed to change password' });
    }
});

module.exports = router;
