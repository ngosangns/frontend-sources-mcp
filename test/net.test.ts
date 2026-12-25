import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createFetcher } from '../src/net/http.js';
import { publicUrl } from '../src/net/url.js';
import { clean } from '../src/text.js';
import { tempDir } from './helpers.js';

let server: Server | undefined;
const serve = async (handler: RequestListener) => {
  server = createServer(handler);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
afterEach(() => void server?.close());
const local = (extra = {}) => createFetcher({ allowPrivate: true, pauseMs: 0, ...extra });

describe('untrusted input', () => {
  it('rejects non-http, local and private URLs', () => {
    for (const url of ['file:///etc/passwd', 'http://localhost/', 'http://127.0.0.1/', 'http://10.1.2.3/', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://2130706433/', 'http://router.lan/', 'https://user:pw@example.com/']) {
      expect(() => publicUrl(url), url).toThrow();
    }
    expect(publicUrl('https://ui.shadcn.com/r').href).toBe('https://ui.shadcn.com/r');
  });

  it('refuses to connect to a private address', async () => {
    const url = await serve((_q, res) => res.end('secret'));
    await expect(createFetcher({ pauseMs: 0 })(url)).rejects.toMatchObject({ kind: 'unsafe' });
  });

  it('strips HTML and control characters and cuts long text', () => {
    expect(clean('<b>a&amp;b</b>\u0000\u202e\n c')).toBe('a&b c');
    expect(clean('x'.repeat(500))!.length).toBe(300);
    expect(clean('<p></p>')).toBeUndefined();
  });
});

describe('polite fetching', () => {
  it('obeys robots.txt', async () => {
    const url = await serve((q, res) => res.end(q.url === '/robots.txt' ? 'User-agent: *\nDisallow: /no' : 'ok'));
    const fetch = local();
    await expect(fetch(`${url}/no`)).rejects.toMatchObject({ kind: 'robots' });
    await expect(fetch(`${url}/yes`)).resolves.toMatchObject({ body: 'ok' });
  });

  it('marks 403 and bot checks as blocked and does not retry them', async () => {
    let hits = 0;
    const url = await serve((q, res) => {
      if (q.url === '/robots.txt') return res.writeHead(404).end();
      hits++;
      if (q.url === '/challenge') return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Just a moment...</title>');
      res.writeHead(403).end();
    });
    const fetch = local();
    await expect(fetch(`${url}/a`)).rejects.toMatchObject({ kind: 'blocked', status: 403 });
    await expect(fetch(`${url}/challenge`)).rejects.toMatchObject({ kind: 'blocked' });
    expect(hits).toBe(2);
  });

  it('backs off on 429 and gives up as blocked', async () => {
    let hits = 0;
    const url = await serve((q, res) => {
      if (q.url === '/robots.txt') return res.writeHead(404).end();
      hits++;
      res.writeHead(429, { 'retry-after': '1' }).end();
    });
    await expect(local()(`${url}/a`)).rejects.toMatchObject({ kind: 'blocked', status: 429 });
    expect(hits).toBe(3);
  }, 15_000);

  it('asks again with the ETag and reuses the body on 304', async () => {
    const url = await serve((q, res) => {
      if (q.url === '/robots.txt') return res.writeHead(404).end();
      if (q.headers['if-none-match'] === '"1"') return res.writeHead(304).end();
      res.writeHead(200, { etag: '"1"' }).end('payload');
    });
    const cacheDir = tempDir();
    await local({ cacheDir })(`${url}/a`);
    await expect(local({ cacheDir })(`${url}/a`)).resolves.toMatchObject({ body: 'payload', notModified: true });
  });

  it('keeps at most two requests per host, and stops at the request limit', async () => {
    let now = 0, peak = 0;
    const url = await serve((_q, res) => {
      peak = Math.max(peak, ++now);
      setTimeout(() => (now--, res.end('ok')), 20);
    });
    const fetch = local({ maxRequests: 7 });
    await Promise.all(Array.from({ length: 6 }, (_, i) => fetch(`${url}/${i}`)));
    expect(peak).toBeLessThanOrEqual(2);
    await expect(fetch(`${url}/more`)).rejects.toMatchObject({ kind: 'budget' });
  });

  it('times out', async () => {
    const url = await serve(() => {});
    await expect(local()(`${url}/a`, { robots: false, timeoutMs: 100 })).rejects.toMatchObject({ kind: 'timeout' });
  });
});
