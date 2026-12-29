/**
 * client — who the Narrative Brief is about, and who the others are, for the tenant in scope.
 *
 * Everything comes from the tenant's own settings and roster (services/stance engine). There is
 * no party, person, place or rival written in the narrative code, so a new tenant needs nothing
 * here: its onboarding already filled in all of it.
 */
const words = (s) => String(s || '').toLowerCase().replace(/['’]s\b/g, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const { ourPartyEntity } = require('../brief/ourParty');

/** A name typed in small letters only ("bjp") is shown as a name. */
const appName = (s) => (/\p{Lu}/u.test(s) || !/^[a-z]/.test(s) ? s : s.length <= 6 ? s.toUpperCase() : s[0].toUpperCase() + s.slice(1));

/** The leader's seat can be part of an alias ("<seat> MLA"); a place is a subject, so it stays one. */
const without = (list, places) => { const out = new Set(places.flatMap(words)); return list.filter((w) => !out.has(w)); };

/** True for a text that names the client's side: its people, party, handles and tags, in any script of the roster. */
const flat = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const namesTest = (rows, extra) => {
  const all = [...rows.flatMap((e) => [e.canonical, ...(e.aliases || []), ...(e.handles || []).map((h) => (h && h.handle) || h)]), ...extra].map((s) => String(s || '').replace(/^[@#]/, '').trim());
  const long = [...new Set(all.map(flat))].filter((n) => [...n].length >= 5); const short = [...new Set(all.filter((n) => [...flat(n)].length >= 2 && [...flat(n)].length < 5))];
  const rx = short.length ? new RegExp(`(?<![\\p{L}\\p{M}])(?:${short.map(escapeRx).join('|')})(?![a-z])`, 'iu') : null; // "#BJP4India" and "BJP" both name it
  return (text) => { const t = flat(text); return long.some((n) => t.includes(n)) || (!!rx && rx.test(String(text || ''))); };
};

const describeClient = (engine, tenant = {}) => {
  const p = tenant.political_config || {}; const s = tenant.state_config || {};
  const entities = engine.entityList || [];
  const primary = engine.entities[engine.primaryTargetKey] || null;
  const code = String(engine.clientPartyCode || '').toLowerCase();
  const partyRow = ourPartyEntity(engine);

  // A single-politician tenant's report is about that person; a party tenant's is about the party.
  const isPerson = tenant.type === 'political' && !!(p.politician_name || primary?.canonical);
  const party = partyRow?.canonical || p.party_name || s.party_name || tenant.name || 'the party';
  const person = p.politician_name || primary?.canonical || '';
  const full = isPerson ? person : party;
  const short = isPerson ? person : (code ? code.toUpperCase() : party);

  const isOwn = (e) => e.alignment === 'ally' && (!code || !e.party || e.party === code);
  const nameOf = (list) => list.map((e) => e.canonical);
  const partyNames = (rows) => [...new Set(rows.flatMap((e) => [e.canonical, e.party, ...(e.aliases || [])]).filter((x) => x && String(x).length >= 3).map(String))];
  const parties = entities.filter((e) => e.type === 'party');
  const rivals = parties.filter((e) => e.alignment === 'opposition');
  const partners = parties.filter((e) => e.alignment === 'ally' && !isOwn(e));
  const rivalNames = [...new Set(entities.filter((e) => e.alignment === 'opposition').flatMap((e) => [e.canonical, ...(e.aliases || [])]).filter((x) => /^[\x20-\x7E]{3,}$/.test(String(x || ''))))];

  return {
    isPerson, full, short, code, party, person,
    app: appName(tenant.branding?.app_name || tenant.name || full),
    state: engine.stateName || p.state || s.state || '',
    stateSlug: tenant.location_config?.state_slug || s.state_slug || '',
    logo: tenant.branding?.logo_url || '',
    hasPartners: partners.length > 0,
    partnerCodes: partners.map((e) => String(e.party || e.canonical).toUpperCase()),
    rivalCodes: rivals.map((e) => String(e.party || e.canonical).toUpperCase()),
    isOwn,
    names: namesTest(entities.filter(isOwn), [full, party, code]),
    ownPeople: entities.filter((e) => e.type === 'person' && isOwn(e)),
    ownNames: [full, party, person, ...partyNames(partyRow ? [partyRow] : []), ...(primary ? [primary.canonical, ...(primary.aliases || [])] : [])].filter(Boolean),
    ownPartyNames: partyNames(partyRow ? [partyRow] : []),
    partnerNames: partyNames(partners), rivalPartyNames: partyNames(rivals),
    /** Matches a rival's name in an English line; never matches when the roster has no rivals. */
    rivalRx: rivalNames.length ? new RegExp(`(?<![\\w])(?:${rivalNames.sort((a, b) => b.length - a.length).map(escapeRx).join('|')})(?![\\w])`, 'i') : /(?!)/,
    leaderNames: nameOf(entities.filter((e) => e.type === 'person')),
    /** Words that say nothing about a subject for THIS client: its own name, its parties, its state. */
    plainWords: new Set([
      ...parties.flatMap((e) => [e.canonical, e.party, ...(e.aliases || [])]), full, party, engine.stateName, ...(engine.stateAliases || []),
      ...without([...(primary ? [primary.canonical, ...(primary.aliases || [])] : []), person].flatMap(words), [primary?.constituency, primary?.district, p.constituency]),
    ].flatMap(words)),
  };
};

module.exports = { describeClient, words, escapeRx };
