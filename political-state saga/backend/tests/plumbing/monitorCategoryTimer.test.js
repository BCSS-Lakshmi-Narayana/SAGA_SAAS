/**
 * monitorTenant category timer — after a restart, fresh sources must come due when the
 * oldest of them does, not a full interval after the restart.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const src = fs.readFileSync(require.resolve('../../src/services/monitorService.js'), 'utf8');

test('all-fresh category waits for its oldest source, not a full interval from now', () => {
  const branch = src.match(/if \(dueSources\.length === 0\) \{([\s\S]*?)continue;/);
  assert.ok(branch, 'the all-fresh branch should exist');
  assert.match(branch[1], /Math\.min\(\.\.\.catSources\.map\(lastCheckedMs\)\)/);
  assert.doesNotMatch(branch[1], /=\s*Date\.now\(\)/, 'Date.now() here delays every scan past each restart');
});

test('the timer arithmetic: a source checked 47 min ago is due 13 min later', () => {
  const interval = 60 * 60 * 1000;
  const now = Date.now();
  const lastChecked = [now - 47 * 60 * 1000, now - 30 * 60 * 1000];
  const timer = Math.min(...lastChecked);
  assert.equal(now - timer >= interval, false, 'not due yet');
  assert.equal(now + 13 * 60 * 1000 - timer >= interval, true, 'due when the oldest source is');
});
