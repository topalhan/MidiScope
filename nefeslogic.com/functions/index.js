import crypto from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import {
  buildDownloadFilename,
  deriveLicenseId,
  mintSignedNefesKey,
  resolveTierFromPolarProduct,
  verifyPolarStandardWebhook,
} from './polarLicensing.mjs';

initializeApp();
const db = getFirestore();

const NEFES_ED25519_PRIVATE_KEY = defineSecret('NEFES_ED25519_PRIVATE_KEY');
const POLAR_WEBHOOK_SECRET = defineSecret('POLAR_WEBHOOK_SECRET');
const POLAR_ACCESS_TOKEN = defineSecret('POLAR_ACCESS_TOKEN');

function hashEmailKey(email) {
  return crypto
    .createHash('sha256')
    .update(String(email).trim().toLowerCase())
    .digest('hex');
}

/**
 * Idempotently issues or retrieves a signed personal .nefeskey for a verified Polar order/checkout.
 * Ensures 1 consistent personal license per email+tier (or paid order) and stores a lookup index
 * by checkoutId so linux-license.html can download it immediately after redirect.
 */
async function issueOrGetLicenseRecord({
  orderId,
  checkoutId,
  customerEmail,
  customerName,
  productObjOrId,
  amountCents = 0,
  currency = 'usd',
  privateKeySecret,
}) {
  const normEmail = String(customerEmail || '').trim().toLowerCase();
  const tier = resolveTierFromPolarProduct(
    productObjOrId,
    process.env.POLAR_PERFORMER_PRODUCT_IDS || '',
  );
  const emailKey = `${hashEmailKey(normEmail)}_${tier}`;
  const licenseDocRef = db.collection('licenses').doc(emailKey);

  const record = await db.runTransaction(async (tx) => {
    const existingSnap = await tx.get(licenseDocRef);
    if (existingSnap.exists) {
      const data = existingSnap.data();
      const addedCents = Number(amountCents) || 0;
      if (addedCents > 0 && orderId && orderId !== data.polarOrderId) {
        tx.set(licenseDocRef, {
          amountCents: (Number(data.amountCents) || 0) + addedCents,
          lastPolarOrderId: orderId,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      if (checkoutId) {
        tx.set(db.collection('polarCheckouts').doc(String(checkoutId)), {
          licenseDocId: emailKey,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      return data;
    }

    const issuedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const seedRef = orderId || checkoutId || issuedAt;
    const licenseId = deriveLicenseId(normEmail, seedRef, issuedAt);
    const note = Number(amountCents) > 0
      ? 'Personal Commercial License (Non-Transferable)'
      : 'Early Adopter Personal License (Non-Transferable)';

    const minted = mintSignedNefesKey({
      licenseId,
      ownerName: customerName,
      ownerEmail: normEmail,
      tier,
      platforms: ['linux'],
      maxMajorVersion: 1,
      issuedAt,
      expiresAt: null,
      note,
    }, privateKeySecret);

    const newDoc = {
      licenseId,
      ownerName: minted.claims.owner_name,
      ownerEmail: minted.claims.owner_email,
      tier,
      platforms: ['linux'],
      maxMajorVersion: 1,
      issuedAt,
      amountCents: Number(amountCents) || 0,
      currency: String(currency || 'usd').toLowerCase(),
      polarOrderId: orderId || null,
      polarCheckoutId: checkoutId || null,
      envelope: minted.envelope,
      createdAt: FieldValue.serverTimestamp(),
    };

    tx.set(licenseDocRef, newDoc);
    if (checkoutId) {
      tx.set(db.collection('polarCheckouts').doc(String(checkoutId)), {
        licenseDocId: emailKey,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    return newDoc;
  });

  return record;
}

/**
 * POST /api/polarWebhook
 * Receives Standard Webhooks from Polar.sh (subscribe to `order.created`).
 */
export const polarWebhook = onRequest(
  {
    region: 'us-central1',
    invoker: 'private',
    secrets: [NEFES_ED25519_PRIVATE_KEY, POLAR_WEBHOOK_SECRET],
    cors: false,
  },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    const check = verifyPolarStandardWebhook({
      rawBodyBuffer: req.rawBody,
      headers: req.headers,
      webhookSecret: POLAR_WEBHOOK_SECRET.value(),
    });

    if (!check.valid) {
      console.warn('Rejected Polar webhook:', check.reason);
      res.status(401).json({ error: 'Invalid webhook signature' });
      return;
    }

    const event = typeof req.body === 'object' && req.body !== null
      ? req.body
      : JSON.parse(req.rawBody.toString('utf8'));

    if (event.type !== 'order.created') {
      res.status(200).json({ received: true, ignoredType: event.type });
      return;
    }

    const order = event.data || {};
    const customerEmail = order.customer?.email || order.user?.email || order.email || '';
    const customerName =
      order.customer?.name ||
      order.billing_name ||
      order.user?.public_name ||
      '';

    if (!customerEmail) {
      res.status(400).json({ error: 'Order payload missing customer email' });
      return;
    }

    const record = await issueOrGetLicenseRecord({
      orderId: order.id || null,
      checkoutId: order.checkout_id || null,
      customerEmail,
      customerName,
      productObjOrId: order.product || order.product_id,
      amountCents: order.amount ?? order.total_amount ?? 0,
      currency: order.currency || 'usd',
      privateKeySecret: NEFES_ED25519_PRIVATE_KEY.value(),
    });

    res.status(200).json({
      received: true,
      licenseId: record.licenseId,
      tier: record.tier,
    });
  },
);

/**
 * GET /api/claimLicense?checkout_id=<CHECKOUT_ID>[&format=json|download]
 * Called by https://nefeslogic.com/linux-license.html?checkout_id={CHECKOUT_ID}
 * right after Polar checkout finishes.
 */
export const claimLicense = onRequest(
  {
    region: 'us-central1',
    invoker: 'private',
    secrets: [NEFES_ED25519_PRIVATE_KEY, POLAR_ACCESS_TOKEN],
    cors: ['https://nefeslogic.com', 'https://www.nefeslogic.com'],
  },
  async (req, res) => {
    if (req.method !== 'GET') {
      res.status(405).json({ error: 'Method Not Allowed' });
      return;
    }

    const checkoutId = String(req.query.checkout_id || '').trim();
    if (!checkoutId || !/^[A-Za-z0-9_-]{8,128}$/.test(checkoutId)) {
      res.status(400).json({ error: 'Missing or invalid checkout_id parameter.' });
      return;
    }

    res.set('Cache-Control', 'no-store');

    let record = null;
    const checkoutSnap = await db.collection('polarCheckouts').doc(checkoutId).get();
    if (checkoutSnap.exists) {
      const { licenseDocId } = checkoutSnap.data() || {};
      if (licenseDocId) {
        const licSnap = await db.collection('licenses').doc(licenseDocId).get();
        if (licSnap.exists) {
          record = licSnap.data();
        }
      }
    }

    // Fallback if browser redirect arrives before webhook delivery: verify directly with Polar API
    if (!record) {
      const apiBase = process.env.POLAR_API_BASE || 'https://api.polar.sh';
      const token = POLAR_ACCESS_TOKEN.value().trim();
      if (!token) {
        res.status(503).json({ error: 'License provisioning in progress. Please refresh in 2 seconds.' });
        return;
      }

      const polarResp = await fetch(`${apiBase}/v1/checkouts/${encodeURIComponent(checkoutId)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });

      if (!polarResp.ok) {
        res.status(404).json({ error: 'Checkout session not found or not yet completed.' });
        return;
      }

      const checkout = await polarResp.json();
      if (checkout.status !== 'succeeded' && checkout.status !== 'confirmed') {
        res.status(409).json({
          error: `Checkout status is '${checkout.status}'. Complete checkout first, then refresh.`,
        });
        return;
      }

      const customerEmail = checkout.customer_email || checkout.customer?.email || '';
      const customerName = checkout.customer_name || checkout.customer?.name || '';
      if (!customerEmail) {
        res.status(422).json({ error: 'Verified checkout has no customer email.' });
        return;
      }

      record = await issueOrGetLicenseRecord({
        orderId: null,
        checkoutId: checkout.id || checkoutId,
        customerEmail,
        customerName,
        productObjOrId: checkout.product || checkout.product_id,
        amountCents: checkout.amount ?? checkout.total_amount ?? 0,
        currency: checkout.currency || 'usd',
        privateKeySecret: NEFES_ED25519_PRIVATE_KEY.value(),
      });
    }

    const fileName = buildDownloadFilename(record.ownerName, record.licenseId);
    const keyJsonText = JSON.stringify(record.envelope, null, 2) + '\n';

    if (String(req.query.format || '').toLowerCase() === 'json') {
      res.status(200).json({
        licenseId: record.licenseId,
        ownerName: record.ownerName,
        ownerEmail: record.ownerEmail,
        tier: record.tier,
        issuedAt: record.issuedAt,
        fileName,
        nefeskey: record.envelope,
      });
      return;
    }

    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${fileName}"`);
    res.status(200).send(keyJsonText);
  },
);
