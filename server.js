// Royal Ruby front door server (Fly app royal-ruby-live)
//
// One host, two audiences:
//   - humans  -> the static landing site (index.html, checklist.html, ...)
//   - agents  -> JSON front door on `Accept: application/json` and a real
//                 x402 surface: /api/* and /machine-buyer/* are reverse-proxied
//                 verbatim to the paid API (royal-ruby-x402.fly.dev), so the
//                 manifest advertised at /.well-known/x402.json is truthful:
//                 every advertised route answers 402 with the API's challenge.
//
// Added 2026-12-31 by RAEN Phoenix: the landing site used to advertise the API
// manifest while answering 404 on every paid route (PHX-PAID-NO402).
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const API_HOST = process.env.API_HOST || 'royal-ruby-x402.fly.dev';
const [API_HOSTNAME, API_PORT] = API_HOST.split(':');
const API_TIMEOUT_MS = Number(process.env.API_TIMEOUT_MS || 60000);
const CANONICAL_PAY_TO = '0x9b8a27e03ceba490953cda8ab1291c0e13baf72f';

const PROXY_PREFIXES = ['/api/', '/machine-buyer/'];
// Free discovery documents advertised in .well-known/x402.json that are served by
// the API host, not by this static site. Without the proxy they 404 on the front door
// while the manifest says they exist (Q-20261226200051).
// 2027-01-02: also proxy the MCP server card and the ERC-8257 ai-tool manifest (served by the
// API host) so the front door exposes the same discovery surface as royal-ruby-x402
// (.well-known/ai-tool/law-lookup.json is derived from the proxied OpenAPI path /api/law-lookup).
const PROXY_EXACT = new Set([
  '/openapi.json',
  '/.well-known/agent-card.json',
  '/.well-known/mcp/server-card.json',
  '/.well-known/ai-tool/law-lookup.json',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
};

const ALIASES = new Map([
  ['/start', '/index.html'],
  ['/read', '/checklist.html'],
  ['/checklist', '/checklist.html'],
  ['/links', '/links.html'],
  ['/nft', '/nft.html'],
]);

const SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

function proxy(req, res) {
  const headers = { ...req.headers, host: API_HOST, 'x-forwarded-host': req.headers.host || '', 'x-forwarded-proto': 'https' };
  delete headers.connection;
  delete headers['keep-alive'];
  delete headers['transfer-encoding'];
  delete headers['accept-encoding'];

  const upstream = httpsRequest(
    { host: API_HOSTNAME, port: API_PORT || 443, path: req.url, method: req.method, headers, timeout: API_TIMEOUT_MS },
    (up) => {
      const out = { ...up.headers };
      delete out.connection;
      delete out['keep-alive'];
      res.writeHead(up.statusCode || 502, out);
      if (req.method === 'HEAD') up.resume().on('end', () => res.end());
      else up.pipe(res);
    }
  );
  upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
    res.end(JSON.stringify({ error: 'upstream_unreachable', target: API_HOST, detail: String(err.message || err) }));
  });
  req.pipe(upstream);
}

function jsonIndex(res) {
  const body = JSON.stringify(
    {
      service: 'royal-ruby-live',
      name: 'Royal Ruby',
      description: 'Credit education landing page and x402 front door for the Royal Ruby paid law-citation API.',
      manifest: 'https://royal-ruby-live.fly.dev/.well-known/x402.json',
      paid_api: 'POST https://royal-ruby-live.fly.dev/api/law-lookup',
      api_host: `https://${API_HOST}`,
      price: '$0.005 USDC per call on Base (eip155:8453)',
      payTo: CANONICAL_PAY_TO,
      docs: 'https://royal-ruby-live.fly.dev/llms.txt',
      human_site: 'https://royal-ruby-live.fly.dev/',
    },
    null,
    2
  );
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
  res.end(body);
}

async function serveStatic(req, res, pathname) {
  const mapped = ALIASES.get(pathname) || pathname;
  const relative = normalize(mapped).replace(/^[/\\]+/, '');
  const target = join(ROOT, relative);
  if (!target.startsWith(ROOT)) {
    res.writeHead(403, SECURITY_HEADERS).end('forbidden');
    return;
  }
  let file = target;
  try {
    const body = await readFile(file);
    const type = MIME[extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, ...SECURITY_HEADERS });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    if (!extname(file)) {
      try {
        const html = await readFile(join(file, 'index.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
        res.end(req.method === 'HEAD' ? undefined : html);
        return;
      } catch {
        /* fall through to 404 */
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS }).end('not found');
  }
}

createServer(async (req, res) => {
  let pathname = '/';
  try {
    pathname = decodeURIComponent(new URL(req.url, `http://127.0.0.1:${PORT}`).pathname);
  } catch {
    res.writeHead(400, SECURITY_HEADERS).end('bad request');
    return;
  }

  // /sample is the discovery convention for a sample of paid responses; the shipped
  // file is sample.json so it is served with an application/json content type.
  if (pathname === '/sample') pathname = '/sample.json';

  if (PROXY_PREFIXES.some((p) => pathname.startsWith(p)) || PROXY_EXACT.has(pathname)) return proxy(req, res);

  if (pathname === '/health' || pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...SECURITY_HEADERS });
    res.end(
      JSON.stringify({
        status: 'ok',
        service: 'royal-ruby-live',
        api_host: API_HOST,
        payTo: CANONICAL_PAY_TO,
        manifest: '/.well-known/x402.json',
      })
    );
    return;
  }

  if (pathname === '/' && String(req.headers.accept || '').includes('application/json')) return jsonIndex(res);

  if (pathname.startsWith('/.env') || pathname.startsWith('/.git') || pathname.startsWith('/.github')) {
    res.writeHead(404, SECURITY_HEADERS).end('not found');
    return;
  }

  return serveStatic(req, res, pathname);
}).listen(PORT, '0.0.0.0', () => console.log(`royal-ruby-live front door on :${PORT} (api ${API_HOST})`));
