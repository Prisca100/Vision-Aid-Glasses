// Run with: node --test tests/proximity.test.js

const assert = require('node:assert/strict');
const test = require('node:test');
const { estimateDistance, musicLevelForDistance } = require('../proximity.js');

test('estimates distance for supported object classes', () => {
    const near = estimateDistance({ h: 500 }, 'person', 960);
    const far = estimateDistance({ h: 250 }, 'person', 960);

    assert.ok(near > 0);
    assert.ok(far > near);
});

test('does not present a distance for unsupported or invalid detections', () => {
    assert.equal(estimateDistance({ h: 200 }, 'unknown object', 960), null);
    assert.equal(estimateDistance({ h: 0 }, 'person', 960), null);
    assert.equal(estimateDistance({ h: 200 }, 'person', 0), null);
});

test('music gets quieter as the estimated object gets closer', () => {
    assert.equal(musicLevelForDistance(0.3), 0.1);
    assert.ok(musicLevelForDistance(1) < musicLevelForDistance(2));
    assert.ok(musicLevelForDistance(3) < 1);
    assert.equal(musicLevelForDistance(4), 1);
});

test('detections at or under two metres trigger a strong music reduction', () => {
    const threshold = 2;

    assert.equal(musicLevelForDistance(threshold), 0.2);
    assert.ok(musicLevelForDistance(threshold - 0.01) <= 0.2);
    assert.equal(musicLevelForDistance(threshold - 0.01), 0.199);
    assert.ok(musicLevelForDistance(1) <= 0.1);
    assert.equal(musicLevelForDistance(2.5), 0.4);
});

test('music returns to the selected volume without a distance estimate', () => {
    assert.equal(musicLevelForDistance(null), 1);
});
