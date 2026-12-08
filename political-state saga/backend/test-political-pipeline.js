/**
 * Smoke test for the target-aware political pipeline.
 *
 * Run:  node test-political-pipeline.js
 *
 * Stage 3 (politicalContextService) is fully deterministic — assertions for the
 * reference scenarios below. Stage 4 (politicalSentimentService) hits an LLM and
 * is exercised only when RUN_STAGE4=1 and a provider is configured.
 *
 * The tenant below is synthetic on purpose: the pipeline must work for ANY
 * tenant, so no real client's names are baked into this harness.
 */
const { buildPoliticalContext } = require('./src/services/politicalContextService');
const { analyzePoliticalSentiment } = require('./src/services/politicalSentimentService');

// Synthetic tenant profile — exercises the tenant-driven (no-roster) path.
const TENANT = {
    politician_name: 'Our Leader',
    politician_aliases: ['OurLeader', '@our_leader', 'మా నాయకుడు', 'हमारे नेता'],
    party_name: 'Our Party',
    party_aliases: ['OP', '#OurParty'],
    opposition: ['Rival Leader', 'Rival Party', 'RP'],
};

const cases = [
    {
        label: 'pro-client (English)',
        text: 'Rival Party leaders are corrupt. Only Our Leader can save this state.',
        expectMode: 'about_client',
        expectTargetMention: true,
    },
    {
        label: 'anti-client (English)',
        text: 'Our Leader is spreading hate politics in the district.',
        expectMode: 'about_client',
        expectTargetMention: true,
    },
    {
        label: 'pro-client indirect (opposition attack, client unnamed)',
        text: 'Rival Leader failed the farmers. Rival Party is finished.',
        expectMode: 'about_opposition',
        expectTargetMention: false,
    },
    {
        label: 'client supporters mocking opposition (not hate speech)',
        text: 'Our Party workers laughed off Rival Leader’s empty promises again.',
        expectMode: 'about_client',
        expectTargetMention: false,
    },
    {
        label: 'civic grievance addressed to the client',
        text: 'Power cuts here since 3 days @our_leader please help us',
        expectMode: 'civic_grievance',
        expectTargetMention: true,
    },
    {
        label: 'pro-client (Telugu)',
        text: 'మా నాయకుడు మాత్రమే మాకు అండగా నిలిచారు',
        expectMode: 'about_client',
        expectTargetMention: true,
    },
    {
        label: 'anti-client (Hindi)',
        text: 'हमारे नेता कुर्सी के लिये कुल कुछ भी कर सकते हैं',
        expectMode: 'about_client',
        expectTargetMention: true,
    },
    {
        label: 'irrelevant (no political content)',
        text: 'The new phone launch looks great, buying it this weekend.',
        expectMode: 'irrelevant',
        expectTargetMention: false,
    },
    {
        label: 'derogatory alias for the client',
        text: 'OurLeader is just a yes-man, useless representative for this seat',
        expectTargetMention: true,
    },
    {
        label: 'both sides named (whataboutery)',
        text: 'Both Our Leader and Rival Leader are politicians, what is the difference?',
        expectTargetMention: true,
    },
];

const ok = (b) => (b ? '✓' : '✗');
const ctxOpts = { taggedKeyword: '', authorHandle: '', tenantContext: TENANT };

(async () => {
    console.log('═══ Stage 3 — politicalContextService (deterministic) ═══\n');
    let pass = 0;
    let fail = 0;
    for (const c of cases) {
        const ctx = buildPoliticalContext(c.text, ctxOpts);
        const checks = [];
        if (c.expectMode) {
            checks.push({ name: `mode=${c.expectMode}`, ok: ctx.mode === c.expectMode, got: ctx.mode });
        }
        if (c.expectTargetMention !== undefined) {
            checks.push({
                name: `has_target_mention=${c.expectTargetMention}`,
                ok: ctx.has_target_mention === c.expectTargetMention,
                got: ctx.has_target_mention,
            });
        }

        const allOk = checks.every((x) => x.ok);
        if (allOk) pass++; else fail++;
        console.log(`${ok(allOk)}  ${c.label}`);
        console.log(`    text       : ${c.text.slice(0, 80)}${c.text.length > 80 ? '…' : ''}`);
        console.log(`    target     : ${ctx.primary_target_canonical || 'none'} (${ctx.primary_target_alignment || 'n/a'})`);
        console.log(`    mode       : ${ctx.mode}    client_relevance=${Number(ctx.client_relevance || 0).toFixed(2)}`);
        console.log(`    mentioned  : ${(ctx.mentioned_entities || []).map((m) => m.canonical).join(', ') || '∅'}`);
        const langs = Object.entries(ctx.language_hints || {})
            .filter(([, v]) => v)
            .map(([k]) => k.replace('has_', ''));
        console.log(`    languages  : ${langs.join(', ') || '∅'}`);
        for (const x of checks) if (!x.ok) console.log(`      ✗ check ${x.name} → got ${x.got}`);
        console.log('');
    }
    console.log(`Stage 3 summary: ${pass} pass, ${fail} fail (out of ${cases.length})\n`);

    // Stage 4 — only run when a provider is reachable
    if (process.env.RUN_STAGE4 !== '1') {
        console.log('Stage 4 (LLM) skipped. Set RUN_STAGE4=1 to exercise it.');
        process.exit(fail === 0 ? 0 : 1);
    }

    console.log('═══ Stage 4 — politicalSentimentService (LLM, live) ═══\n');
    for (const c of cases) {
        const ctx = buildPoliticalContext(c.text, ctxOpts);
        const v = await analyzePoliticalSentiment(c.text, ctx, TENANT);
        console.log(`• ${c.label}`);
        console.log(`    stance=${v.stance}  generic_sentiment=${v.generic_sentiment}  client_sentiment=${v.client_sentiment}  beneficiary=${v.beneficiary}  provider=${v.provider}`);
        console.log(`    narrative: ${v.narrative_direction}`);
        console.log(`    reasoning: ${v.reasoning}\n`);
    }
    process.exit(fail === 0 ? 0 : 1);
})();
