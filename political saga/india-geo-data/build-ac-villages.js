// Build per-state  AC -> villages  lookup from SHRUG core keys.
// Chain: shrid_loc_names (village name) + shrid_frag_con08 (shrid->ac08) + ac08_name_key (ac name)
// Output: india-geo-data/ac-villages/<state-slug>.json  aligned to polygon state slugs.
const fs = require('fs'), readline = require('readline'), path = require('path');

const SAGA = path.resolve(__dirname, '../SAGA-FOR-BANDISUNJAY/political saga');
const CON = path.join(SAGA, 'shrug-con-keys-csv');
const SHR = path.join(SAGA, 'shrug-shrid-keys-csv');
const OUT = path.join(__dirname, 'ac-villages');
fs.mkdirSync(OUT, { recursive: true });

const slug = s => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const normAC = s => String(s || '').toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const TG_DISTRICTS = new Set(['adilabad','hyderabad','karimnagar','khammam','mahbubnagar','medak','nalgonda','nizamabad','rangareddi','warangal']);
// SHRUG 2001 state name -> polygon state slug (only where they differ)
const STATE_ALIAS = { 'orissa':'orissa', 'uttaranchal':'uttarkhand', 'uttarakhand':'uttarkhand', 'pondicherry':'puducherry', 'chhattisgarh':'chhattisgarh', 'chattisgarh':'chhattisgarh', 'jammu kashmir':'jammu-kashmir' };
const stateSlugFor = (stateName, district) => {
  if (stateName === 'andhra pradesh' && TG_DISTRICTS.has(district)) return 'telangana';
  if (stateName === 'andhra pradesh') return 'andhra-pradesh';
  return STATE_ALIAS[stateName] || slug(stateName);
};

function parseCsv(line){const o=[];let c='',q=false;for(const ch of line){if(ch==='"'){q=!q}else if(ch===','&&!q){o.push(c);c=''}else c+=ch}o.push(c);return o}

(async () => {
  // A. ac08_id -> {name, state, district}
  const acMeta = {};
  {
    const lines = fs.readFileSync(path.join(CON, 'ac08_name_key.csv'), 'utf8').trim().split(/\r?\n/);
    const h = lines[0].split(','), iId=h.indexOf('ac08_id'), iN=h.indexOf('ac08_name'), iS=h.indexOf('pc01_state_name'), iD=h.indexOf('pc01_district_name');
    for (let i=1;i<lines.length;i++){const f=lines[i].split(',');acMeta[f[iId]]={name:f[iN],state:f[iS],district:f[iD]};}
  }
  console.log('AC definitions loaded:', Object.keys(acMeta).length);

  // B. shrid2 -> dominant ac08_id
  const shr2ac = {}, bestWt = {};
  {
    const rl = readline.createInterface({ input: fs.createReadStream(path.join(CON, 'shrid_frag_con08_key.csv')) });
    let first = true, rows = 0;
    for await (const line of rl) { if (first){first=false;continue;} const f=line.split(',');const shrid=f[0],ac=f[2],wt=parseFloat(f[4]||'0');if(!acMeta[ac])continue;rows++;if(bestWt[shrid]===undefined||wt>bestWt[shrid]){bestWt[shrid]=wt;shr2ac[shrid]=ac;} }
    console.log('shrid fragments scanned; shrids mapped:', Object.keys(shr2ac).length);
  }

  // C. shrid2 -> village/town name ; bucket by state-slug -> ac08 -> Set(names)
  const states = {}; // slug -> { ac08_id -> {name,district, villages:Set} }
  {
    const rl = readline.createInterface({ input: fs.createReadStream(path.join(SHR, 'shrid_loc_names.csv')) });
    let first = true;
    for await (const line of rl) {
      if (first){first=false;continue;}
      const f = parseCsv(line); const shrid=f[0]; const ac=shr2ac[shrid]; if(!ac)continue;
      const meta = acMeta[ac];
      const nm = ((f[5]||'').trim() || (f[4]||'').trim() || (f[6]||'').trim()).toLowerCase();
      if(!nm) continue;
      const ss = stateSlugFor(meta.state, meta.district);
      const st = states[ss] || (states[ss] = {});
      const bucket = st[ac] || (st[ac] = { name: meta.name, district: meta.district, villages: new Set() });
      bucket.villages.add(nm);
    }
  }

  // D. write per-state files + summary
  const summary = [];
  for (const ss of Object.keys(states).sort()) {
    const acs = states[ss];
    const out = { state_slug: ss, generated_at: new Date().toISOString(), source: 'SHRUG v2.1 con08 + loc_names', acs: {} };
    let vCount = 0;
    for (const ac in acs) {
      const b = acs[ac];
      const villages = [...b.villages].sort();
      vCount += villages.length;
      const key = normAC(b.name);
      // merge if two ac08 ids normalize to same AC name
      if (out.acs[key]) { out.acs[key].villages = [...new Set([...out.acs[key].villages, ...villages])].sort(); }
      else out.acs[key] = { ac_name: b.name, district: b.district, villages };
    }
    fs.writeFileSync(path.join(OUT, ss + '.json'), JSON.stringify(out));
    summary.push({ state: ss, acs: Object.keys(out.acs).length, villages: vCount, kb: Math.round(fs.statSync(path.join(OUT, ss + '.json')).size/1024) });
  }
  summary.sort((a,b)=>b.villages-a.villages);
  let tot=0; summary.forEach(s=>tot+=s.villages);
  console.log('\nTOTAL villages/towns mapped (all India):', tot, 'across', summary.length, 'states\n');
  console.log('state'.padEnd(22),'ACs','villages','file');
  summary.forEach(s=>console.log(s.state.padEnd(22), String(s.acs).padStart(3), String(s.villages).padStart(7), '  '+s.kb+'KB'));
})();
