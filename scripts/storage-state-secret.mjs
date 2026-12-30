import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * GitHub Actions caps a single secret at 48 KB. A raw Playwright storage state
 * is easily 40–50 KB because it carries third-party tracking cookies and
 * LitMedia's own localStorage blobs, and base64 inflates that by another 33% —
 * so plain base64 trips GitHub's `422 Value is too large`.
 *
 * Encoding the JSON as gzip + base64 keeps the value around 12–16 KB while
 * staying a single opaque secret. Legacy plain-base64 secrets still decode,
 * so existing secrets keep working until they are next written.
 */

/** GitHub's hard limit for one Actions secret (encrypted value). */
export const GITHUB_SECRET_MAX_BYTES = 48 * 1024;

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;

/**
 * @param {string | Buffer | object} input storage state JSON, raw bytes, or the parsed object
 * @returns {string} gzip-compressed, base64-encoded secret value
 */
export function encodeStorageStateSecret(input) {
  const raw = Buffer.isBuffer(input)
    ? input
    : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input), 'utf8');
  return gzipSync(raw, { level: 9 }).toString('base64');
}

/**
 * Accept both the current gzip+base64 format and the legacy plain-base64 JSON.
 *
 * @param {string} value secret value read from env / GitHub
 * @returns {Buffer} storage state JSON bytes
 */
export function decodeStorageStateSecret(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) throw new Error('Storage state secret is empty.');

  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length === 0) throw new Error('Storage state secret is not valid base64.');

  if (decoded[0] === GZIP_MAGIC_0 && decoded[1] === GZIP_MAGIC_1) {
    try {
      return gunzipSync(decoded);
    } catch (error) {
      throw new Error(
        `Storage state secret looks gzip-compressed but could not be decompressed: ${
          error instanceof Error ? error.message : error
        }`
      );
    }
  }

  return decoded;
}

/**
 * @param {string} value encoded secret value
 * @returns {{ bytes: number, tooLarge: boolean }}
 */
export function checkSecretSize(value) {
  const bytes = Buffer.byteLength(String(value ?? ''), 'utf8');
  return { bytes, tooLarge: bytes > GITHUB_SECRET_MAX_BYTES };
}
