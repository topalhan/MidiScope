import crypto from 'node:crypto';

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * Loads an Ed25519 private key from base64 PKCS#8 DER or 64-char hex seed.
 */
export function loadEd25519PrivateKey(secretStr) {
  const trimmed = String(secretStr || '').trim();
  if (!trimmed) {
    throw new Error('Missing NEFES_ED25519_PRIVATE_KEY secret');
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(trimmed, 'hex')]);
    return crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  }
  const der = Buffer.from(trimmed, 'base64');
  if (der.length === 32) {
    const pkcs8 = Buffer.concat([ED25519_PKCS8_PREFIX, der]);
    return crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  }
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

/**
 * Deterministic 1-per-customer/order license ID (e.g. NL-2026-8F3A9C12).
 */
export function deriveLicenseId(email, orderOrCheckoutId, issuedAtIso) {
  const year = String(issuedAtIso || new Date().toISOString()).slice(0, 4);
  const digest = crypto
    .createHash('sha256')
    .update(`nefesynth-v1:${String(email).trim().toLowerCase()}:${String(orderOrCheckoutId).trim()}`)
    .digest('hex')
    .slice(0, 8)
    .toUpperCase();
  return `NL-${year}-${digest}`;
}

/**
 * Signs a canonical .nefeskey v1 JSON envelope matching C++ LicenseKeyManager::verifyEnvelopeText().
 */
export function mintSignedNefesKey({
  licenseId,
  ownerName,
  ownerEmail,
  tier = 'studio',
  platforms = ['linux'],
  maxMajorVersion = 1,
  issuedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  expiresAt = null,
  note = 'Early Adopter Personal License (Non-Transferable)',
}, privateKeySecretOrObj) {
  const normEmail = String(ownerEmail || '').trim().toLowerCase();
  if (!normEmail || !normEmail.includes('@')) {
    throw new Error('Valid customer email is required to mint a .nefeskey');
  }
  const normTier = String(tier || 'studio').trim().toLowerCase();
  if (normTier !== 'studio' && normTier !== 'performer') {
    throw new Error(`Invalid tier: ${normTier}`);
  }
  const cleanName = String(ownerName || '').trim() || normEmail.split('@')[0];
  const finalLicenseId = licenseId || deriveLicenseId(normEmail, issuedAt, issuedAt);

  // Keys in alphabetical order for deterministic canonical JSON serialization
  const canonicalClaims = {
    expires_at: expiresAt ?? null,
    issued_at: issuedAt,
    license_id: finalLicenseId,
    max_major_version: Number(maxMajorVersion),
    note: String(note),
    owner_email: normEmail,
    owner_name: cleanName,
    platforms: Array.from(platforms, (p) => String(p).toLowerCase()),
    product: 'NEFESYNTH',
    tier: normTier,
  };

  const payload = JSON.stringify(canonicalClaims);
  const privKey = typeof privateKeySecretOrObj === 'string'
    ? loadEd25519PrivateKey(privateKeySecretOrObj)
    : privateKeySecretOrObj;
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), privKey).toString('base64');

  return {
    claims: canonicalClaims,
    envelope: {
      format: 'nefeskey-v1',
      payload,
      sig,
    },
  };
}

/**
 * Verifies Polar.sh Standard Webhooks HMAC-SHA256 headers:
 *   webhook-id, webhook-timestamp, webhook-signature ("v1,<base64> ...")
 * Supports both Polar raw secrets (UTF-8) and Standard Webhooks whsec_<base64> secrets.
 */
export function verifyPolarStandardWebhook({
  rawBodyBuffer,
  headers,
  webhookSecret,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
}) {
  const msgId = String(headers['webhook-id'] || '').trim();
  const msgTimestamp = String(headers['webhook-timestamp'] || '').trim();
  const msgSignature = String(headers['webhook-signature'] || '').trim();
  const secretTrimmed = String(webhookSecret || '').trim();

  if (!msgId || !msgTimestamp || !msgSignature || !secretTrimmed) {
    return { valid: false, reason: 'Missing Standard Webhook headers or secret' };
  }

  const tsNum = Number(msgTimestamp);
  if (!Number.isFinite(tsNum) || Math.abs(nowEpochSeconds - tsNum) > toleranceSeconds) {
    return { valid: false, reason: 'Webhook timestamp outside replay tolerance window' };
  }

  const rawBodyStr = Buffer.isBuffer(rawBodyBuffer)
    ? rawBodyBuffer.toString('utf8')
    : String(rawBodyBuffer);
  const toSign = `${msgId}.${msgTimestamp}.${rawBodyStr}`;

  // Candidate key bytes: Polar SDK uses UTF-8 bytes of the secret directly (which it base64-encodes
  // before passing into standardwebhooks), while whsec_<b64> secrets decode the base64 suffix.
  const candidateKeys = [Buffer.from(secretTrimmed, 'utf8')];
  if (secretTrimmed.startsWith('whsec_')) {
    candidateKeys.push(Buffer.from(secretTrimmed.slice(6), 'base64'));
  }

  const providedSigs = msgSignature
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.startsWith('v1,'))
    .map((part) => Buffer.from(part.slice(3), 'base64'))
    .filter((buf) => buf.length === 32);

  if (providedSigs.length === 0) {
    return { valid: false, reason: 'No v1 signature found in webhook-signature header' };
  }

  for (const keyBytes of candidateKeys) {
    const expected = crypto.createHmac('sha256', keyBytes).update(toSign, 'utf8').digest();
    for (const sigBuf of providedSigs) {
      if (sigBuf.length === expected.length && crypto.timingSafeEqual(sigBuf, expected)) {
        return { valid: true };
      }
    }
  }

  return { valid: false, reason: 'HMAC-SHA256 webhook signature mismatch' };
}

/**
 * Resolves NEFESynth tier ("studio" or "performer") from Polar product metadata or product IDs.
 * Future paid switch: either add metadata `{ "nefes_tier": "performer" }` on a Polar product
 * or list comma-separated product IDs in POLAR_PERFORMER_PRODUCT_IDS.
 */
export function resolveTierFromPolarProduct(productObjOrId, performerProductIdsCsv = '') {
  if (productObjOrId && typeof productObjOrId === 'object') {
    const metaTier = String(productObjOrId.metadata?.nefes_tier || '').trim().toLowerCase();
    if (metaTier === 'performer' || metaTier === 'studio') {
      return metaTier;
    }
    const nameLower = String(productObjOrId.name || '').toLowerCase();
    if (nameLower.includes('performer') && !nameLower.includes('studio')) {
      return 'performer';
    }
  }
  const prodId = typeof productObjOrId === 'object'
    ? String(productObjOrId?.id || '')
    : String(productObjOrId || '');
  const perfIds = String(performerProductIdsCsv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (prodId && perfIds.includes(prodId)) {
    return 'performer';
  }
  return 'studio';
}

export function buildDownloadFilename(ownerName, licenseId) {
  const safeBase = String(ownerName || 'Personal')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36) || 'Personal';
  return `${safeBase}_NEFESynth_${licenseId}.nefeskey`;
}
