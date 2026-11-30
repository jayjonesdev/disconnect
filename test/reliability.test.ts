import test from 'node:test';
import assert from 'node:assert';
import * as http from 'node:http';
import * as zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { DiscogsClient } from '../src/client.js';
import {
  DiscogsError,
  InvalidJsonError,
  RequestTimeoutError,
} from '../src/error.js';
import type { RequestOptions } from '../src/types.js';

// Each test path maps to a server behaviour; the client's https.request is
// redirected to this plain-HTTP server for the duration of the file.
const routes: Record<string, (req: http.IncomingMessage, res: http.ServerResponse) => void> = {
  '/truncated': (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"releases": [{"id": 1, "title": "Abbey Ro');
  },
  '/truncated-429': (_req, res) => {
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' });
    res.end('{"message": "You are making requests too qu');
  },
  '/ok-429': (_req, res) => {
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '3' });
    res.end('{"message": "You are making requests too quickly."}');
  },
  '/never': () => {
    /* never respond */
  },
  '/stall-mid-body': (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
    res.write('{"partial": ');
  },
  '/reset-mid-body': (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
    res.write('{"partial": ');
    setTimeout(() => res.socket?.destroy(), 20);
  },
  '/corrupt-gzip': (_req, res) => {
    const gz = zlib.gzipSync(JSON.stringify({ id: 1, padding: 'x'.repeat(500) }));
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    res.end(gz.subarray(0, gz.length - 30));
  },
};

let served = 0;
const server = http.createServer((req, res) => {
  served++;
  const path = (req.url || '').split('?')[0];
  (routes[path] || ((_q, r) => { r.writeHead(404); r.end(); }))(req, res);
});
// Patch the real module object (an `import * as` namespace is a read-only copy).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const httpsModule: { request: unknown } = require('node:https');
const realRequest = httpsModule.request;
let port = 0;

test.before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  httpsModule.request = (opts: http.RequestOptions, cb: (res: http.IncomingMessage) => void) =>
    http.request({ ...opts, host: '127.0.0.1', port }, cb);
});

test.after(() => {
  httpsModule.request = realRequest;
  server.closeAllConnections();
  server.close();
});

const client = (config: Record<string, unknown> = {}) =>
  new DiscogsClient('test/1.0').setConfig({ queue: false, ...config });

const get = (c: DiscogsClient, url: string) => c.get({ url } as RequestOptions);

test('a truncated 200 body rejects with InvalidJsonError and response details', async () => {
  const err = await get(client(), '/truncated').then(
    () => assert.fail('expected rejection'),
    (e: unknown) => e
  );
  assert.ok(err instanceof InvalidJsonError);
  assert.strictEqual(err.invalidJson.url, '/truncated');
  assert.strictEqual(err.invalidJson.status, 200);
  assert.strictEqual(err.invalidJson.contentType, 'application/json');
  assert.strictEqual(err.invalidJson.bodyLength, 42);
  assert.strictEqual(err.invalidJson.bodySnippet, '{"releases": [{"id": 1, "title": "Abbey Ro');
});

test('a truncated 429 body keeps the DiscogsError status and headers', async () => {
  const err = await get(client(), '/truncated-429').then(
    () => assert.fail('expected rejection'),
    (e: unknown) => e
  );
  assert.ok(err instanceof DiscogsError);
  assert.strictEqual(err.statusCode, 429);
  assert.strictEqual(err.headers?.['retry-after'], '7');
  assert.strictEqual(err.invalidJson?.status, 429);
});

test('an error response exposes its headers (e.g. retry-after)', async () => {
  const err = await get(client(), '/ok-429').then(
    () => assert.fail('expected rejection'),
    (e: unknown) => e
  );
  assert.ok(err instanceof DiscogsError);
  assert.strictEqual(err.message, 'You are making requests too quickly.');
  assert.strictEqual(err.headers?.['retry-after'], '3');
  assert.strictEqual(err.invalidJson, undefined);
});

test('timeout: rejects when no response arrives', async () => {
  const started = Date.now();
  const err = await get(client({ timeout: 100 }), '/never').then(
    () => assert.fail('expected rejection'),
    (e: unknown) => e
  );
  assert.ok(err instanceof RequestTimeoutError);
  assert.strictEqual(err.timeoutMs, 100);
  assert.ok(Date.now() - started < 1000);
});

test('timeout: rejects once with the timeout error when the body stalls', async () => {
  let calls = 0;
  const err = await new Promise<Error | null>((resolve) => {
    client({ timeout: 100 }).get({ url: '/stall-mid-body' } as RequestOptions, (e) => {
      calls++;
      resolve(e);
    });
  });
  assert.ok(err instanceof RequestTimeoutError);
  // Give the destroyed socket's stream errors time to fire; the callback must not run again.
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(calls, 1);
});

test('a connection reset mid-body rejects instead of throwing uncaught', async () => {
  const err = await get(client(), '/reset-mid-body').then(
    () => assert.fail('expected rejection'),
    (e: unknown) => e
  );
  assert.ok(err instanceof Error);
  assert.ok(!(err instanceof RequestTimeoutError));
});

test('a corrupt gzip body rejects instead of throwing uncaught', async () => {
  const err = await get(client(), '/corrupt-gzip').then(
    () => assert.fail('expected rejection'),
    (e: unknown) => e
  );
  assert.ok(err instanceof Error);
  assert.match((err as NodeJS.ErrnoException).code || '', /^Z_/);
});

test('config.queue = false skips the queue by default; per-request queue still wins', () => {
  const seen: Array<boolean | undefined> = [];
  const c = new DiscogsClient().setConfig({ queue: false });
  c._rawRequest = function (options: RequestOptions, cb: (err: Error | null, data?: string) => void) {
    seen.push(options.queue);
    cb(null, '{}');
    return c;
  };
  c.get({ url: '/a' });
  c.get({ url: '/b', queue: true });
  assert.deepStrictEqual(seen, [false]); // '/b' goes through the queue (async)
});

test('the requests above went to the local test server, not the real API', () => {
  assert.strictEqual(served, 7);
});

test('queue stays on by default', () => {
  assert.strictEqual(new DiscogsClient().config.queue, true);
  assert.strictEqual(new DiscogsClient().config.timeout, 0);
});
