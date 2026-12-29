/**
 * heads — the standard subjects of political talk, the same for every party and every state.
 *
 * Most posts say the same thing in different words ("30 people joined the party", "a former
 * councillor took the scarf"), so shared phrases alone leave them unsorted. Each post that belongs to
 * no named subject of the period (subjects.js) is filed under the first head its reading fits.
 * No scheme, place, party or person is written here.
 *
 *   pos / neg  the title when the posts support / criticise the client ('' = not a head for that side)
 *   icon       picture on the card
 *   ask        what to do about the criticism when no supporting post of the period answers it
 *   rx         tested on the reading: its subject and its English line
 *   not        a reading that matches this belongs elsewhere
 */
const HEADS = [
  { key: 'money', icon: 'search', pos: '', neg: 'Allegations about money and jobs', ask: 'Publish the facts on each allegation', rx: /\bscams?\b|hawala|launder|brib|corrupt|embezzl|loot(ed|ing)?\b|cheat(ed|ing)? .{0,30}(lakh|crore|job)|collected .{0,40}(lakh|crore|money)|job (fraud|promise)|commission(s)? (taken|collected)|illegal (mining|sand|excavat)|into income/i },
  { key: 'cases', icon: 'shield', pos: 'Law, order and action taken', neg: 'Police cases and incidents', ask: 'State what action was taken', rx: /\barrest|\bcase(s)? (filed|registered|against)|filed (a )?case|\bFIR\b|\bremand|\bmurder|\btheft|harass|assault|\bpolice\b|\bcrime|\bincident\b|\bvictim|\bwarn(s|ed|ing)?\b.{0,40}(mafia|illegal|offender|action)|crack ?down/i },
  { key: 'others', icon: 'msg', pos: 'Praise from leaders of other parties', neg: '', other: true, rx: /\b(prais|prefer|choos|chose|choice|favou?rite|admir|laud|hail|considers?\b)/i },
  { key: 'joining', icon: 'plus', pos: 'New members and leaders joining', neg: 'Leaders and workers leaving', ask: 'Show who is joining and why', rx: /\bjoin(s|ed|ing)?\b (the |our |his |her |in )?.{0,30}(party|\bfold\b|presence)|new members?|membership|party scarf|joined .{0,40}(party|with (about|around|over|more))/i,
    negRx: /\b(quit|quits|resign(s|ed|ation)?|leav(e|es|ing)|left) .{0,25}(party|post)|defect/i },
  { key: 'inside', icon: 'users', pos: 'Party organisation and discipline', neg: 'Differences inside the party', ask: 'Show the party working as one team', rx: /show[- ]?cause|disciplin|organi[sz]ation(al)? (re|structure|work)|restructur|\bcommittee(s)?\b|in-?charge|party (office|headquarters|ranks)|internal|dissent|dispute|turmoil|faction|unrest|insult(s|ed)? (in|inside|within)|power cent(re|er)|disgrace|candidate selection|\bnotices?\b/i },
  { key: 'local', icon: 'flag', pos: 'Local elections and elected members', neg: 'Local elections', ask: 'Show the work of the elected members', rx: /sarpanch|\bward\b|municipal|corporat(or|ion)|council(l)?or|\bmayor|\bM?PTC|ZPTC|\bzilla\b|local (body|bodies|election)|(village|panchayat) (election|poll|seat)|elected (as|director|president|chair)/i },
  { key: 'water', icon: 'pin', pos: 'Drinking water', neg: 'Drinking water', ask: 'Show the connections given, village by village', rx: /drinking water|water (grid|supply|project|scheme|connection|tap)|safe water|jal jeevan|\btap(s| connection)/i },
  { key: 'farm', icon: 'sprout', pos: 'Farmers and fishermen', neg: 'Farmers and fishermen', ask: 'Show what reached farmers and fishermen', rx: /farmer|agricultur|\bcrops?\b|irrigation|paddy|fisher(m[ae]n|folk|y|ies)|livestock|\bdairy|procurement|\bmsp\b/i },
  { key: 'aid', icon: 'star', pos: 'Welfare and help to families', neg: 'Welfare schemes', ask: 'Show who received help and how much', rx: /welfare|pension|\bration\b|insurance|cheque|relief fund|donat|financial (help|aid|assistance)|compensation|received (rs\.? ?)?\d[\d,.]* ?(lakh|crore)|free (ration|bus|gas|treatment)|housing|house sites?|beneficiar/i },
  { key: 'health', icon: 'plus', pos: 'Health and sanitation', neg: 'Health and sanitation', ask: 'Show the hospitals and clean-up work done', rx: /hospital|health (centre|center|care|camp|service)|medical|disease|filaria|sanitation|clean(ed|ing|liness)|waste|garbage|drainage|swach|food safety/i },
  { key: 'learn', icon: 'users', pos: 'Schools, youth and jobs', neg: 'Schools, youth and jobs', ask: 'Show the schools, training and jobs created', rx: /school|college|universit|student|teacher|\beducation|\byouth\b|\bjobs?\b|employment|recruit|\bskill|\bsports?\b|unemploy/i },
  { key: 'women', icon: 'woman', pos: 'Women’s participation', neg: 'Women’s safety and rights', ask: 'Show the steps taken for women’s safety', rx: /\bwom[ae]n\b|\bmothers?\b|\bgirls?\b|mahila|nari\b/i, negRx: /\bwom[ae]n\b|\bgirls?\b/i },
  { key: 'nature', icon: 'sprout', pos: 'Forests and the environment', neg: 'Forests and the environment', ask: 'Show what is being protected and planted', rx: /forest|environment|wildlife|\bhills?\b|pollution|\btrees?\b|green (cover|belt)|\bmangrove|\bclimate/i },
  { key: 'faith', icon: 'dome', pos: 'Faith and culture', neg: 'Faith and religion', ask: 'State the position on faith once, with respect', rx: /temple|dharma|sanatan|hindu|deeksha|diksha|pilgrim|church|christian|mosque|muslim|islam|gurdwara|\bsikh|religio|\bswamy\b|\bdarshan|\bladdu|mother tongue|(respect|pride|speak|love).{0,30}language|language and culture|\bheritage|\bculture/i },
  { key: 'works', icon: 'pin', pos: 'Roads and development works', neg: 'Roads and development works', ask: 'Show finished works, with before and after pictures', rx: /\broads?\b|bridge|infrastructure|\bcanal|development (work|project|plan)|works? (worth|completed|done)|crores? .{0,40}(development|works?|projects?)|\bprojects?\b|model constituency|village development|rural development|panchayat ?(i|raj)|electric|\bairport|\bport\b|\brailway|industr(y|ies|ial)|invest(ment|ed|ing)/i },
  { key: 'alliance', icon: 'link', pos: 'The alliance', neg: 'Strain in the alliance', ask: 'Show one joint decision of the partners', rx: /alliance|coalition|\bNDA\b|\ballies\b|seat[- ]sharing/i },
  { key: 'centre', icon: 'train', pos: 'Ties with national leaders', neg: 'National leaders and the Centre', ask: 'Show what the Centre has given the state', rx: /prime minister|\bPM\b|\bdelhi\b|home minister|union (minister|government)|\bparliament|lok sabha|rajya sabha/i },
  { key: 'next', icon: 'up', pos: 'The call for the next election', neg: 'Doubts about the next election', ask: 'Show the work done so far', rx: /\b20(2[6-9]|3\d)\b.{0,40}(election|goal|roadmap|win|cm\b|chief minister)|(become|becoming|as|next|future|for) (the )?(next )?(cm\b|chief minister)|(will|can) (win|form (the )?government)|(cm|chief minister) .{0,12}in 20|next election|vote for|assembly seats?|\bwin the\b/i },
  { key: 'lead', icon: 'star', pos: 'Leadership and public service', neg: 'Remarks on the leader', ask: 'Show the leader’s work, not a reply to the remark', rx: /leadership|\bleader (who|with|and)|serv(e|es|ing) (the )?people|public service|for the people|people's (leader|happiness)|promise|honest|governance|commitment|\bvision\b|ideolog|solved .{0,30}problem|great(est)? (politician|leader|human)|best politician|\bpopular/i,
    negRx: /hypocri|\bslave|personal life|divorce|marriage|wedding|mental|\bbald|shav|switched between|\bstance|\bsilent\b|silence|not (speaking|responding)|speak up|integrity|achievement|cheating you|detrimental|lacks|tired|\bfans?\b|supporters/i },
];

/** Subjects where a supporting fact answers the criticism; remarks, quarrels, cases and faith are not answered with an event. */
const ANSWERED = new Set(['joining', 'local', 'water', 'farm', 'aid', 'health', 'learn', 'women', 'nature', 'works']);

const textOf = (x) => `${x.reading?.subject || ''} . ${x.line || x.reading?.line || ''}`;

/**
 * The head of one item, or null. `otherLeader(text)` tells whether a leader of another party is named.
 */
const headOf = (x, side, { otherLeader = () => false } = {}) => {
  const t = textOf(x); if (t.length < 12) return null;
  for (const h of HEADS) {
    if (!h[side] || (h.not && h.not.test(t))) continue;
    if (h.other && !otherLeader(t)) continue;
    if ((side === 'neg' && h.negRx ? h.negRx : h.rx).test(t)) return h;
  }
  return null;
};

module.exports = { HEADS, ANSWERED, headOf };
