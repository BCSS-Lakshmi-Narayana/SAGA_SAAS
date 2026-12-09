/**
 * capture-brief-fixture.js — write the frontend's render fixture from the REAL brief.
 *
 *     npm run fixture:brief
 *
 * WHY THIS EXISTS
 * ───────────────
 * The frontend has no jsdom suite, so its panels and report builders are tested by
 * rendering them against a payload. That payload must be the one the backend actually
 * produces. When it was typed out by hand instead, `finding.evidence` was described as a
 * string while buildBrief returned an object — both renderers were built to match the
 * description, and the brief page threw "Objects are not valid as a React child" for
 * every tenant on a perfectly normal payload. It was caught by eye.
 *
 * So: no hand-written payload. This runs buildBrief against the same two-tenant harness
 * the backend's own tests use and writes the result where the frontend reads it.
 *
 * It touches no database and makes no network call — the harness replaces the models
 * with in-memory fakes. It is safe to run anywhere, and it writes exactly one file.
 *
 * Run it after ANY change to buildBrief's payload shape. The frontend has guards that
 * fail when a section exists in the captured payload and not in its own fixture, so a
 * stale capture shows up as a test failure rather than as a surprise in production.
 */

const fs = require('fs');
const path = require('path');

/**
 * RUN DIRECTLY OR NOT AT ALL.
 *
 * The line below replaces all eight models in require.cache with in-memory fakes, for
 * the whole process. That is correct for a script invoked from the command line and
 * catastrophic anywhere else: a server that loaded this file would serve every tenant
 * from a two-tenant test fixture while looking entirely healthy.
 *
 * Nothing in src/ requires this file today and no loader globs this directory, but this
 * file sits under src/ because that is where this project keeps its scripts — so the
 * rule is enforced here rather than left as a comment someone has to notice.
 */
if (require.main !== module) {
  throw new Error(
    '[capture-brief-fixture] This script replaces every model with an in-memory fake. '
    + 'It must only be run directly (npm run fixture:brief), never required.',
  );
}

// Requiring the harness replaces the models in require.cache — see its header.
const { buildBrief, reqFor, TENANTS } = require('../../tests/brief/briefHarness');

const OUT = process.env.BRIEF_FIXTURE_OUT
  || path.resolve(__dirname, '../../../frontend/tests/fixtures/briefPayload.json');

(async () => {
  /**
   * Two calls, one file.
   *
   * `leader_profile` is null unless a leader is in focus, and a fixture where it is
   * always null means the panel that renders it is never actually exercised. Everything
   * else comes from the unfocused call, so the fixture is one realistic page rather than
   * two spliced together.
   */
  const focused = await buildBrief(reqFor(TENANTS.alpha, { leader: TENANTS.alpha.leader }));
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const payload = { ...brief, leader_profile: focused.leader_profile };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(payload, null, 1)}\n`);

  console.log(`[fixture] wrote ${Object.keys(payload).length} sections, `
    + `${payload.findings.length} findings, ${payload.issues.length} issues`);
  console.log(`[fixture] ${OUT}`);
})().catch((err) => {
  console.error('[fixture] failed:', err.message);
  process.exit(1);
});
