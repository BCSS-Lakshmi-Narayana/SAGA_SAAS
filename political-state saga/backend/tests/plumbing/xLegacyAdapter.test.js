/**
 * xLegacyAdapter — new X layout rewritten into the old one.
 *
 * What makes this worth testing: rapidApiXService reads the OLD layout in ~55 places.
 * If the adapter is wrong the failure is silent — a search returns zero posts and
 * nothing throws, which is exactly how this went unnoticed in the clone. So the tests
 * assert against the field names the parsers actually read, and section D checks the
 * adapter is reachable from the one place every response passes through.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { adaptXPayload, toLegacyMedia, unwrapTweet } = require('../../src/utils/xLegacyAdapter');

/** A post in the NEW layout, as the provider serves it since 3 Dec 2026. */
const newLayoutTweet = (over = {}) => ({
  __typename: 'Tweet',
  rest_id: '1800000000000000001',
  details: {
    full_text: 'నీటి సమస్య in ward 7',
    created_at_ms: 1764547200000,
    display_text_range: [0, 24],
    hashtag_entities: [{ text: 'water' }],
    cashtag_entities: [],
  },
  counts: {
    favorite_count: 12,
    retweet_count: 3,
    reply_count: 4,
    quote_count: 1,
    bookmark_count: 2,
  },
  core: { user_results: { result: { rest_id: '99' } } },
  mention_entities: [{ id_str: '55', screen_name: 'someone' }],
  url_entities: [{ expanded_url: 'https://example.com' }],
  media_entities: [],
  ...over,
});

const newLayoutUser = (over = {}) => ({
  __typename: 'User',
  rest_id: '99',
  core: { name: 'Example Person', screen_name: 'exampleperson', created_at_ms: 1500000000000 },
  avatar: { image_url: 'https://img.example/a.jpg' },
  relationship_counts: { followers: 4321, following: 77 },
  verification: { verified: false, is_blue_verified: true },
  profile_bio: { description: 'bio text' },
  location: { location: 'Hyderabad' },
  ...over,
});

test('A. a new-layout tweet becomes readable as legacy', async (t) => {
  await t.test('A1 the fields the parsers read are all populated', () => {
    const t1 = newLayoutTweet();
    adaptXPayload({ tweet: t1 });

    assert.equal(t1.legacy.full_text, 'నీటి సమస్య in ward 7');
    assert.equal(t1.legacy.id_str, '1800000000000000001');
    assert.equal(t1.legacy.favorite_count, 12);
    assert.equal(t1.legacy.retweet_count, 3);
    assert.equal(t1.legacy.reply_count, 4);
    assert.equal(t1.legacy.quote_count, 1);
    assert.equal(t1.legacy.user_id_str, '99');
  });

  await t.test('A2 created_at becomes a parseable date string', () => {
    const t1 = newLayoutTweet();
    adaptXPayload({ tweet: t1 });
    const parsed = new Date(t1.legacy.created_at);
    assert.ok(!Number.isNaN(parsed.getTime()), 'created_at must parse');
    assert.equal(parsed.getTime(), 1764547200000);
  });

  await t.test('A3 entities land where extractors look for them', () => {
    const t1 = newLayoutTweet();
    adaptXPayload({ tweet: t1 });
    assert.deepEqual(t1.legacy.entities.hashtags, [{ text: 'water' }]);
    assert.equal(t1.legacy.entities.urls[0].expanded_url, 'https://example.com');
    assert.equal(t1.legacy.entities.user_mentions[0].id_str, '55');
  });

  await t.test('A4 Indic text is not altered by the rewrite', () => {
    const t1 = newLayoutTweet();
    adaptXPayload({ tweet: t1 });
    assert.ok(t1.legacy.full_text.includes('నీటి'), 'Telugu must survive verbatim');
  });
});

test('B. an already-old payload is left alone', async (t) => {
  await t.test('B1 an existing legacy.full_text is never overwritten', () => {
    const t1 = {
      __typename: 'Tweet',
      rest_id: '1',
      legacy: { full_text: 'ORIGINAL', favorite_count: 500 },
      details: { full_text: 'NEW SHAPE' },
      counts: { favorite_count: 1 },
    };
    adaptXPayload({ t1 });
    assert.equal(t1.legacy.full_text, 'ORIGINAL', 'old layout wins');
    assert.equal(t1.legacy.favorite_count, 500);
  });

  await t.test('B2 a tweet with no `details` is untouched', () => {
    const t1 = { __typename: 'Tweet', rest_id: '1', legacy: { full_text: 'x' } };
    const before = JSON.stringify(t1);
    adaptXPayload({ t1 });
    assert.equal(JSON.stringify(t1), before);
  });

  await t.test('B3 running the adapter twice changes nothing the second time', () => {
    const payload = { tweet: newLayoutTweet(), user: newLayoutUser() };
    adaptXPayload(payload);
    const once = JSON.stringify(payload);
    adaptXPayload(payload);
    assert.equal(JSON.stringify(payload), once, 'must be idempotent');
  });
});

test('C. users, entries, media and odd input', async (t) => {
  await t.test('C1 user core fields become legacy fields', () => {
    const u = newLayoutUser();
    adaptXPayload({ u });
    assert.equal(u.legacy.screen_name, 'exampleperson');
    assert.equal(u.legacy.name, 'Example Person');
    assert.equal(u.legacy.followers_count, 4321);
    assert.equal(u.legacy.friends_count, 77);
    assert.equal(u.legacy.description, 'bio text');
    assert.equal(u.legacy.location, 'Hyderabad');
    assert.equal(u.legacy.profile_image_url_https, 'https://img.example/a.jpg');
    assert.equal(u.is_blue_verified, true);
  });

  await t.test('C2 timeline entry keys are renamed to what the cursor logic reads', () => {
    const payload = {
      entries: [
        { entry_id: 'tweet-1', sort_index: '99', __typename: 'TimelineTimelineItem', content: { itemContent: {} } },
        { entry_id: 'cursor-bottom-1', __typename: 'TimelineTimelineCursor', cursor_type: 'Bottom', value: 'abc' },
      ],
    };
    adaptXPayload(payload);
    assert.equal(payload.entries[0].entryId, 'tweet-1');
    assert.equal(payload.entries[0].sortIndex, '99');
    assert.equal(payload.entries[1].cursorType, 'Bottom',
      'pagination stops dead without cursorType');
  });

  await t.test('C3 TimelineTimelineItem content is exposed as itemContent', () => {
    const node = { __typename: 'TimelineTimelineItem', content: { tweet_results: { result: {} } } };
    adaptXPayload({ node });
    assert.ok(node.itemContent, 'parsers read entry.content.itemContent');
  });

  await t.test('C4 a new-layout photo becomes a legacy media item', () => {
    const media = toLegacyMedia({
      id_str: '7',
      url: 'https://t.co/x',
      media_results: { result: { media_id: '7', media_key: '3_7', media_info: { __typename: 'ApiImage', original_img_url: 'https://img/p.jpg' } } },
    });
    assert.equal(media.type, 'photo');
    assert.equal(media.media_url_https, 'https://img/p.jpg');
  });

  await t.test('C5 a video carries variants and duration', () => {
    const media = toLegacyMedia({
      id_str: '8',
      media_results: { result: { media_info: {
        __typename: 'ApiVideo',
        duration_millis: 30000,
        aspect_ratio: { numerator: 16, denominator: 9 },
        preview_image: { original_img_url: 'https://img/v.jpg' },
        variants: [{ bit_rate: 832000, content_type: 'video/mp4', url: 'https://v/1.mp4' }],
      } } },
    });
    assert.equal(media.type, 'video');
    assert.equal(media.video_info.duration_millis, 30000);
    assert.deepEqual(media.video_info.aspect_ratio, [16, 9]);
    assert.equal(media.video_info.variants[0].bitrate, 832000);
  });

  await t.test('C6 an already-legacy media item passes straight through', () => {
    const old = { media_url_https: 'https://img/old.jpg', type: 'photo' };
    assert.equal(toLegacyMedia(old), old);
  });

  await t.test('C7 unwrapTweet peels visibility wrappers', () => {
    const inner = { rest_id: '5', legacy: { full_text: 'x' } };
    assert.equal(unwrapTweet({ __typename: 'TweetWithVisibilityResults', tweet: inner }), inner);
    assert.equal(unwrapTweet({ result: inner }), inner);
  });

  await t.test('C8 quote and reply ids are carried across', () => {
    const t1 = newLayoutTweet({
      reply_to_results: { rest_id: '111' },
      reply_to_user_results: { result: { rest_id: '222', core: { screen_name: 'replied_to' } } },
      quoted_tweet_results: { rest_id: '333', result: { rest_id: '333' } },
    });
    adaptXPayload({ t1 });
    assert.equal(t1.legacy.in_reply_to_status_id_str, '111');
    assert.equal(t1.legacy.in_reply_to_user_id_str, '222');
    assert.equal(t1.legacy.in_reply_to_screen_name, 'replied_to');
    assert.equal(t1.legacy.is_quote_status, true);
    assert.equal(t1.legacy.quoted_status_id_str, '333');
  });

  await t.test('C9 non-X and malformed input is returned unharmed', () => {
    assert.equal(adaptXPayload(null), null);
    assert.equal(adaptXPayload(undefined), undefined);
    assert.equal(adaptXPayload(42), 42);
    const unrelated = { hello: 'world', list: [1, 2, 3] };
    assert.deepEqual(adaptXPayload(unrelated), { hello: 'world', list: [1, 2, 3] });
  });

  await t.test('C10 a cyclic payload does not hang', () => {
    const node = { __typename: 'Tweet', rest_id: '1', details: { full_text: 'x' }, counts: {} };
    node.self = node;
    assert.doesNotThrow(() => adaptXPayload({ node }));
  });
});

test('D. the adapter is actually reachable from the ingest path', async (t) => {
  await t.test('D1 rapidApiXService requires both the adapter and the encoding detector', () => {
    const fs = require('node:fs');
    const src = fs.readFileSync(
      require.resolve('../../src/services/rapidApiXService.js'), 'utf8');
    assert.match(src, /require\('\.\.\/utils\/xLegacyAdapter'\)/,
      'the adapter must be imported');
    assert.match(src, /require\('\.\.\/utils\/textEncoding'\)/,
      'the encoding detector must be imported');
  });

  await t.test('D2 both run inside rapidRequestX, the single axios call', () => {
    // 12 call sites reach rapidRequestX directly, bypassing rapidGet, so wiring this
    // into rapidGet would miss most of the traffic. This pins it to the right place.
    const fs = require('node:fs');
    const src = fs.readFileSync(
      require.resolve('../../src/services/rapidApiXService.js'), 'utf8');
    const start = src.indexOf('const rapidRequestX');
    const end = src.indexOf('const rapidGet');
    assert.ok(start >= 0 && end > start, 'both functions must still exist');
    const body = src.slice(start, end);
    assert.match(body, /adaptXPayload\(/, 'adaptXPayload must run inside rapidRequestX');
    assert.match(body, /responseLooksDoubleEncoded\(/, 'the garble check must run there too');
  });

  await t.test('D3 a garbled response triggers a re-request rather than being stored', () => {
    const fs = require('node:fs');
    const src = fs.readFileSync(
      require.resolve('../../src/services/rapidApiXService.js'), 'utf8');
    const start = src.indexOf('const rapidRequestX');
    const body = src.slice(start, src.indexOf('const rapidGet'));
    const checkAt = body.indexOf('responseLooksDoubleEncoded(');
    const retryAfter = body.indexOf('rapidRequestX(config, retryCount + 1)', checkAt);
    assert.ok(retryAfter > checkAt,
      'the garble check must be followed by a retry, since the damage is irreversible');
  });
});
