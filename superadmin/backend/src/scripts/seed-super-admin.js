require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');

const connectDB = require('../config/db');
const SuperAdmin = require('../models/SuperAdmin');

const seedSuperAdmin = async () => {
  try {
    await connectDB();

    // Check if super admin exists
    const existing = await SuperAdmin.findOne({ email: 'admin@saga-platform.in' });
    if (existing) {
      console.log('✓ Super admin already exists');
      process.exit(0);
    }

    // Create super admin with full permissions
    const password = 'Admin@123456'; // Change in production!
    const hashedPassword = await bcrypt.hash(password, 10);

    const superAdmin = new SuperAdmin({
      id: uuidv4(),
      email: 'admin@saga-platform.in',
      password: hashedPassword,
      full_name: 'SAGA Platform Admin',
      is_active: true,
      permissions: {
        manage_political_tenants: true,
        manage_police_tenants: true,
        manage_super_admins: true,
        view_analytics: true
      }
    });

    await superAdmin.save();

    console.log('\n✓ Super Admin created successfully\n');
    console.log('════════════════════════════════════════');
    console.log('Super Admin Credentials:');
    console.log('════════════════════════════════════════');
    console.log(`Email: admin@saga-platform.in`);
    console.log(`Password: ${password}`);
    console.log('════════════════════════════════════════');
    console.log('\n⚠️  IMPORTANT ACTIONS:');
    console.log('   1. Change this password IMMEDIATELY in production');
    console.log('   2. Store credentials in secure password manager');
    console.log('   3. Enable 2FA when available\n');

    process.exit(0);
  } catch (error) {
    console.error('✗ Error seeding super admin:', error);
    process.exit(1);
  }
};

seedSuperAdmin();
