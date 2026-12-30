/**
 * Every filter a link can carry must be read by the page it opens.
 *
 * Links and pages used to disagree in silence: a page dropped a filter it did not know and showed the whole
 * list, or read it as another one and showed nothing.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');
const load = () => import(`data:text/javascript;base64,${Buffer.from(read('lib/evidenceLinks.js')).toString('base64')}`);

const reads = (source, name) => source.includes(`searchParams.get('${name}')`) || read('lib/evidenceLinks.js').includes(`params.get('${name}')`);

test('Mentions reads every filter a link may give it', async () => {
  const { MENTION_FILTERS } = await load();
  const page = read('pages/Grievances.js');
  for (const name of MENTION_FILTERS) assert.ok(reads(page, name), `Grievances.js never reads "${name}"`);
});

test('Alerts reads every filter a link may give it', async () => {
  const { ALERT_FILTERS } = await load();
  const page = read('pages/Alerts.js');
  for (const name of ALERT_FILTERS) assert.ok(reads(page, name), `Alerts.js never reads "${name}"`);
});

test('a filter the page does not know is refused, and an empty one is left out', async () => {
  const { mentionsLink, alertsLink } = await load();
  assert.throws(() => mentionsLink({ location_district: 'X' }));
  assert.throws(() => alertsLink({ alertId: 'X' }));
  assert.equal(mentionsLink({ stance: '', platform: 'all', sentiment: null }), '/grievances');
  assert.equal(alertsLink({ status: 'escalated' }), '/alerts?status=escalated');
});

test('no page writes an address of Mentions or Alerts by hand', () => {
  const offenders = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return walk(full);
    if (/\.jsx?$/.test(e.name) && /['"`]\/(grievances|alerts)\?\$?\{?[a-z]/i.test(fs.readFileSync(full, 'utf8')) && !UNREACHED.has(e.name)) offenders.push(e.name);
    return undefined;
  });
  // Pages that no menu, role or link opens.
  const UNREACHED = new Set(['Dashboard.js', 'GenerateReport.jsx', 'XMonitor.js', 'YouTubeMonitor.js', 'POIDetail.jsx']);
  walk(SRC);
  assert.deepEqual(offenders, []);
});

test('an account opens on its own platform', async () => {
  const { profileUrl } = await load();
  assert.equal(profileUrl('x', '@name'), 'https://x.com/name');
  assert.equal(profileUrl('youtube', 'UCE5RIa7b_JIK0a31Uaq4xRw'), 'https://www.youtube.com/channel/UCE5RIa7b_JIK0a31Uaq4xRw');
  assert.equal(profileUrl('facebook', 'https://facebook.com/p'), 'https://facebook.com/p');
  assert.equal(profileUrl('whatsapp', 'x'), null);
  assert.equal(profileUrl('x', ''), null);
});
