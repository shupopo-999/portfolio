const { createHmac, timingSafeEqual } = require('node:crypto');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const timeStepMs = 30_000;

function encodeSetupKey(secret) {
  let key = '';
  let remainder = 0;
  let bits = 0;
  for (const byte of secret) {
    remainder = (remainder << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      key += alphabet[(remainder >>> bits) & 31];
    }
  }
  if (bits) key += alphabet[(remainder << (5 - bits)) & 31];
  return key;
}

function codeForStep(secret, step) {
  // RFC 6238 uses the RFC 4226 dynamic truncation with a time-based counter.
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const value = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, '0');
}

function matchingTotpStep(secret, code, now, lastStep) {
  if (typeof code !== 'string' || code.length !== 6 || !/^\d{6}$/.test(code)) return null;
  const submitted = Buffer.from(code);
  const current = Math.floor(now / timeStepMs);
  for (const step of [current, current - 1, current + 1]) {
    if (step > lastStep && step >= 0 && timingSafeEqual(submitted, Buffer.from(codeForStep(secret, step)))) {
      return step;
    }
  }
  return null;
}

module.exports = { encodeSetupKey, matchingTotpStep };
