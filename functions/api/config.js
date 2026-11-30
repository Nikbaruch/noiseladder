import {
  PRODUCTS_CATALOG,
  getSiteDomain,
  getStripeKey,
  isLiveStripeKey,
  jsonResponse
} from '../_stripe-utils.js';

export async function onRequestGet(context) {
  const apiKey = getStripeKey(context.env);
  return jsonResponse({
    configured: Boolean(apiKey),
    mode: apiKey ? (isLiveStripeKey(apiKey) ? 'live' : 'test') : 'unconfigured',
    domain: getSiteDomain(context.request, context.env),
    products: Object.keys(PRODUCTS_CATALOG)
  });
}
