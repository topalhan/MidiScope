#!/usr/bin/env node
/**
 * NEFESynth Personal License (.nefeskey) Keypair & Signing CLI
 * Zero external dependencies — uses Node.js built-in node:crypto (RFC 8032 Ed25519).
 *
 * Commands:
 *   node scripts/nefeskey-cli.mjs keygen [--out .secrets/nefeskey-ed25519.secret.json]
 *   node scripts/nefeskey-cli.mjs sign --key <base64-pkcs8-or-secret-json> --name "Jane Doe" --email "jane@example.com" [--tier studio] [--platforms linux] [--out license.nefeskey]
 *   node scripts/nefeskey-cli.mjs verify --file license.nefeskey --pub <hex-or-base64-32byte-pubkey>
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// PKCS#8 ASN.1 prefix for a raw 32-byte Ed25519 seed (RFC 8410)
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
// SPKI ASN.1 prefix for a raw 32-byte Ed25519 public key (RFC 8410)
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function generateEd25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' });

  const rawPub32 = spkiDer.subarray(spkiDer.length - 32);
  const rawSeed32 = pkcs8Der.subarray(pkcs8Der.length - 32);

  return {
    publicKeyHex: rawPub32.toString('hex'),
    publicKeyBase64: rawPub32.toString('base64'),
    privateKeyPkcs8Base64: pkcs8Der.toString('base64'),
    privateSeedHex: rawSeed32.toString('hex'),
    cppPublicKeyArray: formatCppByteArray(rawPub32),
  };
}

function formatCppByteArray(buf) {
  const hexBytes = Array.from(buf, (b) => `0x${b.toString(16).padStart(2, '0')}`);
  const lines = [];
  for (let i = 0; i < hexBytes.length; i += 8) {
    lines.push('    ' + hexBytes.slice(i, i + 8).join(', ') + (i + 8 < hexBytes.length ? ',' : ''));
  }
  return `{\n${lines.join('\n')}\n}`;
}

export function loadPrivateKeyObject(keyInput) {
  let trimmed = keyInput.trim();
  if (fs.existsSync(trimmed)) {
    const raw = fs.readFileSync(trimmed, 'utf8').trim();
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw);
      trimmed = parsed.privateKeyPkcs8Base64 || parsed.privateSeedHex;
    } else {
      trimmed = raw;
    }
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(trimmed, 'hex')]);
    return crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
  }
  const der = Buffer.from(trimmed, 'base64');
  if (der.length === 32) {
    const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, der]);
    return crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
  }
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

export function loadPublicKeyObject(pubInput) {
  let raw32;
  if (/^[0-9a-fA-F]{64}$/.test(pubInput.trim())) {
    raw32 = Buffer.from(pubInput.trim(), 'hex');
  } else {
    raw32 = Buffer.from(pubInput.trim(), 'base64');
  }
  if (raw32.length !== 32) {
    throw new Error(`Expected 32-byte Ed25519 public key, got ${raw32.length} bytes`);
  }
  const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
  return crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
}

export function generateLicenseId(seedText = '') {
  const year = new Date().getUTCFullYear();
  const rand = seedText
    ? crypto.createHash('sha256').update(seedText).digest('hex').slice(0, 8).toUpperCase()
    : crypto.randomBytes(4).toString('hex').toUpperCase();
  return `NL-${year}-${rand}`;
}

export function createCanonicalPayload({
  licenseId,
  ownerName,
  ownerEmail,
  tier = 'studio',
  platforms = ['linux'],
  maxMajorVersion = 1,
  issuedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  expiresAt = null,
  note = 'Personal License (Non-Transferable)',
}) {
  const normalizedTier = String(tier).toLowerCase();
  if (normalizedTier !== 'performer' && normalizedTier !== 'studio') {
    throw new Error(`Unsupported tier "${tier}" (expected "performer" or "studio")`);
  }
  const canonicalObj = {
    expires_at: expiresAt ?? null,
    issued_at: issuedAt,
    license_id: licenseId || generateLicenseId(`${ownerEmail}:${issuedAt}`),
    max_major_version: Number(maxMajorVersion),
    note: String(note),
    owner_email: String(ownerEmail).trim().toLowerCase(),
    owner_name: String(ownerName || ownerEmail.split('@')[0]).trim(),
    platforms: Array.from(platforms, (p) => String(p).toLowerCase()),
    product: 'NEFESYNTH',
    tier: normalizedTier,
  };
  return JSON.stringify(canonicalObj);
}

export function signNefesKey(payloadOpts, privateKeyInput) {
  const privKey = typeof privateKeyInput === 'string'
    ? loadPrivateKeyObject(privateKeyInput)
    : privateKeyInput;
  const payloadStr = typeof payloadOpts === 'string'
    ? payloadOpts
    : createCanonicalPayload(payloadOpts);
  const sigBuf = crypto.sign(null, Buffer.from(payloadStr, 'utf8'), privKey);
  return {
    format: 'nefeskey-v1',
    payload: payloadStr,
    sig: sigBuf.toString('base64'),
  };
}

export function verifyNefesKeyEnvelope(envelope, publicKeyInput) {
  if (!envelope || envelope.format !== 'nefeskey-v1' || typeof envelope.payload !== 'string' || typeof envelope.sig !== 'string') {
    return { valid: false, reason: 'Malformed .nefeskey envelope' };
  }
  const pubKey = typeof publicKeyInput === 'string'
    ? loadPublicKeyObject(publicKeyInput)
    : publicKeyInput;
  const sigBuf = Buffer.from(envelope.sig, 'base64');
  if (sigBuf.length !== 64) {
    return { valid: false, reason: 'Signature is not 64 bytes' };
  }
  const ok = crypto.verify(null, Buffer.from(envelope.payload, 'utf8'), pubKey, sigBuf);
  if (!ok) {
    return { valid: false, reason: 'Ed25519 signature verification failed' };
  }
  const parsed = JSON.parse(envelope.payload);
  return { valid: true, claims: parsed };
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[k] = next;
        i++;
      } else {
        args[k] = true;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

const entryArg = process.argv[1] || '';
if (entryArg && (import.meta.url === `file://${entryArg.replace(/\\/g, '/')}` ||
    path.resolve(entryArg) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')))) {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];

  if (cmd === 'keygen') {
    const kp = generateEd25519Keypair();
    if (args.out) {
      const outPath = path.resolve(args.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(kp, null, 2) + '\n', { mode: 0o600 });
      console.log(`Saved keypair secret JSON to: ${outPath} (DO NOT COMMIT TO GIT!)`);
    }
    console.log('\n=== C++ Public Key (paste into LicenseKeyManager.cpp) ===');
    console.log(`// Public Key Hex: ${kp.publicKeyHex}`);
    console.log(`static constexpr uint8_t kNefesReleasePublicKey[32] = ${kp.cppPublicKeyArray};\n`);
    console.log('=== Firebase Secret Manager Value (NEFES_ED25519_PRIVATE_KEY) ===');
    console.log(kp.privateKeyPkcs8Base64);
  } else if (cmd === 'sign') {
    if (!args.key || !args.email) {
      console.error('Usage: node scripts/nefeskey-cli.mjs sign --key <secret-file-or-b64> --email <email> [--name <name>] [--tier studio|performer] [--platforms linux] [--out file.nefeskey]');
      process.exit(1);
    }
    const platforms = String(args.platforms || 'linux').split(',').map((s) => s.trim()).filter(Boolean);
    const envelope = signNefesKey({
      licenseId: args['license-id'],
      ownerName: args.name || args.email.split('@')[0],
      ownerEmail: args.email,
      tier: args.tier || 'studio',
      platforms,
      maxMajorVersion: Number(args['max-major'] || 1),
      expiresAt: args.expires || null,
      note: args.note || 'Early Adopter Personal License (Non-Transferable)',
    }, args.key);
    const jsonText = JSON.stringify(envelope, null, 2) + '\n';
    if (args.out) {
      fs.writeFileSync(path.resolve(args.out), jsonText, 'utf8');
      console.log(`Wrote signed license to ${path.resolve(args.out)}`);
    } else {
      process.stdout.write(jsonText);
    }
  } else if (cmd === 'verify') {
    if (!args.file || !args.pub) {
      console.error('Usage: node scripts/nefeskey-cli.mjs verify --file <file.nefeskey> --pub <hex-or-b64-pubkey>');
      process.exit(1);
    }
    const env = JSON.parse(fs.readFileSync(path.resolve(args.file), 'utf8'));
    const res = verifyNefesKeyEnvelope(env, args.pub);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.valid ? 0 : 1);
  } else {
    console.log('Commands: keygen | sign | verify');
    process.exit(cmd ? 1 : 0);
  }
}
