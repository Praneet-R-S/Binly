const { initDatabase, runQuery, getOne } = require('../config/database');
const bcrypt = require('bcryptjs');

async function seedDatabase() {
    try {
        console.log('Initializing database...');
        await initDatabase();
        console.log('✓ Database tables created');
        
        // Create demo admin user
        const plainAdminPassword = process.env.ADMIN_PASSWORD || require('crypto').randomBytes(12).toString('base64url');
        const adminPassword = await bcrypt.hash(plainAdminPassword, 10);
        await runQuery(`
            INSERT OR IGNORE INTO users (email, password_hash, name, role)
            VALUES ('admin@binly.in', ?, 'Admin User', 'admin')
        `, [adminPassword]);
        console.log('✓ Admin user ensured (admin@binly.in)');
        
        // Create demo citizen
        await runQuery(`
            INSERT OR IGNORE INTO users (phone, name, role)
            VALUES ('9876543210', 'Rajesh Kumar', 'citizen')
        `);
        const citizenId = (await getOne("SELECT id FROM users WHERE phone = '9876543210'")).id;
        
        // Create household for citizen
        const QRCode = require('qrcode');
        const householdId = 'CHN-TNG-45892';
        const qrData = JSON.stringify({ household_id: householdId, user_id: citizenId });
        const qrCode = await QRCode.toDataURL(qrData);
        
        await runQuery(`
            INSERT OR IGNORE INTO households (household_id, user_id, address, area, ward, qr_code, latitude, longitude)
            VALUES (?, ?, '12, Anna Street', 'T. Nagar', 'Ward 1', ?, 13.0418, 80.2341)
        `, [householdId, citizenId, qrCode]);

        // Extra T. Nagar households (no login accounts) so route optimisation has real stops
        const extra = [
            ['CHN-TNG-10001', '4, GN Chetty Road', 13.0450, 80.2405],
            ['CHN-TNG-10002', '18, Usman Road', 13.0389, 80.2330],
            ['CHN-TNG-10003', '7, Pondy Bazaar', 13.0405, 80.2365],
            ['CHN-TNG-10004', '22, Thyagaraya Road', 13.0432, 80.2380],
            ['CHN-TNG-10005', '3, Burkit Road', 13.0362, 80.2372],
            ['CHN-TNG-10006', '9, Venkatnarayana Road', 13.0378, 80.2412],
            ['CHN-TNG-10007', '15, Habibullah Road', 13.0455, 80.2350],
            ['CHN-TNG-10008', '27, North Usman Road', 13.0470, 80.2315],
            ['CHN-TNG-10009', '5, Ranganathan Street', 13.0395, 80.2300],
            ['CHN-TNG-10010', '11, Bazullah Road', 13.0440, 80.2325]
        ];
        for (const [hid, addr, lat, lng] of extra) {
            await runQuery(`
                INSERT OR IGNORE INTO households (household_id, user_id, address, area, ward, qr_code, latitude, longitude)
                VALUES (?, NULL, ?, 'T. Nagar', 'Ward 1', ?, ?, ?)
            `, [hid, addr, await QRCode.toDataURL(JSON.stringify({ household_id: hid })), lat, lng]);
        }
        console.log('✓ Demo households created');
        
        // Create credit wallet
        await runQuery(`
            INSERT OR IGNORE INTO credits (user_id, balance, total_earned)
            VALUES (?, 1247, 3890)
        `, [citizenId]);
        console.log('✓ Credit wallet created');
        
        // Create demo collector
        await runQuery(`
            INSERT OR IGNORE INTO users (phone, name, role)
            VALUES ('9876543211', 'Murugan', 'collector')
        `);
        const collectorId = (await getOne("SELECT id FROM users WHERE phone = '9876543211'")).id;
        console.log('✓ Demo collector created');
        
        // Create demo route
        await runQuery(`
            INSERT OR IGNORE INTO routes (route_id, route_name, collector_id, area, household_count, distance_km, estimated_time_minutes, status)
            VALUES ('TNG-W-04', 'T. Nagar West Route', ?, 'T. Nagar', 11, 0, 0, 'active')
        `, [collectorId]);
        console.log('✓ Demo route created');
        
        // Create sample pickup records
        const hh = await getOne('SELECT id FROM households WHERE household_id = ?', [householdId]);
        const existing = await getOne('SELECT COUNT(*) AS n FROM waste_pickups');
        if (!existing.n) {
            await runQuery(`
                INSERT INTO waste_pickups (
                    household_id, collector_id, pickup_date, wet_waste_kg, dry_waste_kg,
                    recyclables_kg, ewaste_kg, quality_rating, contamination_detected,
                    credits_earned, collector_earnings, bonus_amount
                )
                VALUES (?, ?, datetime('now', '-1 day'), 2.5, 1.2, 0.8, 0, 'good', 0, 45, 45, 9)
            `, [hh.id, collectorId]);
            await runQuery(`INSERT INTO credit_transactions (user_id, transaction_type, amount, description) VALUES (?, 'earned', 45, 'Seed pickup')`, [citizenId]);
        }
        console.log('✓ Sample pickup records created');
        
        console.log('\n=================================');
        console.log('✓ Database initialization complete!');
        console.log('=================================\n');
        console.log('Demo Accounts:');
        console.log(process.env.ADMIN_PASSWORD ? 'Admin: admin@binly.in / (password from ADMIN_PASSWORD)' : `Admin: admin@binly.in / ${plainAdminPassword}  <- shown once (only if the admin was newly created); change it after first login`);
        console.log('Citizen: 9876543210 (OTP printed in server console in dev)');
        console.log('Collector: 9876543211 (OTP printed in server console in dev)');
        console.log('\nYou can now start the server with: npm run dev');
        
        process.exit(0);
    } catch (error) {
        console.error('Database initialization error:', error);
        process.exit(1);
    }
}

seedDatabase();