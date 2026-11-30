import {
  PRODUCTS_CATALOG,
  getStripeKey,
  isLiveStripeKey,
  jsonResponse,
  verifyStripeWebhookSignature
} from '../_stripe-utils.js';

export async function onRequestPost(context) {
  const rawBody = await context.request.text();
  const sigHeader = context.request.headers.get('stripe-signature') || '';
  const webhookSecret = (context.env && context.env.STRIPE_WEBHOOK_SECRET) || '';
  const apiKey = getStripeKey(context.env);
  const isLive = isLiveStripeKey(apiKey);

  if (webhookSecret) {
    const valid = await verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret);
    if (!valid) {
      return new Response('Webhook signature verification failed', { status: 400 });
    }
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
      const order = {
        sessionId: session.id,
        productId,
        paid: true,
        amountTotal: session.amount_total,
        currency: session.currency,
        customerEmail: (session.customer_details && session.customer_details.email) || '',
        fulfilledAt: new Date().toISOString()
      };
      if (context.env && context.env.ORDERS_KV) {
        try {
          await context.env.ORDERS_KV.put(`order:${session.id}`, JSON.stringify(order));
        } catch (_) {}
      }
    }
  }

  return jsonResponse({ received: true });
}
