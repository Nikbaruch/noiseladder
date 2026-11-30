import {
  PRODUCTS_CATALOG,
  getSiteDomain,
  getStripeKey,
  isLiveStripeKey,
  jsonResponse,
  stripeApiRequest
} from '../_stripe-utils.js';

export async function onRequestPost(context) {
  try {
    let body = {};
    try {
      body = await context.request.json();
    } catch (_) {
      body = {};
    }

    const rawId = body && body.productId;
    const productId = (typeof rawId === 'string' && rawId.trim()) ? rawId.trim() : 'we-dont-want-to-knee';
    if (!Object.prototype.hasOwnProperty.call(PRODUCTS_CATALOG, productId)) {
      return jsonResponse({ error: 'Unknown product' }, 404);
    }
    const product = PRODUCTS_CATALOG[productId];

    const apiKey = getStripeKey(context.env);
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
    const domain = getSiteDomain(context.request, context.env);

    // Build Checkout Session (dynamic payment methods — never pass payment_method_types)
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
    return jsonResponse({
      url: session.url,
      id: session.id,
      mode: isLive ? 'live' : 'test'
    });
  } catch (err) {
    return jsonResponse({ error: err.message || 'Unable to create Stripe Checkout session' }, 500);
  }
}
