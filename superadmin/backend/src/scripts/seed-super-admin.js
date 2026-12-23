require('dotenv').config();
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const connectDB = require('../config/db');
const SuperAdmin = require('../models/SuperAdmin');

// Credentials — overridable via env so production can pass its own without code edits.
const EMAIL = (process.env.SEED_ADMIN_EMAIL || 'superadmin@saga.com').toLowerCase().trim();
// No default password: the operator must supply one (at least 10 characters).
const PASSWORD = process.env.SEED_ADMIN_PASSWORD || '';
const FULL_NAME = process.env.SEED_ADMIN_NAME || 'SAGA Super Admin';

// All modules enabled (political + state + police tenants, the new influencer module,
// and super-admin management). manage_influencers also has a schema default of true.
const PERMISSIONS = {
  manage_political_tenants: true,
  manage_state_tenants: true,
  manage_police_tenants: true,
  manage_influencers: true,
  manage_super_admins: true,
  manage_backups: true,
  view_analytics: true,
};

const seedSuperAdmin = async () => {
  try {
    if (PASSWORD.length < 10) {
      console.error('✗ Set SEED_ADMIN_PASSWORD (at least 10 characters) before seeding.');
      process.exit(1);
    }
    await connectDB();

    const hashedPassword = await bcrypt.hash(PASSWORD, 10);
    const existing = await SuperAdmin.findOne({ email: EMAIL });

    if (existing) {
      // Idempotent: re-running ensures full permissions. The password is reset
      // only when SEED_RESET_PASSWORD=true, so a re-run cannot silently
      // replace a password the admin has since changed.
      if (process.env.SEED_RESET_PASSWORD === 'true') existing.password = hashedPassword;
      existing.full_name = FULL_NAME;
      existing.is_active = true;
      existing.permissions = PERMISSIONS;
      await existing.save();
      console.log(`\n✓ Super admin already existed — permissions refreshed${process.env.SEED_RESET_PASSWORD === 'true' ? ', password reset' : ''}\n`);
    } else {
      await new SuperAdmin({
        id: uuidv4(),
        email: EMAIL,
        password: hashedPassword,
        full_name: FULL_NAME,
        is_active: true,
        permissions: PERMISSIONS,
      }).save();
      console.log('\n✓ Super Admin created successfully\n');
    }

    console.log('════════════════════════════════════════');
    console.log('Super Admin Credentials');
    console.log('════════════════════════════════════════');
    console.log(`Database : ${mongoose.connection.name}`);
    console.log(`Email    : ${EMAIL}`);
    console.log('Password : (as given in SEED_ADMIN_PASSWORD; not printed)');
    console.log('════════════════════════════════════════');
    console.log('⚠️  Change this password after first login in production.\n');

    process.exit(0);
  } catch (error) {
    console.error('✗ Error seeding super admin:', error.message);
    process.exit(1);
  }
};

seedSuperAdmin();
