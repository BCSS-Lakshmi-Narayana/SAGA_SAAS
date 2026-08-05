const mongoose = require('mongoose');

const connectDB = async () => {
  try {
    // The database name must be explicit. MONGODB_URI carries no database, so
    // without this Mongo falls back to its default — "test" — which is also the
    // Police Saga's DB_NAME. Both apps then shared one database, and the Super
    // Admin's tenant-mirror upserts wrote directly into the Police Saga's live
    // tenant records instead of into copies of them.
    const dbName = process.env.SUPER_ADMIN_DB_NAME || 'saga-super-admin';

    const conn = await mongoose.connect(process.env.MONGODB_URI, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      dbName,
    });

    console.log(`✓ MongoDB Connected: ${conn.connection.host} → ${conn.connection.name}`);
    return conn;
  } catch (error) {
    console.error('✗ MongoDB Connection Error:', error.message);
    process.exit(1);
  }
};

module.exports = connectDB;
