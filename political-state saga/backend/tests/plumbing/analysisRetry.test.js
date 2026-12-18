/**
 * analysisRetryService — the retry half of the complete-or-pending pipeline.
 *
 * The two sections that carry their weight:
 *
 *   · SECTION D — the pairing with displayGate. These are one mechanism: the gate
 *     hides an unscored record and this sweep releases it. If the marks are not wired
 *     into the analysis failure paths, the gate hides those records FOREVER. D asserts
 *     the wiring exists, because the failure is invisible in any single-unit test.
 *
 *   · SECTION C — tenant scoping. The sweep reads and writes without a `req`, so it
 *     must fail CLOSED when no tenant is in scope.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.TENANT_DB_MODE = process.env.TENANT_DB_MODE || 'shared';
process.env.MAX_ANALYSIS_ATTEMPTS = '6';

const { runWithTenant } = require('../../src/config/tenantContext');
const { STATUS, MAX_ANALYSIS_ATTEMPTS, retryQueueFilter, analysisStateFields } =
  require('../../src/models/analysisState');
const { withTenantId, NO_TENANT } = require('../../src/utils/tenantFilter');
const retry = require('../../src/services/analysisRetryService');

/** A fake tenant model that records what it was asked to do. */
const fakeModel = (opts = {}) => {
  const calls = { updates: [], finds: [] };
  return {
    calls,
    __modelName: opts.name || 'Fake',
    findOneAndUpdate: async (filter, update) => {
      calls.updates.push({ filter, update });
      if (opts.notFound) return null;
      return { id: filter.id, analysis_attempts: opts.attemptsAfter ?? 1 };
    },
    updateOne: async (filter, update) => {
      calls.updates.push({ filter, update });
      return { acknowledged: true };
    },
    find(filter) {
      calls.finds.push(filter);
      const chain = {
        sort: () => chain,
        limit: () => chain,
        select: () => chain,
        lean: async () => opts.candidates || [],
      };
      return chain;
    },
  };
};

const asTenant = (id, fn) =>
  runWithTenant({ tenant: { id }, tenantId: id, connection: null }, fn);

test('A. the state shape', async (t) => {
  await t.test('A1 status defaults to undefined, not pending', () => {
    // Defaulting to 'pending' would declare the entire existing corpus unscored and
    // queue all of it for re-analysis on a shared GPU.
    assert.equal(analysisStateFields.analysis_status.default, undefined);
    assert.equal(analysisStateFields.analysis_attempts.default, 0);
    assert.equal(analysisStateFields.analysis_error.default, null);
  });

  await t.test('A2 the three states are pending / complete / failed', () => {
    assert.deepEqual(
      [STATUS.PENDING, STATUS.COMPLETE, STATUS.FAILED],
      ['pending', 'complete', 'failed'],
    );
  });

  await t.test('A3 the queue filter selects pending work under the attempt cap', () => {
    const f = retryQueueFilter(6);
    assert.equal(f.analysis_status, 'pending');
    assert.deepEqual(f.analysis_attempts, { $not: { $gte: 6 } });
  });

  await t.test('A4 the cap uses $not/$gte so a MISSING attempts field still qualifies', () => {
    // `$lt: 6` would exclude a record with no attempts field at all, and that record
    // would then never be retried — the exact starvation this phrasing avoids.
    const f = retryQueueFilter(6);
    assert.ok(!('$lt' in f.analysis_attempts), 'must not use $lt');
  });

  await t.test('A5 all three analysed models carry the fields and the queue index', () => {
    for (const name of ['Grievance', 'Content', 'NewsArticle']) {
      const Model = require(`../../src/models/${name}`);
      for (const field of [
        'analysis_status', 'analysis_attempts', 'analysis_error',
        'analysis_last_attempt_at', 'analysis_completed_at',
      ]) {
        assert.ok(Model.schema.paths[field], `${name} is missing ${field}`);
      }
      const idx = Model.schema.indexes().find((i) => i[1] && i[1].name === 'analysis_retry_queue');
      assert.ok(idx, `${name} is missing the analysis_retry_queue index`);
    }
  });
});

test('B. marking pending, complete, and giving up', async (t) => {
  await t.test('B1 pending increments attempts and records the reason', async () => {
    const M = fakeModel();
    await retry.markAnalysisPending(M, { id: 'g1' }, 'model timeout');
    const { update } = M.calls.updates[0];
    assert.deepEqual(update.$inc, { analysis_attempts: 1 });
    assert.equal(update.$set.analysis_status, 'pending');
    assert.equal(update.$set.analysis_error, 'model timeout');
    assert.ok(update.$set.analysis_last_attempt_at instanceof Date);
  });

  await t.test('B2 it does NOT write a verdict (complete-or-pending)', async () => {
    const M = fakeModel();
    await retry.markAnalysisPending(M, { id: 'g1' }, 'timeout');
    const json = JSON.stringify(M.calls.updates);
    for (const verdict of ['stance', 'sentiment', 'analyzed_at', 'risk_level']) {
      assert.ok(!json.includes(verdict),
        `marking pending must never write ${verdict} — a partial verdict is the bug this prevents`);
    }
  });

  await t.test('B3 a long reason is truncated rather than stored whole', async () => {
    const M = fakeModel();
    await retry.markAnalysisPending(M, { id: 'g1' }, 'x'.repeat(5000));
    assert.equal(M.calls.updates[0].update.$set.analysis_error.length, 300);
  });

  await t.test('B4 reaching the cap promotes the record to failed', async () => {
    const M = fakeModel({ attemptsAfter: MAX_ANALYSIS_ATTEMPTS });
    const result = await retry.markAnalysisPending(M, { id: 'g1' }, 'timeout');
    assert.equal(result, 'failed');
    const last = M.calls.updates[M.calls.updates.length - 1];
    assert.equal(last.update.$set.analysis_status, 'failed');
  });

  await t.test('B5 one attempt short of the cap stays pending', async () => {
    const M = fakeModel({ attemptsAfter: MAX_ANALYSIS_ATTEMPTS - 1 });
    assert.equal(await retry.markAnalysisPending(M, { id: 'g1' }, 'timeout'), 'pending');
  });

  await t.test('B6 complete clears the error and stamps the time', async () => {
    const M = fakeModel();
    await retry.markAnalysisComplete(M, { id: 'g1' });
    const { update } = M.calls.updates[0];
    assert.equal(update.$set.analysis_status, 'complete');
    assert.equal(update.$set.analysis_error, null);
    assert.ok(update.$set.analysis_completed_at instanceof Date);
  });

  await t.test('B7 complete does NOT reset the attempt count', async () => {
    const M = fakeModel();
    await retry.markAnalysisComplete(M, { id: 'g1' });
    const json = JSON.stringify(M.calls.updates[0].update);
    assert.ok(!json.includes('analysis_attempts'),
      'the attempt count is the record history — a post that needed five tries is worth finding later');
  });

  await t.test('B8 a missing record is handled, not thrown', async () => {
    const M = fakeModel({ notFound: true });
    assert.equal(await retry.markAnalysisPending(M, { id: 'gone' }, 'x'), null);
  });

  await t.test('B9 a database error never propagates to the ingest path', async () => {
    const exploding = {
      __modelName: 'Boom',
      findOneAndUpdate: async () => { throw new Error('connection lost'); },
      updateOne: async () => { throw new Error('connection lost'); },
    };
    assert.equal(await retry.markAnalysisPending(exploding, { id: 'g1' }, 'x'), null);
    assert.equal(await retry.markAnalysisComplete(exploding, { id: 'g1' }), null);
  });
});

test('C. the sweep is tenant-scoped and fails closed', async (t) => {
  await t.test('C1 withTenantId scopes the query to the tenant in context', async () => {
    const M = fakeModel({ candidates: [] });
    await asTenant('tenant-a', () => retry.retryModel(M, async () => true));
    assert.equal(M.calls.finds[0].tenant_id, 'tenant-a');
  });

  await t.test('C2 NO TENANT IN SCOPE => fails closed, reads nothing', () => {
    // A sweep that dropped its tenant filter would read and write across every tenant.
    assert.deepEqual(withTenantId(null), { tenant_id: NO_TENANT });
    assert.deepEqual(withTenantId(undefined, { a: 1 }), { a: 1, tenant_id: NO_TENANT });
  });

  await t.test('C3 the queue read carries BOTH the tenant and the pending filter', async () => {
    const M = fakeModel({ candidates: [] });
    await asTenant('tenant-b', () => retry.retryModel(M, async () => true));
    const filter = M.calls.finds[0];
    assert.equal(filter.tenant_id, 'tenant-b');
    assert.equal(filter.analysis_status, 'pending');
  });

  await t.test('C4 oldest attempt first, so nothing is starved by newer arrivals', () => {
    const fs = require('node:fs');
    const src = fs.readFileSync(
      require.resolve('../../src/services/analysisRetryService.js'), 'utf8');
    assert.match(src, /sort\(\{\s*analysis_last_attempt_at:\s*1\s*\}\)/);
  });

  await t.test('C5 each candidate is re-analysed and counted', async () => {
    const M = fakeModel({ candidates: [{ id: 'a', text: 'x' }, { id: 'b', text: 'y' }] });
    const seen = [];
    const res = await asTenant('t1', () => retry.retryModel(M, async (r) => { seen.push(r.id); return true; }));
    assert.deepEqual(seen, ['a', 'b']);
    assert.equal(res.picked, 2);
    assert.equal(res.completed, 2);
    assert.equal(res.failed, 0);
  });

  await t.test('C6 a thrower is counted as failed AND re-marked pending', async () => {
    const M = fakeModel({ candidates: [{ id: 'bad', text: 'x' }] });
    const res = await asTenant('t1', () => retry.retryModel(M, async () => { throw new Error('ollama busy'); }));
    assert.equal(res.failed, 1);
    const marked = M.calls.updates.find((u) => u.update.$set?.analysis_error === 'ollama busy');
    assert.ok(marked, 'a throwing retry must bump the attempt count, or it would retry for ever');
  });

  await t.test('C7 one failing record does not abort the batch', async () => {
    const M = fakeModel({ candidates: [{ id: 'a' }, { id: 'bad' }, { id: 'c' }] });
    const res = await asTenant('t1', () => retry.retryModel(M, async (r) => {
      if (r.id === 'bad') throw new Error('nope');
      return true;
    }));
    assert.equal(res.picked, 3);
    assert.equal(res.completed, 2);
    assert.equal(res.failed, 1);
  });

  await t.test('C8 a reanalyse returning false counts as failed, not a phantom success', async () => {
    const M = fakeModel({ candidates: [{ id: 'notext' }] });
    const res = await asTenant('t1', () => retry.retryModel(M, async () => false));
    assert.equal(res.failed, 1);
    assert.equal(res.completed, 0);
  });

  await t.test('C9 a queue read failure returns zeros instead of throwing', async () => {
    const M = {
      __modelName: 'Boom',
      find() { throw new Error('connection lost'); },
    };
    const res = await asTenant('t1', () => retry.retryModel(M, async () => true));
    assert.deepEqual(res, { picked: 0, completed: 0, failed: 0 });
  });

  await t.test('C10 an overlapping sweep is skipped, not stacked', async () => {
    // The work is LLM calls on a GPU shared with the police saga.
    let release;
    const slow = new Promise((r) => { release = r; });
    const tenants = [{ id: 't1' }];
    const handlers = {
      mentions: { model: fakeModel({ candidates: [{ id: 'a' }] }), reanalyse: () => slow },
    };
    const first = retry.sweepAllTenants(tenants, handlers);
    const second = await retry.sweepAllTenants(tenants, handlers);
    assert.deepEqual(second, { skipped: 'already_running' });
    release(true);
    await first;
  });
});

test('D. the marks are WIRED into the analysis failure paths', async (t) => {
  const fs = require('node:fs');
  const src = fs.readFileSync(
    require.resolve('../../src/services/grievanceService.js'), 'utf8');

  await t.test('D1 grievanceService imports the marks (not just calls them)', () => {
    // It called them without importing at one point: node --check passes and the
    // module loads, and it only fails as a ReferenceError at the moment an analysis
    // actually fails. This pins the import itself.
    assert.match(src, /require\('\.\/analysisRetryService'\)/,
      'the import must be present, not merely the call sites');
    assert.match(src, /markAnalysisPending/);
    assert.match(src, /markAnalysisComplete/);
  });

  await t.test('D2 a null analysis result is marked pending, not silently dropped', () => {
    // The guard also rejects INCOMPLETE results (pass_a_failed, stance fallback).
    const at = src.indexOf('if (!isCompleteResult(result))');
    assert.ok(at > 0, 'the null-result guard must still exist');
    const block = src.slice(at, at + 400);
    assert.match(block, /markAnalysisPending/,
      'a null result used to return silently, so the record was never looked at again');
  });

  await t.test('D3 a thrown analysis error is marked pending', () => {
    const at = src.indexOf('[GrievanceAnalysis] Failed for');
    assert.ok(at > 0);
    const block = src.slice(Math.max(0, at - 400), at + 200);
    assert.match(block, /markAnalysisPending/,
      'a model timeout must queue a retry, not just log');
  });

  await t.test('D4 a completed analysis is marked complete', () => {
    const at = src.indexOf('[GrievanceAnalysis] Completed for');
    const block = src.slice(Math.max(0, at - 300), at);
    assert.match(block, /markAnalysisComplete/);
  });

  await t.test('D5 a manually-reviewed record LEAVES the queue', () => {
    // Otherwise it is retried every sweep, skipped every time, burns through the
    // attempt cap, lands on 'failed', and is then hidden by displayGate for ever —
    // despite carrying a perfectly good human verdict.
    const at = src.indexOf('manually reviewed, not overwritten');
    assert.ok(at > 0);
    const block = src.slice(Math.max(0, at - 700), at);
    assert.match(block, /markAnalysisComplete/,
      'a human completed it, so it is complete');
  });

  await t.test('D6 the sweep is scheduled, and in BOTH engine and legacy mode', () => {
    const index = fs.readFileSync(require.resolve('../../src/index.js'), 'utf8');
    assert.match(index, /const startAnalysisRetryScheduler/, 'the scheduler must be defined');
    const callAt = index.search(/^\s*startAnalysisRetryScheduler\(\);/m);
    assert.ok(callAt > 0, 'the scheduler must actually be called');

    // It must not sit inside the `if (!useEngine)` branch: the display gate hides
    // unscored records in engine mode too, so the sweep that frees them must run there.
    const before = index.slice(0, callAt);
    const lastEngineBranch = before.lastIndexOf('if (!useEngine)');
    const lastCloser = before.lastIndexOf('}');
    assert.ok(lastCloser > lastEngineBranch,
      'startAnalysisRetryScheduler must not be nested inside the legacy-mode branch');
  });

  await t.test('D7 displayGate and the retry sweep reference one another', () => {
    // They are one feature. Each file should say so, so neither is removed alone.
    const gate = fs.readFileSync(require.resolve('../../src/config/displayGate.js'), 'utf8');
    const svc = fs.readFileSync(require.resolve('../../src/services/analysisRetryService.js'), 'utf8');
    assert.match(svc, /displayGate/, 'the sweep should name the gate it releases records from');
    assert.match(gate, /scored|analysis/i, 'the gate should explain what it waits for');
  });
});

test('E. the kill switch', async (t) => {
  await t.test('E1 the sweep is on by default', () => {
    assert.equal(retry._config.ENABLED, true);
  });

  await t.test('E2 ANALYSIS_RETRY_ENABLED=false disables it', async () => {
    const path = require.resolve('../../src/services/analysisRetryService.js');
    delete require.cache[path];
    process.env.ANALYSIS_RETRY_ENABLED = 'false';
    const off = require(path);
    assert.equal(off._config.ENABLED, false);
    assert.deepEqual(await off.sweepAllTenants([{ id: 't1' }], {}), { skipped: 'disabled' });
    const res = await asTenant('t1', () => off.retryModel(fakeModel(), async () => true));
    assert.deepEqual(res, { picked: 0, completed: 0, failed: 0 });

    delete require.cache[path];
    delete process.env.ANALYSIS_RETRY_ENABLED;
  });

  await t.test('E3 the attempt cap is configurable and at least 1', () => {
    assert.ok(MAX_ANALYSIS_ATTEMPTS >= 1);
  });
});

test('F. the sweep keeps the GPU busy', async (t) => {
  // A gate the test opens by hand, so it can count what is in flight at once.
  const gated = () => {
    let inFlight = 0; let peak = 0; const waiting = [];
    const reanalyse = () => new Promise((resolve) => {
      inFlight += 1; peak = Math.max(peak, inFlight);
      waiting.push(() => { inFlight -= 1; resolve(true); });
    });
    const releaseAll = async () => {
      while (waiting.length || inFlight) { while (waiting.length) waiting.shift()(); await new Promise((r) => setImmediate(r)); }
    };
    return { reanalyse, releaseAll, peak: () => peak };
  };
  const ids = (n) => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));

  await t.test('F1 records run in parallel, capped at the configured concurrency', async () => {
    const g = gated();
    const run = asTenant('t1', () => retry.retryModel(fakeModel({ candidates: ids(10) }), g.reanalyse));
    await new Promise((r) => setImmediate(r));
    await g.releaseAll();
    const res = await run;
    assert.equal(res.completed, 10);
    assert.equal(g.peak(), Math.min(retry._config.CONCURRENCY, 10));
    assert.ok(retry._config.CONCURRENCY >= 2, 'one at a time left Ollama slots idle');
  });

  await t.test('F2 tenants are swept side by side, not one after another', async () => {
    const started = [];
    let release;
    const hold = new Promise((r) => { release = r; });
    const handlers = {
      mentions: {
        model: fakeModel({ candidates: [{ id: 'a' }] }),
        reanalyse: async () => { started.push(1); await hold; return true; },
      },
    };
    const sweep = retry.sweepAllTenants([{ id: 't1' }, { id: 't2' }, { id: 't3' }], handlers);
    for (let i = 0; i < 20 && started.length < 3; i += 1) await new Promise((r) => setImmediate(r));
    assert.equal(started.length, 3, 'every tenant should have work in flight before any finishes');
    release();
    await sweep;
  });

  await t.test('F3 a full batch with progress asks for another run; a short one does not', async () => {
    const full = await retry.sweepAllTenants([{ id: 't1' }], {
      mentions: { model: fakeModel({ candidates: ids(3) }), reanalyse: async () => true },
    }, { limit: 3 });
    assert.equal(full.mentions.more, true);

    const short = await retry.sweepAllTenants([{ id: 't1' }], {
      mentions: { model: fakeModel({ candidates: ids(2) }), reanalyse: async () => true },
    }, { limit: 3 });
    assert.equal(short.mentions.more, false);

    // All failing (e.g. Ollama down) must not loop: it waits for the normal interval.
    const failing = await retry.sweepAllTenants([{ id: 't1' }], {
      mentions: { model: fakeModel({ candidates: ids(3) }), reanalyse: async () => false },
    }, { limit: 3 });
    assert.equal(failing.mentions.more, false);
  });

  await t.test('F4 the sweep runs in the bulk lane so fresh posts go first', () => {
    const fs = require('node:fs');
    const idx = fs.readFileSync(require.resolve('../../src/index.js'), 'utf8');
    assert.match(idx, /analyzeGrievanceContent\(record\.id, text, record\.platform, \{ priority: 'bulk' \}\)/);
    assert.match(idx, /reanalyseContent\(record\.id, \{ priority: 'bulk' \}\)/);
    const gs = fs.readFileSync(require.resolve('../../src/services/grievanceService.js'), 'utf8');
    assert.match(gs, /analyzeGrievanceContent = async \(grievanceId, text, platform, opts = \{\}\)/);
    assert.match(gs, /priority: opts\.priority/);
    const ms = fs.readFileSync(require.resolve('../../src/services/monitorService.js'), 'utf8');
    assert.match(ms, /reanalyseContent = async \(id, opts = \{\}\)[\s\S]{0,700}priority: opts\.priority/);
  });
});
