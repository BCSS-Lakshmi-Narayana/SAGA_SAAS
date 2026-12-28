/**
 * xAnyLayout.test.js — X answers are read whatever layout the provider sends.
 *
 * The provider changed the layout on 3, 16 and 28 Dec 2026. Each time the app got status 200,
 * read no post, saved nothing and said nothing. Now posts are recognised by what cannot change
 * (id, text, author); an answer that still cannot be read is reported; and the days missed are
 * fetched later, per account and so per tenant. Offline: the gateway is stubbed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const blugate = require('../../src/services/blugate');
const { adaptXPayload } = require('../../src/utils/xLegacyAdapter');
const { normalizeTweet } = require('../../src/services/rapidApiXService');
const { searchMentions, __private: { catchUpStart, fetchTweetById, upsertXGrievancesForSource } } = require('../../src/services/grievanceService');

const ID = '2137407764767051854'; const QUOTED = '2137398352669278236'; const PARENT = '2137227377017278634'; // made 28 Dec 2026
const TEXT = '@leader ਪੰਜਾਬ తెలుగు #Punjab';
const IMG = 'https://pbs.twimg.com/amplify_video_thumb/1/img/a.jpg'; const LOW = 'https://video.twimg.com/v/320x568/a.mp4?tag=1'; const HIGH = 'https://video.twimg.com/v/1080x1920/a.mp4?tag=1';
const copy = (x) => JSON.parse(JSON.stringify(x));

const social = (over = {}) => ({
  entity_type: 'social_post', id: ID, title: TEXT, text: TEXT, username: 'fan', url: `https://x.com/fan/status/${ID}`, created_at: '2026-12-28T04:38:16.000Z',
  metrics: { likes: 4, comments: 2, shares: 1, views: null, quotes: 0, bookmarks: 0 }, links: [],
  media: [{ type: 'video', url: IMG, thumbnail_url: IMG, video_info: { variants: [{ url: LOW, content_type: 'video/mp4', bitrate: 1 }, { url: HIGH, content_type: 'video/mp4', bitrate: 9 }] } }],
  user_mentions: [{ id: '18', username: 'leader', name: 'Leader' }], attributes: { tags: ['Punjab'], language: 'pa', author_id: '7' },
  author_name: 'Fan', author_verified: false, author_metrics: { followers: 30 }, author_avatar_url: 'https://pbs.twimg.com/profile_images/1/a.jpg',
  conversation_id: PARENT, in_reply_to_status_id: PARENT, in_reply_to_user_id: '18', reposted_post: null,
  quoted_post: { entity_type: 'social_post', id: QUOTED, text: 'quoted', username: 'other', media: [], user_mentions: [], links: [], quoted_post: null, reposted_post: null }, ...over,
});
const layouts = {
  'the layout of 28 Dec 2026': { data: { items: [social()], pagination: { prev_cursor: null, next_cursor: 'NEXT', has_more: true } } },
  'renamed fields, author inside': { payload: { posts: [{
    postId: ID, postText: TEXT, likeCount: 4, repostCount: 1, replyCount: 2, inReplyToStatusId: PARENT, inReplyToUserId: '18',
    user: { id: '7', handle: 'fan', displayName: 'Fan', followers: 30 }, mentions: [{ id: '18', handle: 'leader' }],
    attachments: [{ kind: 'video', thumb: IMG, files: [{ src: LOW }, { src: HIGH }] }],
    quotedPost: { postId: QUOTED, postText: 'quoted', user: { id: '8', handle: 'other' } },
  }], paging: { nextCursor: 'NEXT' } } },
  'posts keyed by id, author only in the link': { result: { tweets: { [ID]: {
    id: ID, content: { text: TEXT }, permalink: `https://x.com/fan/status/${ID}`, stats: { likes: 4, shares: 1, comments: 2 }, author: { name: 'Fan', followers_count: 30 },
    reply_to: { id: PARENT, username: 'leader' }, media: [{ image: IMG, video: { variants: [{ url: HIGH }, { url: LOW }] } }],
    quoted_tweet: { id: QUOTED, content: { text: 'quoted' }, permalink: `https://x.com/other/status/${QUOTED}` },
  } } }, cursor: { top: 'PREV', bottom: 'NEXT' } },
};

test('every layout gives the same post', async (t) => {
  for (const [name, layout] of Object.entries(layouts)) await t.test(name, () => {
    const data = copy(layout);
    adaptXPayload(data, '/search');
    const entries = data.result.timeline.instructions[0].entries;
    const posts = entries.filter((e) => /^tweet-/.test(e.entryId));
    assert.equal(posts.length, 1, 'the quoted post is not a result of its own');
    assert.equal(entries.find((e) => /bottom/.test(e.entryId)).content.value, 'NEXT');
    const tweet = posts[0].content.itemContent.tweet_results.result;
    const l = tweet.legacy;
    assert.deepEqual([l.id_str, l.full_text, Date.parse(l.created_at)], [ID, TEXT, Date.parse('2026-12-28T04:38:16Z')]);
    assert.deepEqual([l.favorite_count, l.retweet_count, l.reply_count], [4, 1, 2]);
    assert.deepEqual([l.in_reply_to_status_id_str, l.in_reply_to_screen_name], [PARENT, 'leader']);
    assert.equal(tweet.quoted_status_result.result.legacy.full_text, 'quoted');
    const p = normalizeTweet(tweet);
    assert.equal(p.author_handle, 'fan');
    assert.equal(p.media.length, 1);
    assert.match(JSON.stringify(p.media[0]), /1080x1920/);
  });
});

test('an ordinary empty answer is not reported, and other routes are left alone', () => {
  for (const empty of [{ data: { items: [], pagination: {} } }, { result: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [] }] } } }]) {
    assert.ok(!adaptXPayload(empty, '/search').unreadable);
  }
  assert.deepEqual(Object.keys(adaptXPayload({ tweet: { id_str: ID, full_text: TEXT } }, '/tweet')), ['tweet']);
});

const withGateway = async (answer, fn) => {
  const real = blugate.callByPath; const calls = [];
  blugate.callByPath = async (platform, path, params) => { calls.push({ path, params }); return copy(answer(path, params)); };
  try { return await fn(calls); } finally { blugate.callByPath = real; }
};

test('mention search reads the new layout, and says when it cannot read an answer', async (t) => {
  await t.test('mentions are found, with the next page', () => withGateway((path) => (path === '/search' ? layouts['the layout of 28 Dec 2026'] : {}), async () => {
    const found = await searchMentions('@leader', 100, null, null, { storedIds: async (ids) => new Set(ids) });
    assert.deepEqual([found.length, found[0].tweet_id, found[0].author.handle, found.searchOk, found.nextCursor], [1, ID, 'fan', true, 'NEXT']);
  }));
  await t.test('a saved post costs no call for the post it replies to', () => withGateway((path) => (path === '/search' ? layouts['the layout of 28 Dec 2026'] : {}), async (calls) => {
    await searchMentions('@leader', 100, null, null, { storedIds: async (ids) => new Set(ids) });
    assert.deepEqual(calls.map((c) => c.path), ['/search']);
  }));
  await t.test('an unknown answer is reported with a sample and is not "no mentions"', async () => {
    const real = fs.writeFileSync; const files = []; const said = []; const log = console.error;
    fs.writeFileSync = (f) => { files.push(String(f)); }; console.error = (m) => said.push(String(m));
    try {
      const lost = await withGateway(() => ({ rows: [[ID, 'a'], [QUOTED, 'b']] }), () => searchMentions('@leader', 100));
      assert.deepEqual([lost.length, lost.searchOk], [0, undefined]);
    } finally { fs.writeFileSync = real; console.error = log; }
    assert.match(files[0], /x-unreadable-search\.log$/);
    assert.ok(said.some((m) => /FORMAT NOT READABLE/.test(m)));
  });
});

test('one post by id is asked for once, with the parameter the route takes', () => withGateway(
  () => ({ result: { tweet_result_by_rest_id: { rest_id: ID, result: { __typename: 'Tweet', rest_id: ID, details: { full_text: 'original', created_at_ms: 1798000000000 }, counts: {}, core: { user_results: { result: { __typename: 'User', rest_id: '7', core: { screen_name: 'fan', name: 'Fan' } } } } } } } }),
  async (calls) => {
    assert.equal((await fetchTweetById(ID)).content.text, 'original');
    assert.deepEqual(calls, [{ path: '/tweet-v2', params: { pid: ID } }]);
  },
));

test('missed days', async (t) => {
  await t.test('the fetch starts from the last one that worked', () => {
    const from = (s) => catchUpStart(s, '2026-12-28');
    assert.equal(from({ last_fetch_ok: '2026-12-28T03:00:00Z' }), '2026-12-28');
    assert.equal(from({ last_fetch_ok: '2026-12-25T11:00:00Z', created_at: '2026-12-01' }), '2026-12-25');
    assert.equal(from({ last_fetch_ok: '2026-11-01T11:00:00Z' }), '2026-12-21', 'at most a week back');
    assert.equal(from({ created_at: '2026-12-01T00:00:00Z' }), '2026-12-21');
    assert.equal(from({ created_at: '2026-12-28T02:00:00Z' }), '2026-12-28', 'a new account does not fetch days before it was added');
  });

  const run = async ({ catchUp, failAt, saved = () => true }) => {
    let page = 0; const asked = [];
    const Model = {
      find: (q) => { asked.push(q.tenant_id); return { select: () => ({ lean: async () => q.tweet_id.$in.filter(saved).map((tweet_id) => ({ tweet_id })) }) }; },
      findOne: async (q) => { asked.push(q.tenant_id); return { id: 'x' }; },
    };
    const searchMentionsFn = async () => { page += 1; return Object.assign([{ tweet_id: String(page), text: 'x' }], { nextCursor: page < 6 ? `c${page}` : null, searchOk: page !== failAt }); };
    const r = await upsertXGrievancesForSource({ handle: '@leader', id: 's', tenant_id: 'tenant-a' }, null, null, { searchMentionsFn, GrievanceModel: Model, catchUp });
    return { page, ok: r.fetchOk, tenants: [...new Set(asked)] };
  };
  await t.test('an ordinary fetch stops at a page that is saved, and after three pages', async () => {
    assert.equal((await run({})).page, 1);
    assert.equal((await run({ saved: () => false })).page, 3);
  });
  await t.test('catching up reads past saved pages, and counts only when every page was read', async () => {
    assert.deepEqual(await run({ catchUp: true }), { page: 6, ok: true, tenants: ['tenant-a'] });
    assert.equal((await run({ catchUp: true, failAt: 3 })).ok, false);
  });
});
