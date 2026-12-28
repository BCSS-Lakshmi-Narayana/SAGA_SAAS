#!/usr/bin/env node
/**
 * READ-ONLY: print the exact prompts the model would get for a tenant, WITHOUT calling it.
 * Writes nothing; makes no LLM call.
 *
 *     node src/scripts/preview-prompts.js --tenant jsp
 *     node src/scripts/preview-prompts.js --tenant jsp --text "some post"
 *     node src/scripts/preview-prompts.js --tenant jsp --full     (whole Stage 4 prompt)
 *
 * Shows: the client profile (party, leader, key leaders, camps, in power), what the roster
 * found in each sample post, the Pass A sentiment section and the Stage 4 prompt.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { openTenant } = require('../config/tenantConnections');
const { runWithTenant } = require('../config/tenantContext');

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const ONLY = arg('--tenant');
const FULL = process.argv.includes('--full');
const SAMPLES = arg('--text') ? [arg('--text')] : [
  'Nadendla Manohar inspected paddy procurement centres in Tenali and promised payments within 48 hours.',
  'Jagan Mohan Reddy looted Andhra Pradesh for five years, YSRCP has no moral right to speak.',
  'No drinking water in our village for 10 days, nobody from the government is listening.',
];

const rule = (title) => console.log(`\n── ${title} ${'─'.repeat(Math.max(0, 70 - title.length))}`);

(async () => {
  if (!ONLY) throw new Error('pass --tenant <slug-or-id>');
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  const Tenant = require('../models/Tenant');
  const tenant = await Tenant.findOne({ $or: [{ slug: ONLY }, { id: ONLY }] })
    .select('-location_config.assembly_segments.villages -location_config.city_to_district_map')
    .lean();
  if (!tenant) throw new Error(`tenant "${ONLY}" not found`);

  const { loadClientContext } = require('../services/clientProfile');
  const { getEngineFor } = require('../services/stance/tenantEngineContext');
  const { buildPoliticalContext } = require('../services/politicalContextService');
  const { buildPrompt } = require('../services/politicalSentimentService');
  const { buildSentimentSection } = require('../services/llmService');

  const context = { tenant, tenantId: tenant.id, connection: await openTenant(tenant) };
  await runWithTenant(context, async () => {
    const tc = await loadClientContext(tenant);
    let engine = null;
    try { engine = await getEngineFor(tenant.id); } catch (e) { console.log(`roster engine unavailable: ${e.message}`); }

    rule(`CLIENT PROFILE — ${tenant.slug} (${tenant.type})`);
    console.log(`client is      ${tc.client_is_party ? 'the PARTY and its leaders' : 'a politician'}`);
    console.log(`party          ${tc.party_name || '(not set)'}  code=${tc.client_party_code || '-'}`);
    console.log(`leader         ${tc.client_leader || '(none)'}`);
    console.log(`key leaders    ${tc.key_leaders.join(', ') || '(none)'}`);
    console.log(`allies         ${tc.allies.join(', ') || '(none)'}`);
    console.log(`opposition     ${tc.opposition.join(', ') || '(none)'}`);
    console.log(`in power       ${tc.client_in_power}`);
    console.log(`state          ${tc.state || '-'}`);
    console.log(`custom prompts classification=${tc.classification_prompt ? 'SET' : 'default'} sentiment=${tc.sentiment_prompt ? 'SET' : 'default'} analyst notes=${tc.sentiment_context ? 'SET' : 'none'}`);
    console.log(`roster         ${engine ? `${engine.stats.entities} entities, ${engine.stats.aliases} aliases` : 'not loaded'}`);

    rule('PASS A — sentiment section (inside the classification prompt)');
    console.log(buildSentimentSection(tc));

    SAMPLES.forEach((text, n) => {
      const ctx = buildPoliticalContext(text, { platform: 'x', tenantContext: tc, engine });
      rule(`SAMPLE ${n + 1}`);
      console.log(text);
      console.log(`roster found   ${(ctx.mentioned_entities || []).map((m) => `${m.canonical} (${m.alignment}${m.party ? `, ${m.party}` : ''})`).join(' · ') || 'nobody'}`);
      console.log(`mode=${ctx.mode} relevance=${Number(ctx.client_relevance || 0).toFixed(2)} target=${ctx.primary_target_canonical || 'none'} civic=${!!ctx.has_civic_signal}`);
      const prompt = buildPrompt(text, ctx, tc);
      if (FULL || n === 0) {
        rule(`STAGE 4 prompt for sample ${n + 1}${FULL ? '' : ' (others: pass --full)'}`);
        console.log(prompt);
      }
    });
  });
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error(`preview-prompts failed: ${err.message}`);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
