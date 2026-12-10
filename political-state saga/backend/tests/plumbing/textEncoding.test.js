/**
 * textEncoding — mojibake repair, encoding detection, and the write-path guard.
 *
 * The thing worth testing here is not "does it repair" but "does it ever damage
 * correct text". A repair function that is wrong in the hiding direction silently
 * rewrites a tenant's real content, which is unrecoverable. So every section below
 * pairs a repair case with a leave-alone case.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  fixMojibake,
  repairDeep,
  mojibakeGuardPlugin,
  looksDoubleEncoded,
  responseLooksDoubleEncoded,
  repairIfLossless,
  preferCleanText,
} = require('../../src/utils/textEncoding');

/** Produce real Latin-1 mojibake from correct text, the way a bad decode would. */
const mangleLatin1 = (text) => Buffer.from(text, 'utf8').toString('latin1');

const TELUGU = 'తలపై నీటి సమస్య';
const KANNADA = 'ರಸ್ತೆ ಸಮಸ್ಯೆ';
const DEVANAGARI = 'रस्ते की समस्या';

test('A. fixMojibake repairs Latin-1 damage exactly', async (t) => {
  await t.test('A1 Telugu round-trips byte-for-byte', () => {
    const broken = mangleLatin1(TELUGU);
    assert.notEqual(broken, TELUGU, 'precondition: the mangled form differs');
    assert.equal(fixMojibake(broken), TELUGU);
  });

  await t.test('A2 Kannada round-trips', () => {
    assert.equal(fixMojibake(mangleLatin1(KANNADA)), KANNADA);
  });

  await t.test('A3 Devanagari round-trips', () => {
    assert.equal(fixMojibake(mangleLatin1(DEVANAGARI)), DEVANAGARI);
  });

  await t.test('A4 repairing twice is not worse than repairing once', () => {
    const once = fixMojibake(mangleLatin1(TELUGU));
    assert.equal(fixMojibake(once), once, 'a repaired string must be left alone');
  });
});

test('B. it never damages text that is already correct', async (t) => {
  const SAFE = [
    TELUGU,
    KANNADA,
    DEVANAGARI,
    'plain ascii text',
    'Water supply disrupted in Ward 7',
    '',
    'emoji survive 🙂🙂🙂',
    'mixed తెలుగు and English in one line',
    '#హైదరాబాద్ trending',
    'https://example.com/path?a=1&b=2',
  ];

  for (const [i, value] of SAFE.entries()) {
    await t.test(`B${i + 1} unchanged: ${JSON.stringify(value.slice(0, 28))}`, () => {
      assert.equal(fixMojibake(value), value);
    });
  }

  await t.test('B11 a lone accented Latin name is not treated as mojibake', () => {
    // 'Ã' alone carries the signature but is not a 3-byte script: repairing it would
    // produce a replacement char, and the U+FFFD check must bail out.
    const name = 'José Álvarez';
    assert.equal(fixMojibake(name), name);
  });

  await t.test('B12 non-strings pass through untouched', () => {
    assert.equal(fixMojibake(null), null);
    assert.equal(fixMojibake(undefined), undefined);
    assert.equal(fixMojibake(42), 42);
    const d = new Date();
    assert.equal(fixMojibake(d), d);
  });
});

test('C. repairDeep walks structures without corrupting non-plain objects', async (t) => {
  await t.test('C1 repairs nested strings in plain objects and arrays', () => {
    const doc = {
      text: mangleLatin1(TELUGU),
      author: 'ascii',
      media: [{ caption: mangleLatin1(KANNADA) }],
      nested: { deep: { deeper: mangleLatin1(DEVANAGARI) } },
    };
    repairDeep(doc);
    assert.equal(doc.text, TELUGU);
    assert.equal(doc.media[0].caption, KANNADA);
    assert.equal(doc.nested.deep.deeper, DEVANAGARI);
    assert.equal(doc.author, 'ascii');
  });

  await t.test('C2 Dates, Buffers, RegExps and ObjectId-likes are left as the same object', () => {
    const date = new Date('2026-01-01');
    const buf = Buffer.from('abc');
    const rx = /x/g;
    const oid = { _bsontype: 'ObjectId', toString: () => 'oid' };
    const doc = { date, buf, rx, oid };
    repairDeep(doc);
    assert.equal(doc.date, date);
    assert.equal(doc.buf, buf);
    assert.equal(doc.rx, rx);
    assert.equal(doc.oid, oid);
  });

  await t.test('C3 live ODM instances are skipped, not written through', () => {
    // The performance guard: anything whose constructor is not Object is skipped.
    class FakeSubdoc {
      constructor() { this.text = mangleLatin1(TELUGU); }
    }
    const sub = new FakeSubdoc();
    const doc = { sub };
    repairDeep(doc);
    assert.equal(doc.sub, sub);
    assert.notEqual(sub.text, TELUGU, 'a live subdoc must be left for Mongoose to handle');
  });

  await t.test('C4 a cycle does not hang (depth cap)', () => {
    const a = { text: 'x' };
    a.self = a;
    assert.doesNotThrow(() => repairDeep(a));
  });

  await t.test('C5 null and undefined are safe', () => {
    assert.equal(repairDeep(null), null);
    assert.equal(repairDeep(undefined), undefined);
  });
});

test('D. the Mongoose plugin repairs on every write path', async (t) => {
  /** Minimal schema stub that records the hooks the plugin registers. */
  const makeSchemaStub = () => {
    const hooks = new Map();
    return {
      hooks,
      pre(names, fn) {
        for (const n of [].concat(names)) {
          if (!hooks.has(n)) hooks.set(n, []);
          hooks.get(n).push(fn);
        }
      },
    };
  };

  await t.test('D1 registers save, insertMany and all three update hooks', () => {
    const schema = makeSchemaStub();
    mojibakeGuardPlugin(schema);
    for (const hook of ['save', 'insertMany', 'updateOne', 'findOneAndUpdate', 'updateMany']) {
      assert.ok(schema.hooks.get(hook)?.length, `expected a pre(${hook}) hook`);
    }
  });

  await t.test('D2 save repairs the document body', () => {
    const schema = makeSchemaStub();
    mojibakeGuardPlugin(schema);
    const doc = { _doc: { text: mangleLatin1(TELUGU) } };
    let called = false;
    schema.hooks.get('save')[0].call(doc, () => { called = true; });
    assert.equal(doc._doc.text, TELUGU);
    assert.ok(called, 'next() must be called');
  });

  await t.test('D3 insertMany repairs every document', () => {
    const schema = makeSchemaStub();
    mojibakeGuardPlugin(schema);
    const docs = [{ text: mangleLatin1(TELUGU) }, { text: mangleLatin1(KANNADA) }];
    schema.hooks.get('insertMany')[0].call({}, () => {}, docs);
    assert.equal(docs[0].text, TELUGU);
    assert.equal(docs[1].text, KANNADA);
  });

  await t.test('D4 update repairs $set but NEVER the query filter', () => {
    const schema = makeSchemaStub();
    mojibakeGuardPlugin(schema);
    const filter = { text: mangleLatin1(TELUGU) };
    const update = { $set: { text: mangleLatin1(KANNADA) } };
    const ctx = { getUpdate: () => update, getFilter: () => filter };
    schema.hooks.get('updateOne')[0].call(ctx, () => {});
    assert.equal(update.$set.text, KANNADA, '$set is repaired');
    assert.equal(filter.text, mangleLatin1(TELUGU), 'the filter must be left exactly as given');
  });

  await t.test('D5 a top-level replacement field is repaired', () => {
    const schema = makeSchemaStub();
    mojibakeGuardPlugin(schema);
    const update = { text: mangleLatin1(TELUGU) };
    schema.hooks.get('updateOne')[0].call({ getUpdate: () => update }, () => {});
    assert.equal(update.text, TELUGU);
  });

  await t.test('D6 a throwing getUpdate never blocks the write', () => {
    const schema = makeSchemaStub();
    mojibakeGuardPlugin(schema);
    let called = false;
    const ctx = { getUpdate: () => { throw new Error('boom'); } };
    assert.doesNotThrow(() => schema.hooks.get('updateOne')[0].call(ctx, () => { called = true; }));
    assert.ok(called, 'next() must still be called when the guard fails');
  });

  await t.test('D7 the guard is attached to every real tenant model', () => {
    process.env.TENANT_DB_MODE = process.env.TENANT_DB_MODE || 'shared';
    for (const name of ['Grievance', 'Content', 'Alert', 'NewsArticle', 'Comment']) {
      const Model = require(`../../src/models/${name}`);
      assert.equal(Model.schema.__mojibakeGuarded, true, `${name} must carry the guard`);
    }
  });
});

test('E. Windows-1252 double-encoding is DETECTED, not repaired', async (t) => {
  // Built by mangling through cp1252's distinctive codepoints, which is what the
  // provider's bad decode produces. The virama byte 0x8D has no cp1252 mapping, so a
  // real sample carries U+FFFD.
  const DOUBLE_ENCODED = 'à°¤à°²à°ªà� à°¨à±‚à°Ÿà°¿';

  await t.test('E1 detects a double-encoded string', () => {
    assert.equal(looksDoubleEncoded(DOUBLE_ENCODED), true);
  });

  await t.test('E2 does not flag correct Indic text', () => {
    assert.equal(looksDoubleEncoded(TELUGU), false);
    assert.equal(looksDoubleEncoded(KANNADA), false);
  });

  await t.test('E3 does not flag a single accented character', () => {
    assert.equal(looksDoubleEncoded('José'), false, 'one pair is not a run');
  });

  await t.test('E4 short strings cannot be judged', () => {
    assert.equal(looksDoubleEncoded('Ã'), false);
    assert.equal(looksDoubleEncoded(''), false);
    assert.equal(looksDoubleEncoded(null), false);
  });

  await t.test('E5 repairIfLossless REFUSES when bytes were destroyed', () => {
    // This is the important one: a half-repair would write damaged Telugu to the DB.
    assert.equal(repairIfLossless(DOUBLE_ENCODED), null);
  });

  await t.test('E6 repairIfLossless returns null for text that is not double-encoded', () => {
    assert.equal(repairIfLossless(TELUGU), null);
    assert.equal(repairIfLossless('plain'), null);
  });

  await t.test('E7 responseLooksDoubleEncoded finds corruption nested deep in a payload', () => {
    // Built by nesting rather than by a literal, so the depth is explicit and cannot
    // be miscounted. A real tweet sits ~11 levels down a timeline payload.
    const PATH = [
      'data', 'user', 'result', 'timeline', 'instructions', 'entries',
      'content', 'itemContent', 'tweet_results', 'result', 'legacy', 'full_text',
    ];
    const nest = (keys, leaf) =>
      keys.length === 0 ? leaf : { [keys[0]]: nest(keys.slice(1), leaf) };

    const payload = nest(PATH, DOUBLE_ENCODED);
    assert.equal(responseLooksDoubleEncoded(payload), true);
  });

  await t.test('E7b corruption is found through arrays as well as objects', () => {
    const payload = { instructions: [{ entries: [{ legacy: { full_text: DOUBLE_ENCODED } }] }] };
    assert.equal(responseLooksDoubleEncoded(payload), true);
  });

  await t.test('E7c corruption deeper than the scan cap is not claimed to be found', () => {
    // Honest about its own limit: 20 levels is past MAX_SCAN_DEPTH (16), so this
    // returns false. Documented here so the cap is a known bound, not a surprise.
    const deep = Array.from({ length: 20 }, (_, i) => `k${i}`);
    const nest = (keys, leaf) =>
      keys.length === 0 ? leaf : { [keys[0]]: nest(keys.slice(1), leaf) };
    assert.equal(responseLooksDoubleEncoded(nest(deep, DOUBLE_ENCODED)), false);
  });

  await t.test('E8 a clean payload is not flagged', () => {
    const payload = { data: { entries: [{ legacy: { full_text: TELUGU } }] } };
    assert.equal(responseLooksDoubleEncoded(payload), false);
  });

  await t.test('E9 a corrupt author bio is caught even when the post is ASCII', () => {
    const payload = {
      tweet: { legacy: { full_text: 'plain english post' } },
      user: { legacy: { description: DOUBLE_ENCODED } },
    };
    assert.equal(responseLooksDoubleEncoded(payload), true,
      'the provider mangles a whole response or none of it');
  });

  await t.test('E10 scanning odd payloads is safe', () => {
    assert.equal(responseLooksDoubleEncoded(null), false);
    assert.equal(responseLooksDoubleEncoded(undefined), false);
    assert.equal(responseLooksDoubleEncoded(42), false);
    assert.equal(responseLooksDoubleEncoded([]), false);
  });
});

test('F. preferCleanText protects stored text from a bad poll', async (t) => {
  const DOUBLE_ENCODED = 'à°¤à°²à°ªà� à°¨à±‚à°Ÿà°¿';

  await t.test('F1 a garbled incoming copy does NOT overwrite clean stored text', () => {
    assert.equal(preferCleanText(DOUBLE_ENCODED, TELUGU), TELUGU);
  });

  await t.test('F2 a clean incoming copy replaces garbled stored text', () => {
    assert.equal(preferCleanText(TELUGU, DOUBLE_ENCODED), TELUGU);
  });

  await t.test('F3 normal updates still go through', () => {
    assert.equal(preferCleanText('new text', 'old text'), 'new text');
  });

  await t.test('F4 missing values fall back sensibly', () => {
    assert.equal(preferCleanText('', 'stored'), 'stored');
    assert.equal(preferCleanText(null, 'stored'), 'stored');
    assert.equal(preferCleanText('incoming', ''), 'incoming');
    assert.equal(preferCleanText('incoming', null), 'incoming');
  });

  await t.test('F5 both garbled keeps the incoming one (no clean copy to protect)', () => {
    assert.equal(preferCleanText(DOUBLE_ENCODED, DOUBLE_ENCODED), DOUBLE_ENCODED);
  });
});
