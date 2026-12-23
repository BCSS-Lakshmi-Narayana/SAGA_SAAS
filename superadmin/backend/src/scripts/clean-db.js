require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const InfluencerCampaign = require('../models/InfluencerCampaign');
const InfluencerBid = require('../models/InfluencerBid');
const InfluencerAssignment = require('../models/InfluencerAssignment');
const InfluencerPost = require('../models/InfluencerPost');
const Notification = require('../models/Notification');

const cleanDB = async () => {
  try {
    // Destructive: wipes every influencer campaign/bid/assignment/post/notification.
    if (!process.argv.includes('--yes')) {
      console.error('✗ Refusing to run without --yes (this deletes all influencer marketplace data).');
      process.exit(1);
    }
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PROD_CLEAN !== 'true') {
      console.error('✗ Refusing to run in production (set ALLOW_PROD_CLEAN=true to override).');
      process.exit(1);
    }
    await connectDB();
    
    // Delete all influencer campaigns, bids, assignments, posts, and notifications
    const campaignsDeleted = await InfluencerCampaign.deleteMany({});
    const bidsDeleted = await InfluencerBid.deleteMany({});
    const assignmentsDeleted = await InfluencerAssignment.deleteMany({});
    const postsDeleted = await InfluencerPost.deleteMany({});
    const notificationsDeleted = await Notification.deleteMany({});

    console.log(`✓ Deleted ${campaignsDeleted.deletedCount} campaigns`);
    console.log(`✓ Deleted ${bidsDeleted.deletedCount} bids`);
    console.log(`✓ Deleted ${assignmentsDeleted.deletedCount} assignments`);
    console.log(`✓ Deleted ${postsDeleted.deletedCount} posts`);
    console.log(`✓ Deleted ${notificationsDeleted.deletedCount} notifications`);

    mongoose.connection.close();
    console.log('✓ Database connection closed.');
    process.exit(0);
  } catch (error) {
    console.error('✗ Error cleaning database:', error.message);
    process.exit(1);
  }
};

cleanDB();
