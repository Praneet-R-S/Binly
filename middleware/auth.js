const jwt = require('jsonwebtoken');
const config = require('../config/config');
const { getOne } = require('../config/database');

// Verifies the JWT, and for user accounts checks it hasn't been revoked
// (token_version bumps on sign-out, account deletion or deactivation).
module.exports = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'No token provided' });
    }
    let decoded;
    try {
        decoded = jwt.verify(authHeader.substring(7), config.jwt.secret);
    } catch (error) {
        return res.status(401).json({ error: error.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token' });
    }
    try {
        if (decoded.role === 'partner') {
            const p = await getOne('SELECT id FROM partners WHERE id = ? AND is_active = 1', [decoded.id]);
            if (!p) return res.status(401).json({ error: 'Shop account disabled' });
        } else {
            const u = await getOne('SELECT token_version, is_active, role FROM users WHERE id = ?', [decoded.id]);
            if (!u || !u.is_active || u.role !== decoded.role || (u.token_version || 0) !== (decoded.tv || 0)) {
                return res.status(401).json({ error: 'Session ended. Please sign in again.' });
            }
        }
        req.user = { id: decoded.id, role: decoded.role };
        next();
    } catch (error) {
        console.error('Auth middleware error:', error);
        res.status(500).json({ error: 'Authentication failed' });
    }
};
