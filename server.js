require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const Stripe = require('stripe');

const app = express();
const port = process.env.PORT || 3000;
const domain = (process.env.DOMAIN || `http://localhost:${port}`).replace(/\/+$/, '');

// Prefer a Restricted API Key (rk_live_... / rk_test_...) over a full secret key (sk_...)
const stripeApiKey = process.env.STRIPE_API_KEY || process.env.STRIPE_SECRET_KEY;
if (!stripeApiKey) {
  console.error('⚠️  Missing STRIPE_API_KEY (or STRIPE_SECRET_KEY) in environment variables.');
  process.exit(1);
}

const isLiveMode = stripeApiKey.startsWith('rk_live_') || stripeApiKey.startsWith('sk_live_');
const stripe = new Stripe(stripeApiKey);

// Trusted server-side product catalog (prices & files never trusted from client)
const PRODUCTS_CATALOG = {
  'we-dont-want-to-knee': {
    id: 'we-dont-want-to-knee',
    title: "DIGITAL TRACK — We Don't Want To Knee",
    description: "We Don't Want To Knee — Noise Ladder (MP3 + master studio WAV inclus)",
    unitAmount: 100, // 1.00 EUR
    currency: 'eur',
    livePriceId: 'price_1UhQMkB6EZCrZbDxJVx2NvLe',
    isPhysical: false,
    imagePath: '/products/Vignette-knee.png',
    files: {
      mp3: {
        path: path.join(__dirname, 'products', 'WeDidntWantToKnee.mp3'),
        downloadName: 'NoiseLadder-WeDidntWantToKnee.mp3'
      },
      wav: {
        path: path.join(__dirname, 'products', 'WeDidntWantToKnee.wav'),
        downloadName: 'NoiseLadder-WeDidntWantToKnee.wav'
      }
    }
  }
};

// Lightweight JSON persistence for webhook-fulfilled paid orders
const DATA_DIR = path.join(__dirname, 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
let fulfilledOrders = {};

function loadOrders() {
  try {
    if (fs.existsSync(ORDERS_FILE)) {
      fulfilledOrders = JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf8')) || {};
    }
  } catch (err) {
    console.warn('⚠️  Could not load orders store:', err.message);
    fulfilledOrders = {};
  }
}

function saveOrders() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(ORDERS_FILE, JSON.stringify(fulfilledOrders, null, 2));
  } catch (err) {
    console.warn('⚠️  Could not persist orders store:', err.message);
  }
}

function markOrderFulfilled(session) {
  if (!session || !session.id) return;
  if (session.payment_status !== 'paid') return;
  const productId = (session.metadata && session.metadata.product_id) || 'we-dont-want-to-knee';
  if (fulfilledOrders[session.id] && fulfilledOrders[session.id].paid) return;
  fulfilledOrders[session.id] = {
    sessionId: session.id,
    productId,
    paid: true,
    amountTotal: session.amount_total,
    currency: session.currency,
    customerEmail: (session.customer_details && session.customer_details.email) || '',
    fulfilledAt: new Date().toISOString()
  };
  saveOrders();
  console.log(`✅ [Order Fulfilled] Session ${session.id} (${productId}) — ${(session.amount_total || 0) / 100} ${(session.currency || 'eur').toUpperCase()}`);
}

loadOrders();

// Content Security Policy allowing Stripe Checkout, Google Fonts, YouTube, SoundCloud & contact form
app.use((req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://*.stripe.com https://*.link.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https://*.stripe.com https://i.ytimg.com https://img.youtube.com",
      "media-src 'self' blob:",
      "frame-src 'self' https://*.stripe.com https://*.link.com https://www.youtube.com https://www.youtube-nocookie.com",
      "connect-src 'self' https://*.stripe.com https://*.link.com https://formsubmit.co"
    ].join('; ')
  );
  next();
});

// Webhook endpoint (MUST receive raw body before express.json)
app.post('/api/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let event;
  if (webhookSecret) {
    try {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } catch (err) {
      console.error(`⚠️  Webhook signature verification failed: ${err.message}`);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }
  } else if (isLiveMode) {
    console.error('❌ Refusing unverified webhook in LIVE mode: set STRIPE_WEBHOOK_SECRET.');
    return res.status(400).send('Webhook signing secret not configured for live mode');
  } else {
    try {
      event = JSON.parse(req.body.toString());
      console.log('ℹ️  Test webhook received without STRIPE_WEBHOOK_SECRET signature check');
    } catch (err) {
      return res.status(400).send('Invalid JSON payload');
    }
  }

  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object;
      if (session.payment_status === 'paid') {
        markOrderFulfilled(session);
      } else {
        console.log(`⏳ [Payment Pending] Session ${session.id} (${session.payment_status})`);
      }
      break;
    }

    case 'checkout.session.async_payment_failed': {
      const session = event.data.object;
      console.warn(`❌ [Async Payment Failed] Session ${session.id}`);
      break;
    }

    default:
      console.log(`ℹ️  Unhandled Stripe event: ${event.type}`);
  }

  res.json({ received: true });
});

app.use(express.json());

// Public non-secret config endpoint
app.get('/api/config', (req, res) => {
  res.json({
    mode: isLiveMode ? 'live' : 'test',
    domain
  });
});

// Create Stripe Checkout Session (dynamic payment methods — never hardcode payment_method_types)
app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const rawId = req.body && req.body.productId;
    const productId = (typeof rawId === 'string' && rawId.trim()) ? rawId.trim() : 'we-dont-want-to-knee';
    if (!Object.prototype.hasOwnProperty.call(PRODUCTS_CATALOG, productId)) {
      return res.status(404).json({ error: 'Unknown product' });
    }
    const product = PRODUCTS_CATALOG[productId];

    const productData = {
      name: product.title,
      description: product.description
    };
    // Stripe Checkout only accepts publicly reachable HTTPS image URLs
    if (domain.startsWith('https://') && product.imagePath) {
      productData.images = [`${domain}${product.imagePath}`];
    }

    const lineItem = (isLiveMode && product.livePriceId)
      ? { price: product.livePriceId, quantity: 1 }
      : {
          price_data: {
            currency: product.currency,
            product_data: productData,
            unit_amount: product.unitAmount
          },
          quantity: 1
        };

    const sessionConfig = {
      line_items: [lineItem],
      mode: 'payment',
      success_url: `${domain}/success.html?type=payment&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${domain}/cancel.html`,
      metadata: {
        product_id: product.id,
        product_name: product.title
      }
    };

    if (product.isPhysical) {
      sessionConfig.shipping_address_collection = {
        allowed_countries: ['FR', 'LT', 'BE', 'DE', 'US', 'GB', 'CA', 'ES', 'IT', 'CH', 'NL']
      };
    }

    const session = await stripe.checkout.sessions.create(sessionConfig);
    res.json({ url: session.url, id: session.id, mode: isLiveMode ? 'live' : 'test' });
  } catch (error) {
    console.error('Error creating Checkout Session:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Helper: verify paid status via webhook store first, falling back to Stripe retrieve API
async function verifyPaidSession(sessionId) {
  const sessionPattern = isLiveMode ? /^cs_live_[A-Za-z0-9]+$/ : /^cs_test_[A-Za-z0-9]+$/;
  if (!sessionId || !sessionPattern.test(sessionId)) {
    return null;
  }
  if (fulfilledOrders[sessionId] && fulfilledOrders[sessionId].paid) {
    return fulfilledOrders[sessionId];
  }
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session && session.payment_status === 'paid') {
      markOrderFulfilled(session);
      return fulfilledOrders[sessionId];
    }
    return { sessionId, paid: false, status: session ? session.payment_status : 'unknown' };
  } catch (err) {
    return null;
  }
}

// Order status endpoint for success.html download links
app.get('/api/order-status', async (req, res) => {
  const sessionId = String(req.query.session_id || '');
  const order = await verifyPaidSession(sessionId);
  if (!order) {
    return res.status(404).json({ paid: false, error: 'Commande introuvable' });
  }
  if (!order.paid) {
    return res.json({ paid: false, status: order.status || 'unpaid' });
  }
  const product = PRODUCTS_CATALOG[order.productId] || PRODUCTS_CATALOG['we-dont-want-to-knee'];
  res.json({
    paid: true,
    productId: product.id,
    title: product.title,
    artwork: product.imagePath,
    downloads: {
      mp3: fs.existsSync(product.files.mp3.path) ? `/api/download/${encodeURIComponent(sessionId)}/mp3` : null,
      wav: fs.existsSync(product.files.wav.path) ? `/api/download/${encodeURIComponent(sessionId)}/wav` : null
    }
  });
});

// Protected digital audio download endpoint (requires verified paid Stripe session)
app.get('/api/download/:sessionId/:format', async (req, res) => {
  const { sessionId, format } = req.params;
  if (format !== 'mp3' && format !== 'wav') {
    return res.status(400).send('Format invalide');
  }
  const order = await verifyPaidSession(sessionId);
  if (!order || !order.paid) {
    return res.status(403).send('Paiement requis pour télécharger ce fichier.');
  }
  const product = PRODUCTS_CATALOG[order.productId] || PRODUCTS_CATALOG['we-dont-want-to-knee'];
  const fileInfo = product && product.files && product.files[format];
  if (!fileInfo || !fs.existsSync(fileInfo.path)) {
    return res.status(404).send('Fichier audio introuvable sur le serveur.');
  }
  res.download(fileInfo.path, fileInfo.downloadName);
});

// Protect paid audio masters, server files, order logs, and source files from direct public access
// (public preview clips named preview-* and product PNG artwork remain accessible)
app.use((req, res, next) => {
  let reqPath = req.path || '';
  try {
    reqPath = decodeURIComponent(reqPath);
  } catch (err) {
    return res.status(400).send('Bad Request.');
  }
  if (
    /^\/products\/(?!preview-).+\.(mp3|wav)$/i.test(reqPath) ||
    /^\/(data|node_modules|Stripe-products|\.git|\.agents|\.vscode)(\/|$)/i.test(reqPath) ||
    /^\/(\.env.*|server\.js|package(-lock)?\.json)$/i.test(reqPath) ||
    /\.af$/i.test(reqPath)
  ) {
    return res.status(403).send('Forbidden.');
  }
  next();
});

// Serve static website files (including public PNG product artwork in /products/)
app.use(express.static(path.join(__dirname)));

// Fallback to index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(port, () => {
  console.log(`\n🪜 NOISE LADDER server running at: ${domain}`);
  console.log(`${isLiveMode ? '🟢' : '🟡'} Stripe Mode: ${isLiveMode ? 'PRODUCTION (LIVE)' : 'TEST / SANDBOX'}`);
  console.log(`💳 Stripe Checkout ready at /api/create-checkout-session`);
  console.log(`🎵 Protected MP3/WAV downloads ready at /api/download/:sessionId/:format`);
  console.log(`📡 Webhook fulfillment ready at /api/webhook\n`);
});
