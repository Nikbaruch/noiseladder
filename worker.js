// Cloudflare Pages Advanced Mode Worker for Noise Ladder (Stripe LIVE + protected downloads)
const PRODUCTS_CATALOG = Object.freeze({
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
        kvPrefix: 'knee:mp3',
        r2Key: 'WeDidntWantToKnee.mp3',
        envUrlKey: 'DOWNLOAD_MP3_URL',
        downloadName: 'NoiseLadder-WeDidntWantToKnee.mp3',
        contentType: 'audio/mpeg'
      }),
      wav: Object.freeze({
        kvPrefix: 'knee:wav',
        r2Key: 'WeDidntWantToKnee.wav',
        envUrlKey: 'DOWNLOAD_WAV_URL',
        downloadName: 'NoiseLadder-WeDidntWantToKnee.wav',
        contentType: 'audio/wav'
      })
    })
  })
});

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function getStripeKey(env) {
  return (env && (env.STRIPE_API_KEY || env.STRIPE_SECRET_KEY)) || '';
}

function isLiveStripeKey(key) {
  return typeof key === 'string' && (key.startsWith('rk_live_') || key.startsWith('sk_live_'));
}

function getSiteDomain(request, env) {
  const configured = env && env.DOMAIN ? String(env.DOMAIN).trim() : '';
  const origin = configured || new URL(request.url).origin;
  return origin.replace(/\/+$/, '');
}

async function stripeApiRequest(apiKey, method, endpoint, formParams) {
  const headers = { Authorization: `Bearer ${apiKey}` };
  let body;
  if (formParams) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = formParams.toString();
  }
  const resp = await fetch(`https://api.stripe.com/v1${endpoint}`, { method, headers, body });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg = (data && data.error && data.error.message) || `Stripe API error (${resp.status})`;
    const err = new Error(msg);
    err.status = resp.status;
    throw err;
  }
  return data;
}

async function verifyPaidStripeSession(env, sessionId) {
  const apiKey = getStripeKey(env);
  if (!apiKey) return { configured: false, paid: false };

  const isLive = isLiveStripeKey(apiKey);
  const pattern = isLive ? /^cs_live_[A-Za-z0-9]+$/ : /^cs_test_[A-Za-z0-9]+$/;
  if (!sessionId || !pattern.test(sessionId)) {
    return { configured: true, notFound: true, paid: false };
  }

  if (env && env.ORDERS_KV) {
    try {
      const cached = await env.ORDERS_KV.get(`order:${sessionId}`, 'json');
      if (cached && cached.paid) return { configured: true, paid: true, order: cached };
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
    return { configured: true, paid: false, status: session ? session.payment_status : 'unknown' };
  } catch (_) {
    return { configured: true, notFound: true, paid: false };
  }
}

async function hasDigitalAsset(env, fileInfo) {
  if (!fileInfo) return false;
  if (env && env.AUDIO_KV && fileInfo.kvPrefix && typeof env.AUDIO_KV.get === 'function') {
    try {
      const manifest = await env.AUDIO_KV.get(`manifest:${fileInfo.kvPrefix}`, 'json');
      if (manifest && Number(manifest.chunks) > 0 && Number(manifest.totalSize) > 0) return true;
    } catch (_) {}
  }
  if (env && env.PRODUCTS_BUCKET && typeof env.PRODUCTS_BUCKET.head === 'function') {
    try {
      const obj = await env.PRODUCTS_BUCKET.head(fileInfo.r2Key);
      if (obj) return true;
    } catch (_) {}
  }
  if (
    env &&
    fileInfo.envUrlKey &&
    typeof env[fileInfo.envUrlKey] === 'string' &&
    env[fileInfo.envUrlKey].trim().startsWith('https://')
  ) {
    return true;
  }
  return false;
}

async function verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret, toleranceSec = 300) {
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
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > toleranceSec) return false;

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

async function handleCreateCheckout(request, env) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch (_) {
      body = {};
    }
    const rawId = body && body.productId;
    const productId = (typeof rawId === 'string' && rawId.trim()) ? rawId.trim() : 'we-dont-want-to-knee';
    if (!Object.prototype.hasOwnProperty.call(PRODUCTS_CATALOG, productId)) {
      return jsonResponse({ error: 'Unknown product' }, 404);
    }
    const product = PRODUCTS_CATALOG[productId];

    const apiKey = getStripeKey(env);
    if (!apiKey) {
      return jsonResponse(
        {
          error: 'Stripe API key not configured on Cloudflare Pages yet',
          fallbackUrl: product.paymentLinkUrl
        },
        503
      );
    }

    const isLive = isLiveStripeKey(apiKey);
    const domain = getSiteDomain(request, env);

    const params = new URLSearchParams();
    params.append('mode', 'payment');
    params.append('success_url', `${domain}/success.html?type=payment&session_id={CHECKOUT_SESSION_ID}`);
    params.append('cancel_url', `${domain}/cancel.html`);
    params.append('metadata[product_id]', product.id);
    params.append('metadata[product_name]', product.title);

    if (isLive && product.livePriceId) {
      params.append('line_items[0][price]', product.livePriceId);
      params.append('line_items[0][quantity]', '1');
    } else {
      params.append('line_items[0][price_data][currency]', product.currency);
      params.append('line_items[0][price_data][unit_amount]', String(product.unitAmount));
      params.append('line_items[0][price_data][product_data][name]', product.title);
      params.append('line_items[0][price_data][product_data][description]', product.description);
      if (domain.startsWith('https://') && product.imagePath) {
        params.append('line_items[0][price_data][product_data][images][0]', `${domain}${product.imagePath}`);
      }
      params.append('line_items[0][quantity]', '1');
    }

    const session = await stripeApiRequest(apiKey, 'POST', '/checkout/sessions', params);
    return jsonResponse({ url: session.url, id: session.id, mode: isLive ? 'live' : 'test' });
  } catch (err) {
    return jsonResponse({ error: err.message || 'Unable to create Stripe Checkout session' }, 500);
  }
}

async function handleOrderStatus(url, env) {
  const sessionId = String(url.searchParams.get('session_id') || '');
  const result = await verifyPaidStripeSession(env, sessionId);
  if (!result.configured) {
    return jsonResponse({ paid: false, configured: false, error: 'Stripe backend key not configured' }, 503);
  }
  if (result.notFound) {
    return jsonResponse({ paid: false, error: 'Commande introuvable' }, 404);
  }
  if (!result.paid) {
    return jsonResponse({ paid: false, status: result.status || 'unpaid' });
  }

  const product = PRODUCTS_CATALOG[result.order.productId] || PRODUCTS_CATALOG['we-dont-want-to-knee'];
  const [hasMp3, hasWav] = await Promise.all([
    hasDigitalAsset(env, product.files.mp3),
    hasDigitalAsset(env, product.files.wav)
  ]);

  return jsonResponse({
    paid: true,
    productId: product.id,
    title: product.title,
    artwork: product.imagePath,
    customerEmail: result.order.customerEmail || '',
    emailConfigured: Boolean(env && env.RESEND_API_KEY && env.EMAIL_FROM),
    downloadsConfigured: hasMp3 || hasWav,
    downloads: {
      mp3: hasMp3 ? `/api/download/${encodeURIComponent(sessionId)}/mp3` : null,
      wav: hasWav ? `/api/download/${encodeURIComponent(sessionId)}/wav` : null
    }
  });
}

async function handleDownload(sessionId, format, env) {
  const fmt = String(format || '').toLowerCase();
  if (fmt !== 'mp3' && fmt !== 'wav') {
    return new Response('Format invalide', { status: 400 });
  }
  const result = await verifyPaidStripeSession(env, sessionId);
  if (!result.configured) {
    return new Response('Serveur de téléchargement non configuré.', { status: 503 });
  }
  if (!result.paid) {
    return new Response('Paiement requis pour télécharger ce fichier.', { status: 403 });
  }

  const product = PRODUCTS_CATALOG[result.order.productId] || PRODUCTS_CATALOG['we-dont-want-to-knee'];
  const fileInfo = product && product.files && product.files[fmt];
  if (!fileInfo) return new Response('Fichier audio introuvable.', { status: 404 });

  // Option 1: Stream directly from private Cloudflare Workers KV (AUDIO_KV — 100% free tier)
  if (env && env.AUDIO_KV && fileInfo.kvPrefix && typeof env.AUDIO_KV.get === 'function') {
    const manifest = await env.AUDIO_KV.get(`manifest:${fileInfo.kvPrefix}`, 'json');
    if (manifest && Number(manifest.chunks) > 0 && Number(manifest.totalSize) > 0) {
      const headers = new Headers();
      headers.set('Content-Type', fileInfo.contentType);
      headers.set('Content-Disposition', `attachment; filename="${fileInfo.downloadName}"`);
      headers.set('Content-Length', String(manifest.totalSize));
      headers.set('Cache-Control', 'private, no-store');

      if (manifest.chunks === 1) {
        const singleStream = await env.AUDIO_KV.get(`chunk:${fileInfo.kvPrefix}:0`, 'stream');
        if (singleStream) {
          return new Response(singleStream, { status: 200, headers });
        }
      } else {
        const totalChunks = Number(manifest.chunks);
        const prefix = fileInfo.kvPrefix;
        let idx = 0;
        let activeReader = null;
        const bodyStream = new ReadableStream({
          async pull(controller) {
            while (true) {
              if (!activeReader) {
                if (idx >= totalChunks) {
                  controller.close();
                  return;
                }
                const chunkStream = await env.AUDIO_KV.get(`chunk:${prefix}:${idx}`, 'stream');
                idx++;
                if (!chunkStream) {
                  controller.error(new Error('Missing audio chunk'));
                  return;
                }
                activeReader = chunkStream.getReader();
              }
              const { done, value } = await activeReader.read();
              if (done) {
                activeReader = null;
                continue;
              }
              controller.enqueue(value);
              return;
            }
          },
          cancel() {
            if (activeReader) return activeReader.cancel();
          }
        });
        return new Response(bodyStream, { status: 200, headers });
      }
    }
  }

  // Option 2: Stream from Cloudflare R2 bucket binding (PRODUCTS_BUCKET)
  if (env && env.PRODUCTS_BUCKET && typeof env.PRODUCTS_BUCKET.get === 'function') {
    const obj = await env.PRODUCTS_BUCKET.get(fileInfo.r2Key);
    if (obj) {
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set('Content-Type', fileInfo.contentType);
      headers.set('Content-Disposition', `attachment; filename="${fileInfo.downloadName}"`);
      headers.set('Cache-Control', 'private, no-store');
      if (typeof obj.size === 'number') headers.set('Content-Length', String(obj.size));
      return new Response(obj.body, { status: 200, headers });
    }
  }

  const remoteUrl = env && fileInfo.envUrlKey ? String(env[fileInfo.envUrlKey] || '').trim() : '';
  if (remoteUrl.startsWith('https://')) {
    const upstream = await fetch(remoteUrl);
    if (upstream.ok && upstream.body) {
      const headers = new Headers();
      headers.set('Content-Type', fileInfo.contentType);
      headers.set('Content-Disposition', `attachment; filename="${fileInfo.downloadName}"`);
      headers.set('Cache-Control', 'private, no-store');
      const len = upstream.headers.get('Content-Length');
      if (len) headers.set('Content-Length', len);
      return new Response(upstream.body, { status: 200, headers });
    }
  }

  return new Response('Fichier audio introuvable sur le serveur.', { status: 404 });
}

async function sendDownloadEmail(env, domain, session, product) {
  const resendKey = env && env.RESEND_API_KEY ? String(env.RESEND_API_KEY).trim() : '';
  const fromAddr = env && env.EMAIL_FROM ? String(env.EMAIL_FROM).trim() : '';
  const toEmail = session && session.customer_details && session.customer_details.email
    ? String(session.customer_details.email).trim()
    : '';
  if (!resendKey || !fromAddr || !toEmail || !session || !session.id) {
    return { sent: false, reason: 'not_configured_or_missing_email' };
  }

  // Deduplicate email sends across Stripe webhook retries when ORDERS_KV is bound
  const emailKey = `email_sent:${session.id}`;
  if (env && env.ORDERS_KV) {
    try {
      const already = await env.ORDERS_KV.get(emailKey);
      if (already) return { sent: true, deduplicated: true };
    } catch (_) {}
  }

  const sid = encodeURIComponent(session.id);
  const successUrl = `${domain}/success.html?type=payment&session_id=${sid}`;
  const mp3Url = `${domain}/api/download/${sid}/mp3`;
  const wavUrl = `${domain}/api/download/${sid}/wav`;

  const html = [
    '<div style="font-family:monospace,sans-serif;background:#06060c;color:#ede9e0;padding:28px;">',
    '<div style="max-width:520px;margin:0 auto;background:#edd69c;color:#16132b;border:2px solid #16132b;padding:26px;border-radius:6px;">',
    '<h1 style="margin:0 0 12px;font-size:22px;letter-spacing:1px;">NOISE LADDER — MERCI !</h1>',
    `<p style="margin:0 0 16px;line-height:1.5;">Ton paiement pour <strong>${product.title}</strong> est confirmé. Télécharge tes fichiers haute qualité ci-dessous :</p>`,
    `<p style="margin:0 0 10px;"><a href="${mp3Url}" style="display:inline-block;background:#ff9c3b;color:#16132b;font-weight:bold;text-decoration:none;padding:12px 18px;border:2px solid #16132b;border-radius:4px;">⬇ TÉLÉCHARGER MP3 (320 kbps)</a></p>`,
    `<p style="margin:0 0 16px;"><a href="${wavUrl}" style="display:inline-block;background:#f7e4b2;color:#16132b;font-weight:bold;text-decoration:none;padding:12px 18px;border:2px solid #16132b;border-radius:4px;">⬇ TÉLÉCHARGER WAV (MASTER STUDIO)</a></p>`,
    `<p style="margin:0 0 12px;font-size:13px;">Page de téléchargement permanente : <a href="${successUrl}" style="color:#16132b;">${successUrl}</a></p>`,
    `<p style="margin:0;font-size:11px;opacity:0.75;">Référence : ${session.id}</p>`,
    '</div></div>'
  ].join('');

  const text = [
    `NOISE LADDER — MERCI !`,
    ``,
    `Ton paiement pour ${product.title} est confirmé.`,
    ``,
    `Télécharger MP3 (320 kbps) : ${mp3Url}`,
    `Télécharger WAV (Master Studio) : ${wavUrl}`,
    `Page de téléchargement : ${successUrl}`,
    ``,
    `Référence : ${session.id}`
  ].join('\n');

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: fromAddr,
      to: [toEmail],
      subject: `NOISE LADDER — Télécharge "${product.title}" (MP3 + WAV)`,
      html,
      text
    })
  });

  if (resp.ok && env && env.ORDERS_KV) {
    try {
      await env.ORDERS_KV.put(emailKey, new Date().toISOString());
    } catch (_) {}
  }
  return { sent: resp.ok, status: resp.status };
}

async function handleWebhook(request, env) {
  const rawBody = await request.text();
  const sigHeader = request.headers.get('stripe-signature') || '';
  const webhookSecret = (env && env.STRIPE_WEBHOOK_SECRET) || '';
  const apiKey = getStripeKey(env);
  const isLive = isLiveStripeKey(apiKey);

  if (webhookSecret) {
    const valid = await verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret);
    if (!valid) return new Response('Webhook signature verification failed', { status: 400 });
  } else if (isLive || !apiKey) {
    return new Response('Webhook signing secret not configured for live mode', { status: 400 });
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch (_) {
    return new Response('Invalid JSON payload', { status: 400 });
  }

  if (
    event.type === 'checkout.session.completed' ||
    event.type === 'checkout.session.async_payment_succeeded'
  ) {
    const session = event.data && event.data.object;
    if (session && session.id && session.payment_status === 'paid') {
      const rawProdId = session.metadata && session.metadata.product_id;
      const productId = Object.prototype.hasOwnProperty.call(PRODUCTS_CATALOG, rawProdId)
        ? rawProdId
        : 'we-dont-want-to-knee';
      const product = PRODUCTS_CATALOG[productId];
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
      try {
        await sendDownloadEmail(env, getSiteDomain(request, env), session, product);
      } catch (_) {}
    }
  }

  return jsonResponse({ received: true });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let pathname = url.pathname || '';
    try {
      pathname = decodeURIComponent(pathname);
    } catch (_) {
      return new Response('Bad Request.', { status: 400 });
    }

    // Block sensitive or private paths from public access
    if (
      /^\/products\/(?!preview-).+\.(mp3|wav)$/i.test(pathname) ||
      /^\/(data|node_modules|Stripe-products|\.git|\.agents|\.vscode)(\/|$)/i.test(pathname) ||
      /^\/(\.env.*|server\.js|package(-lock)?\.json)$/i.test(pathname) ||
      /\.af$/i.test(pathname)
    ) {
      return new Response('Forbidden.', { status: 403 });
    }

    if (pathname === '/api/config' && request.method === 'GET') {
      const apiKey = getStripeKey(env);
      const product = PRODUCTS_CATALOG['we-dont-want-to-knee'];
      const [hasMp3, hasWav] = await Promise.all([
        hasDigitalAsset(env, product.files.mp3),
        hasDigitalAsset(env, product.files.wav)
      ]);
      return jsonResponse({
        configured: Boolean(apiKey),
        mode: apiKey ? (isLiveStripeKey(apiKey) ? 'live' : 'test') : 'unconfigured',
        storageConfigured: hasMp3 && hasWav,
        storageFiles: { mp3: hasMp3, wav: hasWav },
        webhookConfigured: Boolean(env && env.STRIPE_WEBHOOK_SECRET),
        emailConfigured: Boolean(env && env.RESEND_API_KEY && env.EMAIL_FROM),
        domain: getSiteDomain(request, env),
        products: Object.keys(PRODUCTS_CATALOG)
      });
    }

    if (pathname === '/api/create-checkout-session' && request.method === 'POST') {
      return handleCreateCheckout(request, env);
    }

    if (pathname === '/api/order-status' && request.method === 'GET') {
      return handleOrderStatus(url, env);
    }

    if (pathname === '/api/webhook' && request.method === 'POST') {
      return handleWebhook(request, env);
    }

    const dlMatch = pathname.match(/^\/api\/download\/([^/]+)\/([^/]+)$/);
    if (dlMatch && request.method === 'GET') {
      return handleDownload(dlMatch[1], dlMatch[2], env);
    }

    // One-time admin KV uploader (strictly returns 404 whenever ADMIN_UPLOAD_TOKEN secret is not set)
    const upMatch = pathname.match(/^\/api\/admin\/kv-upload\/([a-zA-Z0-9:_-]+)$/);
    if (upMatch && request.method === 'PUT') {
      const expected = env && env.ADMIN_UPLOAD_TOKEN ? String(env.ADMIN_UPLOAD_TOKEN) : '';
      if (!expected || !env || !env.AUDIO_KV) {
        return new Response('Not Found', { status: 404 });
      }
      const auth = request.headers.get('Authorization') || '';
      const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (provided.length !== expected.length) {
        return new Response('Forbidden', { status: 403 });
      }
      let diff = 0;
      for (let i = 0; i < expected.length; i++) diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
      if (diff !== 0) return new Response('Forbidden', { status: 403 });

      const key = upMatch[1];
      if (!/^(manifest|chunk):[a-z0-9:_-]+$/.test(key)) {
        return new Response('Bad Key', { status: 400 });
      }
      const data = await request.arrayBuffer();
      await env.AUDIO_KV.put(key, data);
      return jsonResponse({ ok: true, key, bytes: data.byteLength });
    }

    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not Found', { status: 404 });
  }
};
