import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import {
  GITHUB_SECRET_MAX_BYTES,
  checkSecretSize,
  decodeStorageStateSecret,
  encodeStorageStateSecret
} from './storage-state-secret.mjs';

const sample = {
  cookies: [
    { name: 'token', value: 'abc', domain: '.litmedia.ai', path: '/', expires: 1_830_154_750 },
    { name: 'username', value: 'a@b.c', domain: '.litmedia.ai', path: '/', expires: 1_830_154_750 }
  ],
  origins: [
    {
      origin: 'https://account.litmedia.ai',
      localStorage: [{ name: 'memberstore-user', value: 'x'.repeat(20_000) }]
    }
  ]
};
const raw = Buffer.from(JSON.stringify(sample), 'utf8');

// Round-trips through gzip+base64.
const encoded = encodeStorageStateSecret(raw);
assert.equal(decodeStorageStateSecret(encoded).toString('utf8'), raw.toString('utf8'));

// Accepts a string or an object as well as a Buffer.
assert.equal(decodeStorageStateSecret(encodeStorageStateSecret(raw.toString('utf8'))).toString('utf8'), raw.toString('utf8'));
assert.equal(decodeStorageStateSecret(encodeStorageStateSecret(sample)).toString('utf8'), raw.toString('utf8'));

// Legacy plain-base64 secrets still decode.
const legacy = raw.toString('base64');
assert.equal(decodeStorageStateSecret(legacy).toString('utf8'), raw.toString('utf8'));

// A realistic ~48 KB state compresses far below GitHub's 48 KB secret limit.
const bulky = JSON.stringify({
  cookies: sample.cookies,
  origins: [
    {
      origin: 'https://account.litmedia.ai',
      localStorage: [
        { name: 'memberstore-user', value: Buffer.from('u'.repeat(20_000)).toString('base64') },
        { name: 'memberstore-setting', value: Buffer.from('s'.repeat(13_000)).toString('base64') }
      ]
    }
  ]
});
assert.ok(Buffer.byteLength(bulky) > 40_000, 'sample should be close to the real state size');
assert.ok(Buffer.from(bulky, 'utf8').toString('base64').length > GITHUB_SECRET_MAX_BYTES, 'plain base64 should exceed the limit');
const compact = encodeStorageStateSecret(bulky);
assert.ok(compact.length < GITHUB_SECRET_MAX_BYTES, `gzip+base64 should fit, got ${compact.length}`);
assert.equal(checkSecretSize(compact).tooLarge, false);
assert.equal(checkSecretSize('a'.repeat(GITHUB_SECRET_MAX_BYTES + 1)).tooLarge, true);

// A plain gzip payload (not produced by our encoder) also decodes.
assert.equal(decodeStorageStateSecret(gzipSync(raw).toString('base64')).toString('utf8'), raw.toString('utf8'));

assert.throws(() => decodeStorageStateSecret(''), /empty/);
assert.throws(() => decodeStorageStateSecret('!!!!'), /not valid base64/);
assert.throws(() => decodeStorageStateSecret(Buffer.from([0x1f, 0x8b, 0x00, 0x00]).toString('base64')), /could not be decompressed/);

console.log('storage-state-secret.test.mjs: ok');
