/**
 * xNewFormat.test.js — X's newer reply format still yields posts.
 *
 * The provider moved a post's text/date/counts to `details`/`counts`, media to
 * `media_entities`, quotes to `quotedPostResults`, the post itself to
 * `entry.content.content`, and the instruction type to `__typename`. The parser read
 * only the old shape, so every profile timeline returned zero posts.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTweet } = require('../../src/services/rapidApiXService');

const post = (id, text, extra = {}) => ({
  __typename: 'Tweet',
  rest_id: id,
  core: { user_results: { result: { __typename: 'User', rest_id: '1', core: { name: 'Leader', screen_name: 'leader' }, avatar: { image_url: 'https://pbs.twimg.com/a.jpg' } } } },
  counts: { favorite_count: 10, retweet_count: 3, reply_count: 2, quote_count: 1, bookmark_count: 0 },
  details: { full_text: text, created_at_ms: Date.UTC(2026, 11, 16, 13, 52, 53), hashtag_entities: [] },
  legacy: { lang: 'en' },
  views: { count: '500' },
  ...extra,
});

const reply = {
  cursor: { top: 't', bottom: 'b' },
  result: { timeline: { instructions: [
    { __typename: 'TimelineClearCache' },
    { __typename: 'TimelineAddEntries', entries: [
      { entry_id: 'tweet-1', content: { __typename: 'TimelineTimelineItem', content: { __typename: 'TimelineTweet', tweet_results: { result: post('1', 'Roads in Pithapuram') } } } },
      { entry_id: 'tweet-2', content: { __typename: 'TimelineTimelineItem', content: { __typename: 'TimelineTweet', tweet_results: { result: post('2', 'Quoting this', {
        quotedPostResults: { result: post('3', 'The original post') },
        media_entities: [{ id_str: 'm1', url: 'https://t.co/x', media_results: { result: { media_info: { __typename: 'ApiImage', original_img_url: 'https://pbs.twimg.com/media/p.jpg' } } } }],
      }) } } } },
    ] },
  ] } },
};

const entries = reply.result.timeline.instructions.find((i) => (i.type || i.__typename) === 'TimelineAddEntries').entries;
const posts = entries.map((e) => normalizeTweet((e.content?.itemContent || e.content?.content)?.tweet_results?.result, 'leader')).filter(Boolean);

test('every post in the new format is read', () => {
  assert.equal(posts.length, 2);
});

test('text, date, author and counts come from details/counts', () => {
  const p = posts[0];
  assert.equal(p.id, '1');
  assert.equal(p.text, 'Roads in Pithapuram');
  assert.equal(new Date(p.created_at).toISOString(), '2026-12-16T13:52:53.000Z');
  assert.equal(p.author_handle, 'leader');
  assert.equal(String(p.metrics.like), '10');
  assert.equal(String(p.metrics.views), '500');
});

test('a quoted post and its media are carried', () => {
  const p = posts[1];
  assert.match(JSON.stringify(p.quoted_content), /The original post/);
  assert.equal(p.media[0].type, 'photo');
  assert.match(p.media[0].url, /pbs\.twimg\.com\/media\/p\.jpg/);
});

test('a post in the old format is untouched', () => {
  const old = { __typename: 'Tweet', rest_id: '9', legacy: { id_str: '9', full_text: 'old shape', created_at: 'Wed Dec 16 13:52:53 +0000 2026', favorite_count: 4 },
    core: { user_results: { result: { legacy: { screen_name: 'leader', name: 'Leader' } } } } };
  const p = normalizeTweet(old, 'leader');
  assert.equal(p.text, 'old shape');
  assert.equal(String(p.metrics.like), '4');
});
