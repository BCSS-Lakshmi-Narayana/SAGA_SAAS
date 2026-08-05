const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const readline = require('readline');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

// Load environment variables from backend root directory
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const User = require('../src/models/User');
const Tenant = require('../src/models/Tenant');
const { buildEmailLookup, normalizeEmail } = require('../src/utils/authIdentity');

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

async function run() {
  try {
    const mongoUri = process.env.MONGODB_URI;
    if (!mongoUri) {
      console.error('Error: MONGODB_URI is not defined in your environment variables.');
      process.exit(1);
    }

    const dbName = process.env.DB_NAME;
    console.log(`Connecting to MongoDB (Database: ${dbName || 'default'})...`);
    await mongoose.connect(mongoUri, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      ...(dbName ? { dbName } : {})
    });
    console.log('✓ Connected successfully.\n');

    // Get parameters either from command line flags or prompt interactively
    let email = getArg('email');
    let password = getArg('password');
    let fullName = getArg('name');
    let role = getArg('role');
    let tenantId = getArg('tenantId');

    console.log('--- User Creation Helper ---');

    if (!email) {
      email = await askQuestion('Enter Email Address: ');
    }
    email = normalizeEmail(email.trim());

    if (!email) {
      console.error('Error: Email is required.');
      process.exit(1);
    }

    // Check if user already exists
    const emailLookup = buildEmailLookup(email);
    const existingUser = await User.findOne({ email: emailLookup });
    if (existingUser) {
      console.error(`Error: A user with the email "${email}" already exists in the database.`);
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
    fullName = fullName.trim() || 'Saga User';

    if (!role) {
      console.log('\nAvailable roles: superadmin, admin, level-1, level-2, dial100');
      role = await askQuestion('Enter Role [default: level-1]: ');
      role = role.trim() || 'level-1';
    }
    
    // Validate role against model enum
    const validRoles = ['superadmin', 'super_admin', 'admin', 'level-1', 'level-2', 'analyst', 'viewer', 'dial100'];
    if (!validRoles.includes(role)) {
      console.warn(`Warning: Role "${role}" is not one of the standard schema roles. Proceeding anyway...`);
    }

    // Fetch and list available tenants to help assignment
    const tenants = await Tenant.find({}, 'id name slug');
    if (!tenantId) {
      if (tenants.length > 0) {
        console.log('\nAvailable Tenants:');
        tenants.forEach((t, i) => {
          console.log(`  [${i + 1}] Name: ${t.name} (Slug: ${t.slug}) -> ID: ${t.id}`);
        });
        const selection = await askQuestion('\nSelect Tenant number or enter direct Tenant ID: ');
        const index = parseInt(selection) - 1;
        if (index >= 0 && index < tenants.length) {
          tenantId = tenants[index].id;
        } else {
          tenantId = selection.trim();
        }
      } else {
        tenantId = await askQuestion('Enter Tenant ID: ');
      }
    }

    if (!tenantId) {
      console.error('Error: Tenant ID is required.');
      process.exit(1);
    }

    // Check if tenant exists
    const tenantExists = await Tenant.findOne({ id: tenantId });
    if (!tenantExists) {
      console.warn(`Warning: Tenant ID "${tenantId}" does not exist in the "tenants" collection.`);
      const confirm = await askQuestion('Do you want to proceed with this Tenant ID anyway? (y/n): ');
      if (confirm.toLowerCase().trim() !== 'y') {
        console.log('Aborted.');
        process.exit(0);
      }
    }

    // Hash the password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Create the user
    const newUser = await User.create({
      id: uuidv4(),
      email,
      password: hashedPassword,
      full_name: fullName,
      role,
      tenant_id: tenantId,
      is_active: true
    });

    console.log('\n=========================================');
    console.log('✓ User Created Successfully!');
    console.log('=========================================');
    console.log(`ID        : ${newUser.id}`);
    console.log(`Email     : ${newUser.email}`);
    console.log(`Full Name : ${newUser.full_name}`);
    console.log(`Role      : ${newUser.role}`);
    console.log(`Tenant ID : ${newUser.tenant_id}`);
    console.log('=========================================\n');

    process.exit(0);
  } catch (error) {
    console.error('\n✗ Error creating user:', error);
    process.exit(1);
  }
}

run();
