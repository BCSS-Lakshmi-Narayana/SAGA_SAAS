/**
 * Regression check on the copy the AI Campaign engine ships.
 *
 *   node src/scripts/verify-campaign-copy.js [tenantId]
 *
 * Runs a real generation and asserts the things that were previously broken and are
 * easy to break again: every hashtag on the card also appears in the caption that gets
 * published (and only once), the caption is a full post rather than a two-line
 * strapline, the X variant fits X, and the creator-facing brief carries none of the
 * tenant's monitoring data. Exits non-zero on any failure.
 */
const path = require('path');
const BACKEND = '/Users/bluecloudsoftech/Desktop/AI_ML/SAGA_SAAS/SAGA_SAAS/political-state saga/backend';
require('dotenv').config({ path: path.join(BACKEND, '.env') });
const mongoose = require(path.join(BACKEND, 'node_modules/mongoose'));

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.DB_NAME });
  const tenantId = process.argv[2]
    || (await mongoose.connection.db.collection('grievances').distinct('tenant_id')).filter(Boolean)[0];
  console.log('tenant:', tenantId, '\n');

  const { generateForTenant } = require(path.join(BACKEND, 'src/services/campaignSuggestionService'));
  const t0 = Date.now();
  const out = await generateForTenant(tenantId, { days: 3650, generatedBy: 'verify', generatedByRole: 'tenant' });
  console.log(`generated ${out.length} in ${Math.round((Date.now() - t0) / 1000)}s\n`);

  let fail = 0;
  const bad = (m) => { console.log('  FAIL ' + m); fail++; };

  for (const s of out) {
    const cap = s.suggested_message || '';
    const lines = cap.split('\n').map((l) => l.trim()).filter(Boolean);
    const tags = s.suggested_hashtags || [];
    console.log('─'.repeat(78));
    console.log(s.title, ` [${lines.length} lines, ${cap.length} chars]`);
    console.log(cap.split('\n').map((l) => '  | ' + l).join('\n'));
    console.log('  short(X):', JSON.stringify(s.suggested_message_short || ''), `(${(s.suggested_message_short || '').length})`);
    console.log('  tags:', tags.join(', '));

    // 1. every hashtag on the card must be present in the copy that gets published
    const missing = tags.filter((h) => !cap.includes('#' + h));
    if (missing.length) bad(`caption is missing ${missing.length} hashtag(s): ${missing.join(', ')}`);
    // no duplicated tag block
    tags.forEach((h) => {
      const n = (cap.match(new RegExp('#' + h.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&') + '(?![\\\\p{L}\\\\p{N}_])', 'gu')) || []).length;
      if (n > 1) bad(`hashtag #${h} appears ${n}x in the caption`);
    });
    // 2. long enough to publish
    if (lines.length < 7) bad(`only ${lines.length} content lines (need >= 7)`);
    const body = cap.replace(/(\s*#[\p{L}\p{N}_]+)+\s*$/u, '').trim();
    if (body.length < 450) bad(`body is ${body.length} chars (need >= 450)`);
    // 3. X variant present and within limit
    if (!s.suggested_message_short) bad('no suggested_message_short for X');
    else if (s.suggested_message_short.length > 280) bad(`short variant is ${s.suggested_message_short.length} chars (>280)`);
    else if (/#/.test(s.suggested_message_short)) bad('short variant contains hashtags');
    // 4. no leak into the creator brief
    const leak = /\b\d+\s+(?:posts?|mentions?)\b|\d+\s+supportive|\d+\s+critical|\bamplify\b|counter-campaign|Why now:|Work these points in:|sentiment (?:split|analysis)/i;
    if (leak.test(s.brief || '')) bad('brief leaks internal analytics: ' + JSON.stringify(s.brief));
    if (/^\s*line\s*\d/im.test(cap)) bad('caption echoes the format labels');
    if (/\|/.test(cap)) bad('caption contains a copied source headline');
  }

  console.log('─'.repeat(78));
  console.log(fail ? `\n${fail} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
  await mongoose.disconnect();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
