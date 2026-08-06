/**
 * seedInfluencerDemo
 * ─────────────────────────────────────────────────────────────────────
 * Demo data for the influencer module, covering every stage of the lifecycle so
 * the whole flow can be walked end to end in the UI:
 *
 *   register → profile submitted (pending) → admin approves
 *     → admin creates a campaign → publishes it
 *     → approved influencers bid → admin awards one bid
 *     → assignment created → influencer reports posts
 *     → admin sees performance + marks the payout paid
 *
 * Seeds one influencer at EACH status (pending / approved / rejected) and one
 * campaign at each meaningful status (Draft / Published-with-bids / Awarded-
 * with-posts), so no screen in either the admin or the portal is empty.
 *
 * Usage, from superadmin/backend:
 *   node src/scripts/seedInfluencerDemo.js          # create (skips if present)
 *   node src/scripts/seedInfluencerDemo.js --reset  # delete demo rows, recreate
 *   node src/scripts/seedInfluencerDemo.js --purge  # delete demo rows, stop
 *
 * Only rows this script created are ever removed: every seeded influencer email
 * ends in DEMO_DOMAIN, and campaigns are matched on DEMO_TAG in createdBy.
 */

require('dotenv').config();
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const Influencer = require(path.join(__dirname, '../models/Influencer'));
const InfluencerCampaign = require(path.join(__dirname, '../models/InfluencerCampaign'));
const InfluencerBid = require(path.join(__dirname, '../models/InfluencerBid'));
const InfluencerAssignment = require(path.join(__dirname, '../models/InfluencerAssignment'));
const InfluencerPost = require(path.join(__dirname, '../models/InfluencerPost'));
const Tenant = require(path.join(__dirname, '../models/Tenant'));

const DEMO_DOMAIN = '@demo.saga.test';
const DEMO_TAG = 'seed:influencer-demo';
const DEMO_PASSWORD = 'Demo@12345';

const daysFromNow = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);
const fmt = (n) => Number(n || 0).toLocaleString('en-IN');

/* ── the people ──────────────────────────────────────────────────────── */
const INFLUENCERS = [
  {
    key: 'priya',
    email: `priya.sharma${DEMO_DOMAIN}`,
    name: 'Priya Sharma',
    phone: '+91 98160 11001',
    niche: 'Politics & Civic Affairs',
    location: 'Shimla, Himachal Pradesh',
    bio: 'Covers state politics, civic issues and policy explainers in Hindi and English.',
    status: 'approved',
    socialHandles: [
      { platform: 'instagram', url: 'https://instagram.com/priya.covers.hp', followerCount: 128400, engagementRate: 4.2, avgImpressions: 51000 },
      { platform: 'youtube', url: 'https://youtube.com/@priyacovershp', followerCount: 46200, engagementRate: 6.1, avgImpressions: 22000 },
    ],
  },
  {
    key: 'arjun',
    email: `arjun.thakur${DEMO_DOMAIN}`,
    name: 'Arjun Thakur',
    phone: '+91 98160 11002',
    niche: 'Regional News & Commentary',
    location: 'Hamirpur, Himachal Pradesh',
    bio: 'Daily regional news commentary. Strong reach across Hamirpur and Una.',
    status: 'approved',
    socialHandles: [
      { platform: 'x', url: 'https://x.com/arjun_hp_news', followerCount: 61800, engagementRate: 3.4, avgImpressions: 28000 },
      { platform: 'instagram', url: 'https://instagram.com/arjun.hp.news', followerCount: 20500, engagementRate: 5.0, avgImpressions: 9000 },
    ],
  },
  {
    key: 'neha',
    // Awaiting approval — this is what populates the admin approval queue.
    email: `neha.verma${DEMO_DOMAIN}`,
    name: 'Neha Verma',
    phone: '+91 98160 11003',
    niche: 'Women & Rural Development',
    location: 'Kangra, Himachal Pradesh',
    bio: 'Rural development, self-help groups and women-led enterprise stories.',
    status: 'pending',
    socialHandles: [
      { platform: 'instagram', url: 'https://instagram.com/neha.rural.hp', followerCount: 34700, engagementRate: 7.3, avgImpressions: 15000 },
    ],
  },
  {
    key: 'rohit',
    // Rejected — shows how the reason surfaces back in the portal.
    email: `rohit.kumar${DEMO_DOMAIN}`,
    name: 'Rohit Kumar',
    phone: '+91 98160 11004',
    niche: 'Entertainment',
    location: 'Solan, Himachal Pradesh',
    bio: 'Comedy reels and local entertainment.',
    status: 'rejected',
    rejectionReason: 'Follower screenshot did not match the public profile count. Please re-submit with a current screenshot.',
    socialHandles: [
      { platform: 'instagram', url: 'https://instagram.com/rohit.reels.solan', followerCount: 9100, engagementRate: 2.1, avgImpressions: 3000 },
    ],
  },
];

async function purge() {
  const infs = await Influencer.find({ email: new RegExp(`${DEMO_DOMAIN.replace('.', '\\.')}$`, 'i') }).lean();
  const infIds = infs.map((i) => i._id);
  const camps = await InfluencerCampaign.find({ createdBy: DEMO_TAG }).lean();
  const campIds = camps.map((c) => c._id);

  const [posts, assigns, bids] = await Promise.all([
    InfluencerPost.deleteMany({ $or: [{ campaignId: { $in: campIds } }, { influencerId: { $in: infIds } }] }),
    InfluencerAssignment.deleteMany({ $or: [{ campaignId: { $in: campIds } }, { influencerId: { $in: infIds } }] }),
    InfluencerBid.deleteMany({ $or: [{ campaignId: { $in: campIds } }, { influencerId: { $in: infIds } }] }),
  ]);
  const c = await InfluencerCampaign.deleteMany({ createdBy: DEMO_TAG });
  const i = await Influencer.deleteMany({ _id: { $in: infIds } });

  console.log(`purged — influencers:${i.deletedCount} campaigns:${c.deletedCount} bids:${bids.deletedCount} assignments:${assigns.deletedCount} posts:${posts.deletedCount}`);
}

async function seed() {
  // Campaigns are per client tenant; use a real one so they show up under it.
  const tenant =
    (await Tenant.findOne({ type: 'state' }).select('id name type').lean()) ||
    (await Tenant.findOne({ type: 'political' }).select('id name type').lean());
  if (!tenant) throw new Error('No political/state tenant exists — onboard one first.');
  const scope = { tenantId: tenant.id, tenantType: tenant.type, tenantName: tenant.name };
  console.log(`client tenant: ${tenant.name} (${tenant.type})\n`);

  // ── 1. Influencers ────────────────────────────────────────────────────
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const byKey = {};
  for (const spec of INFLUENCERS) {
    const { key, socialHandles, ...rest } = spec;
    const doc = await Influencer.findOneAndUpdate(
      { email: spec.email },
      {
        $set: {
          ...rest,
          passwordHash,
          socialHandles: socialHandles.map((h) => ({ ...h, screenshotUrl: '', lastSyncDate: new Date() })),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    byKey[key] = doc;
    const followers = (socialHandles || []).reduce((s, h) => s + h.followerCount, 0);
    console.log(`influencer  ${String(doc.status).padEnd(9)} ${doc.name.padEnd(16)} ${fmt(followers).padStart(9)} followers`);
  }

  // ── 2. Campaigns ──────────────────────────────────────────────────────
  const campaignSpecs = [
    {
      key: 'published',
      title: 'Jal Jeevan Mission — district progress push',
      description: 'Amplify verified district-wise tap-connection numbers. Positive, factual tone. Tag the official handle.',
      mediaType: 'topic',
      platforms: ['instagram', 'x'],
      budgetMax: 60000,
      status: 'Published',
      biddingStart: daysFromNow(-3),
      biddingEnd: daysFromNow(4),
      deadline: daysFromNow(12),
    },
    {
      key: 'awarded',
      title: 'Winter session — key announcements reel',
      description: '45-second reel summarising the three headline announcements. Supplied footage, no edits to the voiceover.',
      mediaType: 'video',
      platforms: ['instagram', 'youtube'],
      budgetMax: 45000,
      status: 'Awarded',
      biddingStart: daysFromNow(-20),
      biddingEnd: daysFromNow(-12),
      deadline: daysFromNow(-2),
    },
    {
      key: 'draft',
      title: 'New IT policy — announcement teaser',
      description: 'Draft. Creative and dates not finalised yet.',
      mediaType: 'image',
      platforms: ['instagram'],
      budgetMax: 30000,
      status: 'Draft',
      deadline: daysFromNow(30),
    },
  ];

  const camps = {};
  for (const spec of campaignSpecs) {
    const { key, ...rest } = spec;
    const doc = await InfluencerCampaign.findOneAndUpdate(
      { title: spec.title, createdBy: DEMO_TAG },
      { $set: { ...rest, ...scope, createdBy: DEMO_TAG, offerType: 'auction' } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    camps[key] = doc;
    console.log(`campaign    ${String(doc.status).padEnd(9)} ${doc.title}`);
  }

  // ── 3. Bids ───────────────────────────────────────────────────────────
  // Two live bids on the published auction — these are what you award from.
  const bidSpecs = [
    { campaign: 'published', inf: 'priya', amount: 42000, status: 'Active', declaredFollowers: 174600, declaredLikes: 8200, declaredComments: 640, note: 'Can run one reel plus three stories across both handles.' },
    { campaign: 'published', inf: 'arjun', amount: 35500, status: 'Active', declaredFollowers: 82300, declaredLikes: 3900, declaredComments: 410, note: 'Thread on X plus a carousel post. Strong Hamirpur/Una reach.' },
    { campaign: 'awarded', inf: 'priya', amount: 38000, status: 'Awarded', declaredFollowers: 174600, declaredLikes: 7500, declaredComments: 520, note: 'Reel plus pinned story for 48 hours.' },
    { campaign: 'awarded', inf: 'arjun', amount: 41000, status: 'Lost', declaredFollowers: 82300, declaredLikes: 3600, declaredComments: 300, note: 'Reel plus X thread.' },
  ];

  const bids = {};
  for (const b of bidSpecs) {
    const doc = await InfluencerBid.findOneAndUpdate(
      { campaignId: camps[b.campaign]._id, influencerId: byKey[b.inf]._id },
      {
        $set: {
          amount: b.amount, note: b.note, status: b.status,
          declaredFollowers: b.declaredFollowers, declaredLikes: b.declaredLikes, declaredComments: b.declaredComments,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    bids[`${b.campaign}:${b.inf}`] = doc;
    console.log(`bid         ${String(b.status).padEnd(9)} ${byKey[b.inf].name.padEnd(16)} ₹${fmt(b.amount).padStart(7)}  on "${camps[b.campaign].title.slice(0, 32)}…"`);
  }

  // Mirror the award onto the campaign, as awardBid does.
  const wonBid = bids['awarded:priya'];
  await InfluencerCampaign.updateOne(
    { _id: camps.awarded._id },
    { $set: { awardedBidIds: [wonBid._id], awardedInfluencerIds: [byKey.priya._id] } }
  );

  // ── 4. Assignment (the work order created on award) ───────────────────
  const assignment = await InfluencerAssignment.findOneAndUpdate(
    { campaignId: camps.awarded._id, influencerId: byKey.priya._id },
    {
      $set: {
        bidId: wonBid._id,
        tenantId: scope.tenantId,
        tenantType: scope.tenantType,
        finalAmount: 38000,
        status: 'InProgress',
        paymentStatus: 'pending',
        notes: 'Footage shared over email. Publish window: Tue–Thu. Send post links here once live.',
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  console.log(`assignment  ${assignment.status.padEnd(9)} ${byKey.priya.name} · ₹${fmt(assignment.finalAmount)} · payout ${assignment.paymentStatus}`);

  // ── 5. Reported posts (what feeds the Performance screen) ─────────────
  const postSpecs = [
    { platform: 'instagram', postUrl: 'https://instagram.com/p/DEMO-reel-001', caption: 'Winter session in 45 seconds — the three announcements that matter.', likes: 8420, comments: 612, reach: 96400, postedAt: daysFromNow(-6) },
    { platform: 'instagram', postUrl: 'https://instagram.com/stories/DEMO-002', caption: 'Story set — swipe for the full breakdown.', likes: 2110, comments: 88, reach: 41300, postedAt: daysFromNow(-6) },
    { platform: 'youtube', postUrl: 'https://youtube.com/shorts/DEMO-003', caption: 'Winter session highlights | full explainer', likes: 3260, comments: 274, reach: 58800, postedAt: daysFromNow(-4) },
  ];
  await InfluencerPost.deleteMany({ assignmentId: assignment._id });
  for (const p of postSpecs) {
    await InfluencerPost.create({
      ...p,
      assignmentId: assignment._id,
      campaignId: camps.awarded._id,
      influencerId: byKey.priya._id,
      tenantId: scope.tenantId,
      tenantType: scope.tenantType,
    });
    console.log(`post        ${p.platform.padEnd(9)} ${fmt(p.likes).padStart(6)} likes · ${fmt(p.comments).padStart(4)} comments · ${fmt(p.reach).padStart(7)} reach`);
  }

  const totals = postSpecs.reduce((a, p) => ({ likes: a.likes + p.likes, comments: a.comments + p.comments, reach: a.reach + p.reach }), { likes: 0, comments: 0, reach: 0 });

  console.log(`
─────────────────────────────────────────────────────────────
 Portal login (all four accounts share this password)
   password: ${DEMO_PASSWORD}
   approved: priya.sharma${DEMO_DOMAIN}   ← use this one first
   approved: arjun.thakur${DEMO_DOMAIN}
   pending : neha.verma${DEMO_DOMAIN}     ← approve her in admin
   rejected: rohit.kumar${DEMO_DOMAIN}

 Seeded totals: ${fmt(totals.reach)} reach · ${fmt(totals.likes)} likes · ${fmt(totals.comments)} comments
─────────────────────────────────────────────────────────────`);
}

(async () => {
  const arg = process.argv.slice(2);
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`connected to "${mongoose.connection.name}"\n`);

  if (arg.includes('--reset') || arg.includes('--purge')) await purge();
  if (!arg.includes('--purge')) await seed();

  await mongoose.disconnect();
})().catch((e) => { console.error('seed failed:', e.message); process.exit(1); });
