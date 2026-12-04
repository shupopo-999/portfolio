const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function authenticatorCode(setupKey, time = Date.now()) {
  // Generate the code independently of the server's TOTP implementation.
  assert.match(setupKey, /^[A-Z2-7]{32}$/);
  const bits = Array.from(setupKey, char => base32.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(byte => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

function wrongAuthenticatorCode(setupKey) {
  const accepted = [-30_000, 0, 30_000].map(offset => authenticatorCode(setupKey, Date.now() + offset));
  return ['000000', '000001', '000002', '000003'].find(code => !accepted.includes(code));
}

async function expectJson(response, status) {
  const json = await response.text();
  assert.equal(response.status, status, json);
  return JSON.parse(json);
}

function postAuth(request, endpoint, body, options) {
  return request('/auth/' + endpoint, { method: 'POST', body, ...options });
}

function createTestLogin() {
  let setupKey;
  return async (request, credentials, options) => {
    let response = await postAuth(request, 'login', credentials, options);
    let result = await expectJson(response, 200);
    if (result.challenge) {
      assert.equal(result.user, undefined);
      assert.deepEqual(response.headers.getSetCookie(), []);
      setupKey = result.setupKey ?? setupKey;
      response = await postAuth(request, 'totp', {
        challenge: result.challenge,
        code: authenticatorCode(setupKey),
      }, options);
      result = await expectJson(response, 200);
    }
    const [sessionCookie] = response.headers.getSetCookie();
    assert.match(sessionCookie, /;\s*HttpOnly(?:;|$)/i);
    assert.match(sessionCookie, /;\s*SameSite=(?:Lax|Strict)(?:;|$)/i);
    return { user: result.user, cookie: sessionCookie.split(';', 1)[0], sessionCookie };
  };
}

module.exports = { authenticatorCode, createTestLogin, expectJson, postAuth, wrongAuthenticatorCode };
