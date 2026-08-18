const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const mongoose = require('mongoose');
const axios = require('axios');

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.DB_NAME });
  const tenantId = (await mongoose.connection.db.collection('grievances').distinct('tenant_id')).filter(Boolean)[0];
  const topicSvc = require('../services/campaignTopicService');
  const { generateForTenant } = require('../services/campaignSuggestionService');
  const { BASE_URL, MODEL } = require('../services/pipeline/ollamaConfig');

  let fail = 0;
  const bad = (m) => { console.log('  FAIL ' + m); fail++; };
  const ok = (m) => console.log('  PASS ' + m);

  // 1. Does the server honour a large num_ctx at all? Ask it directly.
  const probe = await axios.post(`${BASE_URL}/api/chat`, {
    model: MODEL, stream: false, options: { num_ctx: 32768 },
    messages: [{ role: 'user', content: 'reply with the single word: ok' }],
  }, { timeout: 120000 }).catch((e) => ({ error: e.message }));
  probe.error ? bad(`server rejected num_ctx=32768: ${probe.error}`) : ok('server accepts num_ctx=32768');

  // 2. Truncation check. Plant a marker at the START of a long prompt (where the posts
  //    sit) and ask for it back. If num_ctx were still 4096 the marker would be trimmed.
  const filler = Array.from({ length: 100 }, (_, i) => `[${i + 1}] ${'sample post text about local water and roads. '.repeat(4)}`).join('\n');
  const marked = `The secret code is ZEBRA-4417.\n\n${filler}\n\nWhat is the secret code? Answer with the code only.`;
  console.log(`  (long prompt: ${marked.length} chars, ~${Math.ceil(marked.length / 3)} tokens)`);
  const recall = await axios.post(`${BASE_URL}/api/chat`, {
    model: MODEL, stream: false,
    options: { temperature: 0, num_ctx: Math.min(32768, Math.max(4096, Math.ceil((Math.ceil(marked.length / 3) + 1200) / 1024) * 1024)) },
    messages: [{ role: 'user', content: marked }],
  }, { timeout: 300000 }).catch((e) => ({ error: e.message }));
  const answer = recall.error ? '' : (recall.data?.message?.content || '');
  /ZEBRA-4417/i.test(answer) ? ok('start of a 100-post prompt survives (no silent truncation)') : bad(`marker lost — answer was: ${JSON.stringify(answer.slice(0, 120))}`);

  // 3. Same prompt WITHOUT num_ctx, to confirm the default really was the problem.
  const nodefault = await axios.post(`${BASE_URL}/api/chat`, {
    model: MODEL, stream: false, options: { temperature: 0 },
    messages: [{ role: 'user', content: marked }],
  }, { timeout: 300000 }).catch((e) => ({ error: e.message }));
  const a2 = nodefault.error ? '' : (nodefault.data?.message?.content || '');
  console.log(`  (without num_ctx the same prompt answers: ${JSON.stringify(a2.slice(0, 80))})`);

  // 4. End to end: 100 posts on the biggest topic.
  const stage = await topicSvc.getSignificantTopics({ tenantId, days: 30, topN: 99, minPosts: 1, source: 'grievance' });
  const big = stage.topics[0];
  console.log(`\n--- run: topics=[${big.topic}] per_topic=100 (topic has ${big.posts} posts) ---`);
  const t0 = Date.now();
  const out = await generateForTenant(tenantId, { days: 30, topics: [big.topic], perTopic: 100, generatedBy: 'ctx-test', generatedByRole: 'tenant' });
  console.log(`  took ${Math.round((Date.now() - t0) / 1000)}s`);
  out.length ? ok(`generated ${out.length} with per_topic=100`) : bad('no suggestions at per_topic=100');
  const f = out[0]?.evidence?.retrieval?.filters;
  f?.per_topic === 100 ? ok('per_topic=100 accepted (not clamped to 25)') : bad('clamped: ' + JSON.stringify(f));
  const cap = out[0]?.suggested_message || '';
  cap.split('\n').filter((l) => l.trim()).length >= 6 ? ok(`copy still well-formed (${cap.split('\n').filter((l) => l.trim()).length} lines, ${cap.length} chars)`) : bad('copy degraded: ' + JSON.stringify(cap.slice(0, 200)));

  console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
  await mongoose.disconnect();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
