import {
  PRODUCTS_CATALOG,
  hasDigitalAsset,
  jsonResponse,
  verifyPaidStripeSession
} from '../_stripe-utils.js';

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const sessionId = String(url.searchParams.get('session_id') || '');
  const result = await verifyPaidStripeSession(context.env, sessionId);

  if (!result.configured) {
    return jsonResponse({
      paid: false,
      configured: false,
      error: 'Stripe backend key not configured on Cloudflare Pages'
    }, 503);
  }
  if (result.notFound) {
    return jsonResponse({ paid: false, error: 'Commande introuvable' }, 404);
  }
  if (!result.paid) {
    return jsonResponse({ paid: false, status: result.status || 'unpaid' });
  }

  const product = PRODUCTS_CATALOG[result.order.productId] || PRODUCTS_CATALOG['we-dont-want-to-knee'];
  const [hasMp3, hasWav] = await Promise.all([
    hasDigitalAsset(context.env, product.files.mp3),
    hasDigitalAsset(context.env, product.files.wav)
  ]);

  return jsonResponse({
    paid: true,
    productId: product.id,
    title: product.title,
    artwork: product.imagePath,
    downloadsConfigured: hasMp3 || hasWav,
    downloads: {
      mp3: hasMp3 ? `/api/download/${encodeURIComponent(sessionId)}/mp3` : null,
      wav: hasWav ? `/api/download/${encodeURIComponent(sessionId)}/wav` : null
    }
  });
}
