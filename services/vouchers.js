const crypto = require('crypto');
const { runQuery, getOne, getAll } = require('../config/database');
const Credit = require('../models/Credit');
const config = require('../config/config');

const VALID_DAYS = 30;
// No 0/O/1/I to avoid misreading at the counter
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => {
    const pick = () => Array.from(crypto.randomBytes(4), (b) => ALPHABET[b % ALPHABET.length]).join('');
    return `BN-${pick()}-${pick()}`;
};

async function issue(userId, partnerId, credits) {
    const partner = await getOne('SELECT * FROM partners WHERE id = ? AND is_active = 1', [partnerId]);
    if (!partner) throw Object.assign(new Error('Choose a partner shop'), { status: 400 });

    let code;
    for (let i = 0; i < 10 && !code; i++) {
        const c = newCode();
        if (!(await getOne('SELECT id FROM vouchers WHERE code = ?', [c]))) code = c;
    }
    const rupees = +(credits * config.creditRules.toRupeeRate).toFixed(2);

    // Deduct first (atomic, fails on insufficient balance), then create the voucher
    await Credit.deductCredits(userId, credits, `Voucher ${code} · ${partner.name}`);
    await runQuery(
        `INSERT INTO vouchers (code, user_id, partner_id, credits, rupees, expires_at)
         VALUES (?, ?, ?, ?, ?, datetime('now', ?))`,
        [code, userId, partner.id, credits, rupees, `+${VALID_DAYS} days`]
    );
    return { code, credits, rupees, partner: partner.name, validDays: VALID_DAYS };
}

// Household cancels an unclaimed voucher (or it has expired): credits go back
async function cancel(userId, code) {
    const v = await getOne("SELECT * FROM vouchers WHERE code = ? AND user_id = ? AND status = 'issued'", [code, userId]);
    if (!v) throw Object.assign(new Error('Voucher not found or already used'), { status: 404 });
    const r = await runQuery("UPDATE vouchers SET status = 'cancelled' WHERE id = ? AND status = 'issued'", [v.id]);
    if (r.changes !== 1) throw Object.assign(new Error('Voucher already used'), { status: 409 });
    await Credit.addCredits(userId, v.credits, `Refund for voucher ${v.code}`, v.id);
    return { refunded: v.credits };
}

// Auto-refund expired vouchers
async function expireOld() {
    const old = await getAll("SELECT * FROM vouchers WHERE status = 'issued' AND expires_at <= datetime('now')");
    for (const v of old) {
        const r = await runQuery("UPDATE vouchers SET status = 'cancelled' WHERE id = ? AND status = 'issued'", [v.id]);
        if (r.changes === 1) await Credit.addCredits(v.user_id, v.credits, `Expired voucher ${v.code} refunded`, v.id);
    }
    return old.length;
}

const listForUser = (userId) => getAll(`
    SELECT v.code, v.credits, v.rupees, v.status, v.created_at, v.expires_at, v.claimed_at, p.name AS partner
    FROM vouchers v JOIN partners p ON p.id = v.partner_id WHERE v.user_id = ? ORDER BY v.id DESC LIMIT 50`, [userId]);

module.exports = { issue, cancel, expireOld, listForUser, VALID_DAYS };
