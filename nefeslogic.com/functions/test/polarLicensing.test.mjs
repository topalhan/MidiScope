import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildDownloadFilename,
  deriveLicenseId,
  mintSignedNefesKey,
  resolveTierFromPolarProduct,
  verifyPolarStandardWebhook,
} from '../polarLicensing.mjs';
import {
  generateEd25519Keypair,
  verifyNefesKeyEnvelope,
} from '../../scripts/nefeskey-cli.mjs';

test('mintSignedNefesKey produces canonical Ed25519 envelope verifiable by public key', () => {
  const kp = generateEd25519Keypair();
  const minted = mintSignedNefesKey({
    ownerName: 'Gokhan Topalhan',
    ownerEmail: 'Gokhan@Example.com',
    tier: 'studio',
    platforms: ['linux'],
    maxMajorVersion: 1,
    issuedAt: '2026-11-30T19:00:00Z',
  }, kp.privateKeyPkcs8Base64);

  assert.equal(minted.envelope.format, 'nefeskey-v1');
  const verified = verifyNefesKeyEnvelope(minted.envelope, kp.publicKeyHex);
  assert.equal(verified.valid, true);
  assert.equal(verified.claims.product, 'NEFESYNTH');
  assert.equal(verified.claims.owner_email, 'gokhan@example.com');
  assert.equal(verified.claims.owner_name, 'Gokhan Topalhan');
  assert.equal(verified.claims.tier, 'studio');
  assert.deepEqual(verified.claims.platforms, ['linux']);
  assert.equal(verified.claims.max_major_version, 1);
  assert.equal(verified.claims.expires_at, null);

  // Any 1-byte tamper in payload must fail verification
  const tampered = {
    ...minted.envelope,
    payload: minted.envelope.payload.replace('gokhan@example.com', 'pirate@example.com'),
  };
  const badCheck = verifyNefesKeyEnvelope(tampered, kp.publicKeyHex);
  assert.equal(badCheck.valid, false);
});

test('verifyPolarStandardWebhook validates HMAC-SHA256 and blocks replay / tampering', () => {
  const secret = 'polar_whs_test_secret_1234567890';
  const msgId = 'msg_2p98abcXYZ';
  const ts = 1796065200;
  const rawBody = JSON.stringify({
    type: 'order.created',
    data: { id: 'ord_1', customer: { email: 'user@example.com', name: 'Linux Player' } },
  });

  const sig = crypto
    .createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(`${msgId}.${ts}.${rawBody}`, 'utf8')
    .digest('base64');

  const ok = verifyPolarStandardWebhook({
    rawBodyBuffer: Buffer.from(rawBody, 'utf8'),
    headers: {
      'webhook-id': msgId,
      'webhook-timestamp': String(ts),
      'webhook-signature': `v1,${sig}`,
    },
    webhookSecret: secret,
    nowEpochSeconds: ts + 15,
  });
  assert.equal(ok.valid, true);

  // Replay attack (> 300s old) rejected
  const stale = verifyPolarStandardWebhook({
    rawBodyBuffer: Buffer.from(rawBody, 'utf8'),
    headers: {
      'webhook-id': msgId,
      'webhook-timestamp': String(ts),
      'webhook-signature': `v1,${sig}`,
    },
    webhookSecret: secret,
    nowEpochSeconds: ts + 600,
  });
  assert.equal(stale.valid, false);

  // Body tamper rejected
  const modified = verifyPolarStandardWebhook({
    rawBodyBuffer: Buffer.from(rawBody.replace('ord_1', 'ord_2'), 'utf8'),
    headers: {
      'webhook-id': msgId,
      'webhook-timestamp': String(ts),
      'webhook-signature': `v1,${sig}`,
    },
    webhookSecret: secret,
    nowEpochSeconds: ts + 5,
  });
  assert.equal(modified.valid, false);
});

test('resolveTierFromPolarProduct & helpers handle future Performer vs Studio SKUs', () => {
  assert.equal(resolveTierFromPolarProduct({ id: 'p1', name: 'NEFESynth Studio Linux' }), 'studio');
  assert.equal(resolveTierFromPolarProduct({ id: 'p2', name: 'NEFESynth Performer Linux' }), 'performer');
  assert.equal(resolveTierFromPolarProduct({ id: 'p3', metadata: { nefes_tier: 'performer' } }), 'performer');
  assert.equal(resolveTierFromPolarProduct('prod_perf_99', 'prod_perf_99,prod_perf_100'), 'performer');
  assert.match(deriveLicenseId('a@b.com', 'ord_1', '2026-11-30T00:00:00Z'), /^NL-2026-[0-9A-F]{8}$/);
  assert.equal(buildDownloadFilename('Jane Doe!', 'NL-2026-ABCDEF12'), 'Jane_Doe_NEFESynth_NL-2026-ABCDEF12.nefeskey');
});
