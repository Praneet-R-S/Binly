// Copies the SQLite database to ./backups/binly-YYYY-MM-DD.db using SQLite's online backup
// (safe while the server is running). Keeps the newest 14 copies.
// Run manually: npm run backup   — the server also runs it once a day.
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const DB = process.env.DATABASE_PATH || './database/binly.db';
const DIR = process.env.BACKUP_DIR || './backups';
const KEEP = parseInt(process.env.BACKUP_KEEP) || 14;

function backup() {
    return new Promise((resolve, reject) => {
        fs.mkdirSync(DIR, { recursive: true });
        const day = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
        const out = path.join(DIR, `binly-${day}.db`);
        const src = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (err) => {
            if (err) return reject(err);
            src.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`, (e) => {
                src.close();
                if (e && !/exists/.test(e.message)) return reject(e);
                const old = fs.readdirSync(DIR).filter((f) => /^binly-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse().slice(KEEP);
                old.forEach((f) => fs.unlinkSync(path.join(DIR, f)));
                resolve(out);
            });
        });
    });
}

if (require.main === module) {
    backup().then((f) => { console.log('Backup written:', f); }).catch((e) => { console.error('Backup failed:', e.message); process.exit(1); });
}
module.exports = backup;
