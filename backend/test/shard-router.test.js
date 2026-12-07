const assert = require('node:assert/strict');
const { test } = require('node:test');
const { SHARD_COUNT, getShardIndex } = require('../shard-router');

test('hash routes positive video ids consistently across all three shards', () => {
    const ids = Array.from({ length: 100 }, (_, index) => index + 1);
    const firstPass = ids.map(getShardIndex);
    const secondPass = ids.map(getShardIndex);

    assert.deepEqual(firstPass, secondPass);
    assert.deepEqual(new Set(firstPass), new Set([0, 1, 2]));
    assert.deepEqual(firstPass.slice(0, 6), [0, 2, 0, 2, 1, 2]);
    assert.equal(SHARD_COUNT, 3);
});

test('shard router rejects invalid keys', () => {
    assert.throws(() => getShardIndex(0), TypeError);
    assert.throws(() => getShardIndex(-1), TypeError);
    assert.throws(() => getShardIndex(Number.MAX_SAFE_INTEGER + 1), TypeError);
});
