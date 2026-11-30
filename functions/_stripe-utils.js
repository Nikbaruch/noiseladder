// Trusted server-side catalog for Cloudflare Pages Functions (strictly 1 product at 1.00 EUR)
export const PRODUCTS_CATALOG = Object.freeze({
  'we-dont-want-to-knee': Object.freeze({
    id: 'we-dont-want-to-knee',
    title: "DIGITAL TRACK — We Don't Want To Knee",
    description: "We Don't Want To Knee — Noise Ladder (MP3 + master studio WAV inclus)",
    unitAmount: 100, // 1.00 EUR
    currency: 'eur',
    livePriceId: 'price_1UhQMkB6EZCrZbDxJVx2NvLe',
    paymentLinkUrl: 'https://buy.stripe.com/fZuaEW9bo86ybD6bsU0sU0a',
    isPhysical: false,
    imagePath: '/products/Vignette-knee.png',
    files: Object.freeze({
      mp3: Object.freeze({
        r2Key: 'WeDidntWantToKnee.mp3',
        envUrlKey: 'DOWNLOAD_MP3_URL',
        downloadName: 'NoiseLadder-WeDidntWantToKnee.mp3',
        contentType: 'audio/mpeg'
      }),
      wav: Object.freeze({
        r2Key: 'WeDidntWantToKnee.wav',
        envUrlKey: 'DOWNLOAD_WAV_URL',
        downloadName: 'NoiseLadder-WeDidntWantToKnee.wav',
        contentType: 'audio/wav'
      })
    })
  })
});

export function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

export function getStripeKey(env) {
  return (env && (env.STRIPE_API_KEY || env.STRIPE_SECRET_KEY)) || '';
}

export function isLiveStripeKey(key) {
  return typeof key === 'string' && (key.startsWith('rk_live_') || key.startsWith('sk_live_'));
}

export function getSiteDomain(request, env) {
  const configured = env && env.DOMAIN ? String(env.DOMAIN).trim() : '';
  const origin = configured || new URL(request.url).origin;
  return origin.replace(/\/+$/, '');
}

export async function stripeApiRequest(apiKey, method, endpoint, formParams) {
  const headers = {
    Authorization: `Bearer ${apiKey}`
  };
  let body;
  if (formParams) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = formParams.toString();
  }
  const resp = await fetch(`https://api.stripe.com/v1${endpoint}`, {
    method,
    headers,
    body
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg = (data && data.error && data.error.message) || `Stripe API error (${resp.status})`;
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }
  return data;
}

export async function verifyPaidStripeSession(env, sessionId) {
  const apiKey = getStripeKey(env);
  if (!apiKey) {
    return { configured: false, paid: false };
  }
  const isLive = isLiveStripeKey(apiKey);
  const pattern = isLive ? /^cs_live_[A-Za-z0-9]+$/ : /^cs_test_[A-Za-z0-9]+$/;
  if (!sessionId || !pattern.test(sessionId)) {
    return { configured: true, notFound: true, paid: false };
  }

  // Optional KV cache populated by webhook
  if (env && env.ORDERS_KV) {
    try {
      const cached = await env.ORDERS_KV.get(`order:${sessionId}`, 'json');
      if (cached && cached.paid) {
        return { configured: true, paid: true, order: cached };
      }
    } catch (_) {}
  }

  try {
    const session = await stripeApiRequest(
      apiKey,
      'GET',
      `/checkout/sessions/${encodeURIComponent(sessionId)}`
    );
    if (session && session.payment_status === 'paid') {
      const rawProdId = session.metadata && session.metadata.product_id;
      const productId = Object.prototype.hasOwnProperty.call(PRODUCTS_CATALOG, rawProdId)
        ? rawProdId
        : 'we-dont-want-to-knee';
      const order = {
        sessionId: session.id,
        productId,
        paid: true,
        amountTotal: session.amount_total,
        currency: session.currency,
        customerEmail: (session.customer_details && session.customer_details.email) || '',
        fulfilledAt: new Date().toISOString()
      };
      if (env && env.ORDERS_KV) {
        try {
          await env.ORDERS_KV.put(`order:${session.id}`, JSON.stringify(order));
        } catch (_) {}
      }
      return { configured: true, paid: true, order };
    }
    return {
      configured: true,
      paid: false,
      status: session ? session.payment_status : 'unknown'
    };
  } catch (err) {
    return { configured: true, notFound: true, paid: false };
  }
}

export async function hasDigitalAsset(env, fileInfo) {
  if (!fileInfo) return false;
  if (env && env.PRODUCTS_BUCKET && typeof env.PRODUCTS_BUCKET.head === 'function') {
    try {
      const obj = await env.PRODUCTS_BUCKET.head(fileInfo.r2Key);
      if (obj) return true;
    } catch (_) {}
  }
  if (env && fileInfo.envUrlKey && typeof env[fileInfo.envUrlKey] === 'string' && env[fileInfo.envUrlKey].trim().startsWith('https://')) {
    return true;
  }
  return false;
}

export async function verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret, toleranceSec = 300) {
  if (!sigHeader || !webhookSecret) return false;
  const parts = String(sigHeader).split(',');
  let timestamp = '';
  const signatures = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 't') timestamp = v;
    if (k === 'v1') signatures.push(v);
  }
  if (!timestamp || !signatures.length) return false;

  const tsNum = Number(timestamp);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > toleranceSec) {
    return false;
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const macBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${rawBody}`));
  const expectedHex = Array.from(new Uint8Array(macBuf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  for (const sig of signatures) {
    if (sig.length !== expectedHex.length) continue;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) {
      diff |= sig.charCodeAt(i) ^ expectedHex.charCodeAt(i);
    }
    if (diff === 0) return true;
  }
  return false;
}
