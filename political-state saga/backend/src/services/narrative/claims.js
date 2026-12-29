/**
 * claims — what a line SAYS, taken out of the sentence that reports it.
 *
 *   "The minister says the state needs one plan for jobs."  →  "The state needs one plan for jobs"
 *
 * Used for "Message to use" and "Turn it into", so those lines are always something that was
 * really said in the period. A sentence that fits none of the forms gives null. The rivals' names
 * come from the tenant's roster (client.rivalRx).
 */
const PRAISE = 'thank(?:s|ed)?|credit(?:s|ed)?|prais(?:es|ed)|hail(?:s|ed)|laud(?:s|ed)|applaud(?:s|ed)';
const FORMS = [
  [/\b(?:says?|said|declare[sd]?|believe[sd]?|insist(?:s|ed)?|stress(?:es|ed)?|add(?:s|ed)|note[sd]|explain(?:s|ed)?|state[sd]|assure[sd]?|saying|assuring)(?: that)? (.+)$/i, (m) => m[1]],
  [/\b(?:tells?|told|remind(?:s|ed)|assure[sd]?) (?:[\w'’-]+ ){1,5}?(?:that )(.+)$/i, (m) => m[1]],
  [/\b(?:promise[sd]?|pledge[sd]?|vow(?:s|ed)|resolve[sd]) to (.+)$/i, (m) => m[1]],
  [/\b(?:calls?|called|calling) (the [\w'’ -]{3,45}?|[A-Z][\w'’ -]{3,40}?) (?:as )?((?:an?|the) .+)$/, (m) => `${m[1]} is ${m[2]}`],
  [/(?<!['’]s |the |their |his |her )\b(?:asks? for|called for|calls? for|seeks?|appeals? for|demands?|demanded) (.+)$/i, (m) => m[1]],
  [new RegExp(`\\b(?:${PRAISE}) (.{2,40}?) for (?!passing\\b|raising\\b|ending\\b|being\\b|winning\\b|having\\b)([a-z]+ing\\b .+)$`, 'i'), (m) => `${m[1]} ${/ and /.test(m[1]) ? 'are' : 'is'} ${m[2]}`],
];
/** Not for the client to say: a complaint, a forecast by number, coarse words, or a note about the post itself. */
const NOT_A_MESSAGE = /\bgods?\b|avatar|feels like|\bfuneral|\bsalut|\brivals?\b|opponents?|opposition|\bfail|attack|\bagainst\b|loot|\bbroke|lawless|blam|accus|expos|\bend(ed)? of\b|gangster|\bmock|taunt|\bliar|\blies\b|fake|corrupt|scam|misgovern|crisis|suffer|ruin|destroy|rumou?r|resign|\bquit|arrest|notice|publicity|hashtag|\bwar\b|\bstuck\b|\bseats?\b|vote share|this post|the post|channel|slogan|video|reel\b|clip\b|criticis|criticiz|insult|death|died|murder|suicide/i;
const HANGING = /^(he|she|they|it|his|her|their|its|this|that|these|those|who|which|and|but|to|of|by|in|on|at|as|with|also|only|not|no|both|him|them|even|being|having|for|after|same|the same|what|how|why|when|if|there|everyone|someone)\b/i;
const UNCLEAR = /\b(?:he|she|him|his|her|them|their|our|my|me|us)\b|\bmeetings?\b|\bpost$|, (?:citing|promoting|tagging|thanking|naming|listing|using|with)\b|^(?:always|never|now|ever)\b|\b(them|it|this|that|so|him|her|these|those|there|too)$/i;

/** "The state is ready" says something; "Job security for youth" only names it. */
const STATEMENT = /\b(is|are|was|were|will|can|must|should|has|have|needs?|shows?|gives?|gave|makes?|made|stands?|works?|wants?|brings?|brought|spent|gets?|got|takes?|took|builds?|built|opened|completed|provides?|provided|supports?)\b/i;
const isClean = (line, client) => { const t = String(line || ''); return !NOT_A_MESSAGE.test(t) && !client.rivalRx.test(t); };

const claimOf = (line, client, max = 88) => {
  const t = String(line || '').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  for (const [rx, take] of FORMS) {
    const m = t.match(rx); if (!m) continue;
    const c = take(m).replace(/[,;:]$/, '').trim();
    if (c.length < 16 || c.length > max || c.split(' ').length < 4 || HANGING.test(c) || UNCLEAR.test(c) || !STATEMENT.test(c) || !isClean(c, client) || /…|["“”]/.test(c)) continue;
    return c[0].toUpperCase() + c.slice(1);
  }
  return null;
};

module.exports = { claimOf, isClean, NOT_A_MESSAGE };
