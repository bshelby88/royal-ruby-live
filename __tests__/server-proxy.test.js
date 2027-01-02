import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// The front door's manifest advertises GET /openapi.json and GET /.well-known/agent-card.json.
// Both live on the API host, so the static site must proxy them (Q-20261226200051).
describe('royal-ruby-live front door proxies the manifest discovery documents', () => {
  let upstream;
  let child;
  let port;
  let dir;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rrl-test-'));
    const keyFile = join(dir, 'key.pem');
    const certFile = join(dir, 'cert.pem');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyFile, '-out', certFile,
      '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1',
    ], { stdio: 'ignore' });
    upstream = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ proxied: req.url }));
    });
    await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = upstream.address().port;
    port = 18000 + Math.floor(Math.random() * 1000);
    child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        API_HOST: `127.0.0.1:${upstreamPort}`,
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server did not start')), 10000);
      child.stdout.on('data', (chunk) => {
        if (String(chunk).includes('front door on')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', (code) => reject(new Error(`server exited ${code}`)));
    });
  }, 20000);

  afterAll(async () => {
    if (child) child.kill();
    await new Promise((resolve) => upstream.close(resolve));
  });

  it('proxies /openapi.json to the API host', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/openapi.json`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ proxied: '/openapi.json' });
  });

  it('proxies /.well-known/agent-card.json to the API host', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/.well-known/agent-card.json`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ proxied: '/.well-known/agent-card.json' });
  });

  it('proxies the MCP server card and the ERC-8257 ai-tool manifest to the API host', async () => {
    for (const path of ['/.well-known/mcp/server-card.json', '/.well-known/ai-tool/law-lookup.json']) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ proxied: path });
    }
  });

  it('serves /sample and /sample.json with front-door discovery URLs', async () => {
    const sample = await fetch(`http://127.0.0.1:${port}/sample`);
    expect(sample.status).toBe(200);
    expect(sample.headers.get('content-type')).toContain('application/json');
    const body = await sample.json();
    expect(body.service).toBe('royal-ruby-live');
    expect(Array.isArray(body.samples)).toBe(true);
    expect(body.samples.length).toBeGreaterThan(0);
    expect(body.discovery.sample).toBe('https://royal-ruby-live.fly.dev/sample');
    const sampleJson = await fetch(`http://127.0.0.1:${port}/sample.json`);
    expect(sampleJson.status).toBe(200);
    expect((await sampleJson.json()).samples.length).toBe(body.samples.length);
  });

  it('serves the clean-URL aliases linked from the landing page', async () => {
    for (const [alias, title] of [
      ['/links', /Royal Ruby/i],
      ['/checklist', /Royal Ruby/i],
      ['/read', /Royal Ruby/i],
      ['/nft', /Royal Ruby/i],
    ]) {
      const response = await fetch(`http://127.0.0.1:${port}${alias}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toMatch(title);
    }
  });

  it('still serves the static manifest and landing page itself', async () => {
    const manifest = await fetch(`http://127.0.0.1:${port}/.well-known/x402.json`);
    expect(manifest.status).toBe(200);
    expect((await manifest.json()).version).toBeTruthy();
    const home = await fetch(`http://127.0.0.1:${port}/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toMatch(/Royal Ruby/i);
  });
});
