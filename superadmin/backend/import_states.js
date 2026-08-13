require('dotenv').config();
const fs = require('fs');
const path = require('path');
const connectDB = require('./src/config/db');
const StatesDistricts = require('./src/models/StatesDistricts');

const JSON_FILE = path.join(__dirname, '..', 'states_districts.json');

const importData = async () => {
  try {
    await connectDB();

    console.log(`Reading states list from: ${JSON_FILE}`);
    if (!fs.existsSync(JSON_FILE)) {
      console.error(`✗ JSON file not found at: ${JSON_FILE}`);
      process.exit(1);
    }

    const data = JSON.parse(fs.readFileSync(JSON_FILE, 'utf8'));
    console.log(`Found ${data.length} states in JSON file. Clearing old data and importing...`);

    // Clear existing states reference
    await StatesDistricts.deleteMany({});

    // Clean data objects to fit our mongoose schema (remove Java class meta property if any)
    const cleanedData = data.map((item) => {
      const cleanDistricts = (item.districts || []).map((d) => ({
        code: d.code,
        name: d.name
      }));
      return {
        _id: item._id,
        stateName: item.stateName,
        districts: cleanDistricts
      };
    });

    await StatesDistricts.insertMany(cleanedData);
    console.log('✓ Successfully imported all states and districts into Super Admin database!');
    process.exit(0);
  } catch (err) {
    console.error('✗ Import failed:', err);
    process.exit(1);
  }
};

importData();
