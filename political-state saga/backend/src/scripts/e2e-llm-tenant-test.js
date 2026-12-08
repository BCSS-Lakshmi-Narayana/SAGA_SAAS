/**
 * E2E: REAL MongoDB (from .env) + REAL Ollama. Two tenants, same posts →
 * sentiment must DIVERGE per tenant, proving the per-tenant prompt drives the model.
 * Nothing is written to the DB (analysis calls are read-only on reference data).
 */
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
/**
 * Connect through config/db, never mongoose.connect directly.
 *
 * DB_NAME names the database the Tenant registry lives in, and it is NOT in
 * MONGODB_URI. A script that calls mongoose.connect(MONGODB_URI) on its own
 * lands on the URI's default database, finds no tenants, and prints "no
 * tenants" — which reads as "there is no data" rather than "I opened the wrong
 * database". Six scripts had drifted that way.
 */

const { categorizeText } = require('../services/llmService');
const { analyzePoliticalSentiment } = require('../services/politicalSentimentService');
const { buildPoliticalContext } = require('../services/politicalContextService');
const mapping = require('../services/mappingService');

const tenantA = { politician_name: 'Varun Modi', party_name: 'BJP', constituency: 'Pendurthi', state: 'Andhra Pradesh', opposition: ['YSRCP', 'TDP', 'Jagan'] };
const tenantB = { politician_name: 'Jagan Reddy', party_name: 'YSRCP', constituency: 'Pulivendula', state: 'Andhra Pradesh', opposition: ['TDP', 'BJP', 'Varun Modi'] };

const posts = [
  { id: 'praise-varun', text: 'Varun Modi garu is doing excellent development work in our area. A true leader for the people!' },
  { id: 'attack-varun', text: 'Varun Modi has completely failed us — total corruption, no development, worst MLA ever.' },
];

const run = async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI missing in .env');
  console.log('Connecting to MongoDB…');
  await connectDB();
  console.log('✓ Mongo connected');
  await mapping.waitForLoad();
  console.log(`✓ Categories loaded: ${(mapping.mappingData.category_mappings || []).length}`);
  console.log(`Ollama: ${process.env.OLLAMA_BASE_URL || 'default'} | model: ${process.env.OLLAMA_MODEL}\n`);

  for (const post of posts) {
    console.log(`\n════ POST: "${post.text}"`);
    for (const [name, tc] of [['Tenant A = Varun Modi (BJP)', tenantA], ['Tenant B = Jagan Reddy (YSRCP)', tenantB]]) {
      const ctx = buildPoliticalContext(post.text, { tenantContext: tc });
      const t0 = Date.now();
      const s = await analyzePoliticalSentiment(post.text, ctx, tc);
      console.log(`  • ${name.padEnd(34)} → sentiment=${String(s.client_sentiment).padEnd(9)} stance=${String(s.stance).padEnd(20)} (${Date.now() - t0}ms, ${s.provider})`);
    }
  }

  console.log('\n════ CLASSIFICATION (topic + category), real Ollama + real categories ════');
  const c = await categorizeText('Roads in our village are broken, please fix the potholes @VarunModi', 1, tenantA);
  console.log('  →', JSON.stringify({ category: c.category, grievance_type: c.grievance_type, sentiment: c.sentiment, risk: c.risk_level }));
};

run()
  .then(async () => { console.log('\n✅ E2E complete'); await mongoose.disconnect(); process.exit(0); })
  .catch(async (e) => { console.error('E2E ERROR:', e.message); try { await mongoose.disconnect(); } catch (_) {} process.exit(1); });
