const mongoose = require('mongoose');

const connectDB = async () => {
  try {
    const dbUri = process.env.MONGODB_URI || "mongodb://sreenureddy791_db_user:s5Tu2DUovq1IqDx2@ac-xy0dsk4-shard-00-00.4ec7nqt.mongodb.net:27017,ac-xy0dsk4-shard-00-01.4ec7nqt.mongodb.net:27017,ac-xy0dsk4-shard-00-02.4ec7nqt.mongodb.net:27017/?ssl=true&replicaSet=atlas-1glyum-shard-0&authSource=admin&appName=Cluster0";

    if (!dbUri) {
      throw new Error('MONGODB_URI is not defined in your environment. Please ensure your .env file is present and populated.');
    }

    // The database name must be explicit. MONGODB_URI carries no database, so
    // without this Mongo falls back to its default — "test" — which is also the
    // Police Saga's DB_NAME. Both apps then shared one database, and the Super
    // Admin's tenant-mirror upserts wrote directly into the Police Saga's live
    // tenant records instead of into copies of them.
    const dbName = process.env.SUPER_ADMIN_DB_NAME || 'saga-super-admin';

    const conn = await mongoose.connect(dbUri, {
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
