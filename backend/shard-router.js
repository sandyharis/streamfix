const { createHash } = require('node:crypto');

const SHARD_COUNT = 3;

function getShardIndex(key) {
    if (!Number.isSafeInteger(key) || key < 1) {
        throw new TypeError('Shard key must be a positive safe integer.');
    }

    const hashPrefix = createHash('sha256').update(String(key)).digest().readUInt32BE(0);
    return hashPrefix % SHARD_COUNT;
}

module.exports = { SHARD_COUNT, getShardIndex };
