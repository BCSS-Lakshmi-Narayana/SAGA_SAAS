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
