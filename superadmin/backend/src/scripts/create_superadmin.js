const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const readline = require('readline');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

// Load environment variables from superadmin backend root directory
require('dotenv').config({ path: path.join(__dirname, '../../../.env') });

const SuperAdmin = require('../models/SuperAdmin');
const connectDB = require('../config/db');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const askQuestion = (query) => new Promise((resolve) => rl.question(query, resolve));

// Parse command-line args if any
const getArg = (flag) => {
  const arg = process.argv.find(a => a.startsWith(`--${flag}=`));
  return arg ? arg.split('=')[1] : null;
};

// All modules enabled by default for created Super Admins
const PERMISSIONS = {
  manage_political_tenants: true,
  manage_state_tenants: true,
  manage_police_tenants: true,
  manage_influencers: true,
  manage_super_admins: true,
  view_analytics: true,
};

async function run() {
  try {
    console.log('Connecting to Super Admin database...');
    await connectDB();
    console.log('✓ Connected successfully.\n');

    // Get parameters either from command line flags or prompt interactively
    let email = getArg('email');
    let password = getArg('password');
    let fullName = getArg('name');

    console.log('--- Super Admin Creation Helper ---');

    if (!email) {
      email = await askQuestion('Enter Email Address: ');
    }
    email = String(email || '').toLowerCase().trim();

    if (!email) {
      console.error('Error: Email is required.');
      process.exit(1);
    }

    // Check if superadmin already exists
    const existing = await SuperAdmin.findOne({ email });
    if (existing) {
      console.error(`Error: A super admin with the email "${email}" already exists.`);
      process.exit(1);
    }

    if (!password) {
      password = await askQuestion('Enter Password: ');
    }
    if (!password || password.trim().length < 6) {
      console.error('Error: Password must be at least 6 characters.');
      process.exit(1);
    }

    if (!fullName) {
      fullName = await askQuestion('Enter Full Name: ');
    }
    fullName = fullName.trim() || 'SAGA Super Admin';

    // Hash the password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create the Super Admin
    const newAdmin = await SuperAdmin.create({
      id: uuidv4(),
      email,
      password: hashedPassword,
      full_name: fullName,
      permissions: PERMISSIONS,
      is_active: true
    });

    console.log('\n=========================================');
    console.log('✓ Super Admin Created Successfully!');
    console.log('=========================================');
    console.log(`ID        : ${newAdmin.id}`);
    console.log(`Email     : ${newAdmin.email}`);
    console.log(`Full Name : ${newAdmin.full_name}`);
    console.log(`Permissions: Full Administrator Access`);
    console.log('=========================================\n');

    process.exit(0);
  } catch (error) {
    console.error('\n✗ Error creating super admin:', error);
    process.exit(1);
  }
}

run();
