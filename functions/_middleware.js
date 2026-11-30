const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://*.stripe.com https://*.link.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://*.stripe.com https://i.ytimg.com https://img.youtube.com",
  "media-src 'self' blob:",
  "frame-src 'self' https://*.stripe.com https://*.link.com https://www.youtube.com https://www.youtube-nocookie.com",
  "connect-src 'self' https://*.stripe.com https://*.link.com https://formsubmit.co"
].join('; ');

export async function onRequest(context) {
  const url = new URL(context.request.url);
  let reqPath = url.pathname || '';
  try {
    reqPath = decodeURIComponent(reqPath);
  } catch (err) {
    return new Response('Bad Request.', { status: 400 });
  }

  // Block direct public access to paid masters, Node server files, order logs, secrets, and raw design files
  if (
    /^\/products\/(?!preview-).+\.(mp3|wav)$/i.test(reqPath) ||
    /^\/(data|node_modules|Stripe-products|\.git|\.agents|\.vscode)(\/|$)/i.test(reqPath) ||
    /^\/(\.env.*|server\.js|package(-lock)?\.json)$/i.test(reqPath) ||
    /\.af$/i.test(reqPath)
  ) {
    return new Response('Forbidden.', { status: 403 });
  }

  const response = await context.next();
  const contentType = response.headers.get('Content-Type') || '';
  if (contentType.includes('text/html')) {
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', CSP_HEADER);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
  return response;
}
