/**
 * ourParty — which party on the roster is the client's own.
 *
 * Read from what every tenant already has: the client's party code (its settings, else the
 * leader's own party) and the roster's camps. A partner in the client's alliance is on the same
 * side but is another party, so it is never picked. No setting has to be filled in for this.
 */
const norm = (v) => String(v || '').trim().toLowerCase();

/** The roster row of the client's party, or null when the roster has none. */
const ourPartyEntity = (engine) => {
  const list = engine?.entityList || [];
  const set = engine?.clientPartyKey && list.find((e) => e.key === engine.clientPartyKey);
  if (set) return set;
  const allies = list.filter((e) => e.type === 'party' && e.alignment === 'ally');
  const leader = engine?.primaryTargetKey && list.find((e) => e.key === engine.primaryTargetKey);
  for (const code of [norm(engine?.clientPartyCode), norm(leader?.party)].filter(Boolean)) {
    const hit = allies.find((e) => [e.party, e.key, e.canonical, ...(e.aliases || [])].some((x) => norm(x) === code));
    if (hit) return hit;
  }
  // No code anywhere: one ally party can only be the client's. With two there is nothing to go by.
  return allies.length === 1 ? allies[0] : null;
};

/**
 * A test for tags that carry the party's code: "@APX4State" and "#APX" name the party even when the
 * roster does not list that account. In capitals and as the start of a tag only, because in running
 * text a code can be an ordinary word.
 */
const partyTagTest = (entity) => {
  const code = String(entity?.party || '').trim().toUpperCase();
  if (!/^[A-Z]{2,8}$/.test(code)) return () => false;
  const rx = new RegExp(`[@#]${code}(?![A-Za-z])`);
  return (text) => rx.test(String(text || ''));
};

module.exports = { ourPartyEntity, partyTagTest };
