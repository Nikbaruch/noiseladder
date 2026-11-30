import {
  PRODUCTS_CATALOG,
  verifyPaidStripeSession
} from '../../../_stripe-utils.js';

export async function onRequestGet(context) {
  const sessionId = String((context.params && context.params.sessionId) || '');
  const format = String((context.params && context.params.format) || '').toLowerCase();

  if (format !== 'mp3' && format !== 'wav') {
    return new Response('Format invalide', { status: 400 });
  }

  const result = await verifyPaidStripeSession(context.env, sessionId);
  if (!result.configured) {
    return new Response('Serveur de téléchargement non configuré.', { status: 503 });
  }
  if (!result.paid) {
    return new Response('Paiement requis pour télécharger ce fichier.', { status: 403 });
  }

  const product = PRODUCTS_CATALOG[result.order.productId] || PRODUCTS_CATALOG['we-dont-want-to-knee'];
  const fileInfo = product && product.files && product.files[format];
  if (!fileInfo) {
    return new Response('Fichier audio introuvable.', { status: 404 });
  }

  // Option 1: Serve directly from private Cloudflare R2 bucket binding (PRODUCTS_BUCKET)
  if (context.env && context.env.PRODUCTS_BUCKET && typeof context.env.PRODUCTS_BUCKET.get === 'function') {
    const obj = await context.env.PRODUCTS_BUCKET.get(fileInfo.r2Key);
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

  // Option 2: Proxy from private HTTPS URL stored in Cloudflare secret env var (never exposed to browser)
  const remoteUrl = context.env && fileInfo.envUrlKey ? String(context.env[fileInfo.envUrlKey] || '').trim() : '';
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
