/**
 * jobs — Narrative Briefs being made, and finished ones waiting to be downloaded.
 *
 * Kept in memory: a report takes seconds to minutes and is downloaded at once, and after a restart
 * it is simply made again (the posts stay read). A job belongs to one tenant and is only ever
 * found by that tenant.
 */
const crypto = require('crypto');

const KEEP_MS = 30 * 60 * 1000; const MAX_JOBS = 60;
const AT_ONCE = Math.max(1, Number(process.env.NARRATIVE_JOBS_AT_ONCE) || 2);

const jobs = new Map(); const queue = []; let running = 0;

const sweep = () => {
  const now = Date.now();
  for (const [id, j] of jobs) if (j.finished && now - j.finished > KEEP_MS) jobs.delete(id);
  const old = [...jobs.values()].filter((j) => j.finished).sort((a, b) => a.finished - b.finished);
  while (jobs.size > MAX_JOBS && old.length) jobs.delete(old.shift().id);
};

const next = () => {
  while (running < AT_ONCE && queue.length) {
    const { job, work } = queue.shift(); running += 1; job.state = 'running';
    work((p) => { Object.assign(job, { stage: p.stage, done: p.done ?? null, total: p.total ?? null }); })
      .then((result) => { job.state = 'done'; job.result = result; }, (err) => {
        job.state = 'failed'; job.message = err.status === 400 ? err.message : 'The report could not be made. Please try again.';
        if (err.status !== 400) console.error(`[NarrativeBrief] ${err.stack || err.message}`);
      })
      .finally(() => { job.finished = Date.now(); running -= 1; next(); });
  }
};

/** Start a job, or join the one already making the same report for the same tenant. */
const startJob = ({ tenantId, key, work }) => {
  sweep();
  const same = [...jobs.values()].find((j) => j.tenantId === tenantId && j.key === key && !j.finished); if (same) return same;
  const job = { id: crypto.randomUUID(), tenantId, key, state: 'waiting', stage: null, done: null, total: null };
  // The work keeps the tenant of the request that asked for it, also when it starts later.
  const { AsyncResource } = require('async_hooks'); const inTenant = AsyncResource.bind(work);
  jobs.set(job.id, job); queue.push({ job, work: inTenant }); next();
  return job;
};
const findJob = (tenantId, id) => { sweep(); const j = jobs.get(String(id)); return j && tenantId && j.tenantId === tenantId ? j : null; };

module.exports = { startJob, findJob, _jobs: jobs };
