# `services/stance` — the target-aware stance pipeline, multi-tenant

Full design: [`docs/05-STANCE-PIPELINE-MULTITENANCY.md`](../../../docs/05-STANCE-PIPELINE-MULTITENANCY.md).
Status and decisions: [`docs/02-PORTING-TRACKER.md`](../../../docs/02-PORTING-TRACKER.md) §1, §3.

## The one rule for callers

```js
const { getEngine, analyze, writeVerdict } = require('../services/stance');

await runWithTenant(context, async () => {
  const engine   = await getEngine();                   // throws with no tenant in scope
  const analysis = analyze(engine, stage3Output, ctx);   // pure, deterministic
  await writeVerdict({ analysis, grievanceId, contentId });
});
```

**Never import a roster at module scope.** That single line — `require('../config/politicalEntities')` —
is what made the Karnataka clone un-tenantable: one global roster for the whole process, so
every tenant's posts scored against one set of camps. `npm run check:stance-writers` greps for it.

## Files

| File | Pure? | What it is |
|---|---|---|
| `engineBuilder.js` | **yes** | roster rows → the `engine` object. No DB, no clock. This is what makes everything testable. |
| `tenantEngineContext.js` | no | the socket: `getEngine()` reads the tenant from AsyncLocalStorage, caches per tenant (5 min TTL), **throws with no tenant**. |
| `aliasIndex.js` | **yes** | alias matching. Word boundaries for short ASCII, word-start for Indic, blocked contexts, case-sensitive aliases. |
| `entityResolver.js` | **yes** | extractor strings → roster entities, with a confidence per candidate. |
| `stanceEngine.js` | **yes** | Stage 4, the decision matrix. No LLM, no DB, no clock. |
| `confidenceGate.js` | **yes** | Stage 5, `0.5·llm + 0.3·resolver + 0.2·rule`. |
| `stancePipeline.js` | **yes** | assembles 3→5 into the `Grievance.analysis` payload. |
| `stage3Input.js` | **yes** | original + translation under a token budget. Off by default. |
| `labels.js` | **yes** | the ONLY backend definition of supportive/opposing/neutral. |
| `mirror.js` | no | the ONLY writer of stance fields (tracker D2). |
| `rosterValidator.js` | **yes** | the onboarding gate. Sets `onboarding.roster_set`, nothing else may. |

## Three invariants, each enforced by a test and a grep

1. **No tenant ⇒ throw.** `getEngine`, `compute`, `resolve`, `analyze` and `writeVerdict` all refuse
   to run without a tenant. A default roster would score one tenant's posts against another's
   camps and the output would look entirely normal.
2. **`generic_sentiment` ≠ `client_sentiment`.** The tone of the text and its effect on the client
   are different values, and neither is derived from the other. Every historical bug here was that
   rule being broken.
3. **One writer, one label definition.** `mirror.writeVerdict` is the only stance writer;
   `labels.js` is the only label resolver. Both are greppable CI rules (A and D).

## Commands

```
npm run test:stance            # 227 cases, no DB, no LLM, ~1s
npm run check:stance-writers   # the 4 CI rules
npm run verify                 # both of the above

npm run provision:stance:dry        # add the roster collection to existing tenant DBs
npm run migrate:keyword-scope:dry   # widen Keyword's unique key
npm run verify:stance-tenancy       # READ-ONLY checks against the real databases
```
