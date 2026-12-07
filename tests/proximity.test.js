// Run with: node --test tests/proximity.test.js

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    estimateDistance,
    musicLevelForDistance,
    updateDetectionStability
} = require('../proximity.js');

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
    assert.equal(musicLevelForDistance(0.3), 0.01);
    assert.ok(musicLevelForDistance(1) < musicLevelForDistance(2));
    assert.ok(musicLevelForDistance(3) < 0.1);
    assert.equal(musicLevelForDistance(4), 0.1);
    assert.equal(musicLevelForDistance(5), 1);
});

test('detections at or under two metres trigger a strong music reduction', () => {
    const threshold = 2;

    assert.equal(musicLevelForDistance(threshold), 0.02);
    assert.ok(musicLevelForDistance(threshold - 0.01) <= 0.02);
    assert.equal(musicLevelForDistance(threshold - 0.01), 0.0199);
    assert.ok(musicLevelForDistance(1) <= 0.01);
    assert.equal(musicLevelForDistance(2.5), 0.04);
});

test('music returns to the selected volume without a distance estimate', () => {
    assert.equal(musicLevelForDistance(null), 1);
});

test('requires a consistent class and location for three detections', () => {
    const detection = { x: 100, w: 80, classId: 67 };
    const first = updateDetectionStability(null, detection, 640);
    const second = updateDetectionStability(first, detection, 640);
    const third = updateDetectionStability(second, detection, 640);

    assert.equal(first.stable, false);
    assert.equal(second.stable, false);
    assert.equal(third.stable, true);
});

test('resets stability when the class or detected location changes', () => {
    const first = updateDetectionStability(
        null, { x: 100, w: 80, classId: 67 }, 640
    );
    const changedClass = updateDetectionStability(
        first, { x: 100, w: 80, classId: 61 }, 640
    );
    const movedLocation = updateDetectionStability(
        changedClass, { x: 400, w: 80, classId: 61 }, 640
    );

    assert.equal(changedClass.frames, 1);
    assert.equal(movedLocation.frames, 1);
    assert.equal(updateDetectionStability(movedLocation, null, 640).stable, false);
});
