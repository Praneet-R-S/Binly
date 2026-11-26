// Fixed-window rate limiter. Counts are saved to disk so a restart doesn't wipe lockouts.
// For several server processes, swap the store for Redis.
const fs = require('fs');
const path = require('path');
const FILE = process.env.RATE_LIMIT_FILE || path.join(path.dirname(process.env.DATABASE_PATH || './database/binly.db'), 'ratelimit.json');
let store = {};
try { store = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) {}
const save = () => {
    const now = Date.now();
    for (const name of Object.keys(store)) for (const k of Object.keys(store[name])) if (store[name][k].reset <= now) delete store[name][k];
    try { fs.writeFileSync(FILE, JSON.stringify(store)); } catch (e) {}
};
setInterval(save, 15000).unref();
process.once('exit', save);
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { save(); process.exit(0); });

let n = 0;
module.exports = function rateLimit({ windowMs, max, key = (req) => req.ip, message = 'Too many requests, try again later', name }) {
    const id = name || 'limiter' + n++;
    const hits = (store[id] = store[id] || {});
    return (req, res, next) => {
        const k = key(req);
        const now = Date.now();
        let entry = hits[k];
        if (!entry || entry.reset <= now) entry = hits[k] = { count: 0, reset: now + windowMs };
        entry.count++;
        if (entry.count > max) {
            res.set('Retry-After', Math.ceil((entry.reset - now) / 1000));
            return res.status(429).json({ error: message });
        }
        next();
    };
};
