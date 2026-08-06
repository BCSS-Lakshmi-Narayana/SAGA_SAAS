require('dotenv').config({ path: require('path').resolve(__dirname, './.env') });
const mongoose = require('mongoose');
const connectDB = require('./src/config/db');
const SuperAdmin = require('./src/models/SuperAdmin');
const { loginSuperAdmin, verifySuperAdminOtp, forgotSuperAdminPassword, resetSuperAdminPassword } = require('./src/controllers/superAdminController');

const runTests = async () => {
  console.log('Connecting to database...');
  
  const dbUri = process.env.MONGODB_URI;
  try {
    await mongoose.connect(dbUri, { useNewUrlParser: true, useUnifiedTopology: true });
    console.log('MongoDB Connected successfully.');
  } catch (err) {
    console.log('Default database connection failed:', err.message);
    console.log('Trying local database fallback (mongodb://127.0.0.1:27017/saga_super_admin)...');
    try {
      await mongoose.connect('mongodb://127.0.0.1:27017/saga_super_admin', { useNewUrlParser: true, useUnifiedTopology: true });
      console.log('Connected to local database successfully.');
    } catch (localErr) {
      console.error('\n❌ DATABASE CONNECTION FAILED:');
      console.error('Could not connect to remote Atlas or local MongoDB.');
      console.error('Please make sure a local MongoDB instance is running, or run the script by supplying a valid URI:');
      console.error('  $env:MONGODB_URI="your_mongodb_connection_string"; node test_super_auth.js\n');
      process.exit(1);
    }
  }

  const testEmail = 'supertestotp@example.com';
  const testPassword = 'Password123!';
  const newPassword = 'NewPassword123$';

  try {
    console.log('Setting up mock Super Admin...');
    await SuperAdmin.deleteOne({ email: testEmail });

    const bcrypt = require('bcryptjs');
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(testPassword, salt);

    await SuperAdmin.create({
      email: testEmail,
      password: hashedPassword,
      full_name: 'OTP Super Test User',
      is_active: true,
      permissions: {
        manage_political_tenants: true,
        manage_police_tenants: true,
        manage_state_tenants: true,
        manage_influencers: true,
        manage_super_admins: false,
        view_analytics: true
      }
    });

    console.log('Mock setup completed successfully.');

    console.log('\n--- Testing Login (Step 1: Credentials Check & OTP Generation) ---');
    const mockRes1 = {
      json: (data) => {
        console.log('Login Response:', data);
        return data;
      },
      status: (code) => {
        console.log('Login Status Code:', code);
        return mockRes1;
      }
    };
    await loginSuperAdmin({ body: { email: testEmail, password: testPassword } }, mockRes1);

    const dbUser = await SuperAdmin.findOne({ email: testEmail });
    console.log('OTP hash saved in DB:', dbUser.otp_hash);
    console.log('OTP expiration:', dbUser.otp_expires);

    if (!dbUser.otp_hash || !dbUser.otp_expires) {
      throw new Error('OTP hash/expires not set in DB!');
    }

    console.log('\n--- Testing Verify OTP (Step 2: Access Token generation) ---');
    const rawOtp = '123456';
    const crypto = require('crypto');
    dbUser.otp_hash = crypto.createHash('sha256').update(rawOtp).digest('hex');
    dbUser.otp_expires = new Date(Date.now() + 50000);
    await dbUser.save();

    const mockRes2 = {
      json: (data) => {
        console.log('Verify OTP Response:', data);
        return data;
      },
      status: (code) => {
        console.log('Verify OTP Status Code:', code);
        return mockRes2;
      }
    };
    await verifySuperAdminOtp({ body: { email: testEmail, otp: rawOtp }, ip: '127.0.0.1' }, mockRes2);

    const dbUserAfterVerify = await SuperAdmin.findOne({ email: testEmail });
    console.log('OTP Hash after verification (should be undefined):', dbUserAfterVerify.otp_hash);

    console.log('\n--- Testing Forgot Password (Token generation) ---');
    const mockRes3 = {
      json: (data) => {
        console.log('Forgot Password Response:', data);
        return data;
      },
      status: (code) => {
        console.log('Forgot Password Status Code:', code);
        return mockRes3;
      }
    };
    await forgotSuperAdminPassword({ body: { email: testEmail }, ip: '127.0.0.1' }, mockRes3);

    const dbUserAfterForgot = await SuperAdmin.findOne({ email: testEmail });
    console.log('Reset token hash saved in DB:', dbUserAfterForgot.passwordResetToken);
    console.log('Reset token expiration:', dbUserAfterForgot.passwordResetExpires);

    if (!dbUserAfterForgot.passwordResetToken) {
      throw new Error('Password reset token not set in DB!');
    }

    console.log('\n--- Testing Reset Password (Update Password) ---');
    const rawResetToken = 'reset-token-123456';
    dbUserAfterForgot.passwordResetToken = crypto.createHash('sha256').update(rawResetToken).digest('hex');
    dbUserAfterForgot.passwordResetExpires = new Date(Date.now() + 50000);
    await dbUserAfterForgot.save();

    const mockRes4 = {
      json: (data) => {
        console.log('Reset Password Response:', data);
        return data;
      },
      status: (code) => {
        console.log('Reset Password Status Code:', code);
        return mockRes4;
      }
    };
    await resetSuperAdminPassword(
      { params: { token: rawResetToken }, body: { password: newPassword }, ip: '127.0.0.1' },
      mockRes4
    );

    const dbUserFinal = await SuperAdmin.findOne({ email: testEmail });
    const isNewPasswordValid = await bcrypt.compare(newPassword, dbUserFinal.password);
    console.log('Is new password valid in DB?', isNewPasswordValid);
    console.log('Reset Token after reset (should be undefined):', dbUserFinal.passwordResetToken);

    if (!isNewPasswordValid) {
      throw new Error('Password reset failed to update DB password!');
    }

    console.log('\n✅ ALL SUPER ADMIN AUTHENTICATION FLOW TESTS PASSED SUCCESSFULLY!');

  } catch (err) {
    console.error('❌ TEST FAILED:', err);
  } finally {
    console.log('Cleaning up mock database records...');
    await SuperAdmin.deleteOne({ email: testEmail });
    await mongoose.connection.close();
    console.log('Database connection closed.');
  }
};

runTests();
