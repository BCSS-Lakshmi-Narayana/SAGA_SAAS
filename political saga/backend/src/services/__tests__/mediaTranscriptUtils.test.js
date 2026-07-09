const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTextWithTranscript } = require('../mediaTranscriptUtils');

test('returns the original text when no transcript is available', async () => {
    const result = await buildTextWithTranscript({
        text: 'Citizens are protesting',
        media: [],
        transcribeFn: async () => null,
    });

    assert.equal(result, 'Citizens are protesting');
});

test('appends a transcript for supported audio/video media', async () => {
    const result = await buildTextWithTranscript({
        text: 'Urgent issue reported',
        media: [
            { type: 'video', url: 'https://cdn.example.com/video.mp4' },
            { type: 'audio', url: 'https://cdn.example.com/audio.mp3' },
            { type: 'photo', url: 'https://cdn.example.com/photo.jpg' },
        ],
        transcribeFn: async (url) => {
            if (url.includes('video')) return 'People are shouting in the video';
            if (url.includes('audio')) return 'Audio says there is a street blockage';
            return null;
        },
    });

    assert.match(result, /Urgent issue reported/);
    assert.match(result, /People are shouting in the video/);
    assert.match(result, /Audio says there is a street blockage/);
});
