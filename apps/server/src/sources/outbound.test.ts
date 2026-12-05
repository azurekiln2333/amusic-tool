import { createServer, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isPublicAddress, outboundStream, readBounded, resolvePinnedAddress } from './outbound.js';

let server: Server;
let port: number;
let seenHost: string | undefined;
let seenAuthorization: string | undefined;
const resolver = vi.fn(async (_hostname: string) => [{ address: '127.0.0.1', family: 4 }]);

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/no-headers') return;
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: `http://second.test:${port}/final` }); response.end(); return;
    }
    seenHost = request.headers.host;
    seenAuthorization = request.headers.authorization;
    response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    if (request.url === '/stalled-body') { response.write(Buffer.alloc(32, 1)); return; }
    response.end(Buffer.alloc(200_000, 1));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture address missing');
  port = address.port;
});
afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

describe('outbound address policy', () => {
  it.each([
    '127.0.0.1', '10.2.3.4', '169.254.169.254', '192.168.1.1', '100.64.1.2', '224.1.2.3',
    '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '0:0:0:0:0:ffff:a9fe:a9fe', '::ffff:0:127.0.0.1', '64:ff9b::7f00:1',
    '2001:db8::1', '2002:7f00:1::', '3fff::1',
  ])('rejects special address %s', (address) => { expect(isPublicAddress(address)).toBe(false); });
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:808:808'])('allows public address %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
  it('checks IPv6 URL brackets and rejects private literal without DNS', async () => {
    const dns = vi.fn();
    await expect(resolvePinnedAddress('[::ffff:7f00:1]', 'public', dns)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    expect(dns).not.toHaveBeenCalled();
  });
  it('pins the validated address to the actual connection and preserves Host', async () => {
    resolver.mockClear();
    const response = await outboundStream({ url: `http://first.test:${port}/final`, addressPolicy: 'any', resolver });
    expect((await readBounded(response.stream, 16)).length).toBe(16);
    response.abort();
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(seenHost).toBe(`first.test:${port}`);
  });
  it('revalidates redirected hosts and removes cross-origin credentials', async () => {
    resolver.mockClear();
    const response = await outboundStream({
      url: `http://first.test:${port}/redirect`, addressPolicy: 'any', resolver,
      headers: { Authorization: 'fixture-private', Cookie: 'fixture=value' },
    });
    await readBounded(response.stream, 16);
    response.abort();
    expect(resolver.mock.calls.map(([host]) => host)).toEqual(['first.test', 'second.test']);
    expect(seenHost).toBe(`second.test:${port}`);
    expect(seenAuthorization).toBeUndefined();
  });
  it('enforces redirect limits', async () => {
    await expect(outboundStream({ url: `http://first.test:${port}/redirect`, addressPolicy: 'any', resolver, maxRedirects: 0 }))
      .rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  });
});

describe('outbound resource lifetime', () => {
  it('limits DNS stalls and header stalls with one deadline', async () => {
    await expect(outboundStream({ url: 'http://dns-stalled.test', resolver: async () => new Promise(() => {}), timeoutMs: 20 }))
      .rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    await expect(outboundStream({ url: `http://first.test:${port}/no-headers`, addressPolicy: 'any', resolver, timeoutMs: 20 }))
      .rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  });
  it('keeps cancellation connected after response headers', async () => {
    const controller = new AbortController();
    const response = await outboundStream({ url: `http://first.test:${port}/stalled-body`, addressPolicy: 'any', resolver, signal: controller.signal });
    const result = readBounded(response.stream, 1024, controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    expect(response.stream.destroyed).toBe(true);
  });
  it('settles capped reads immediately without waiting for end', async () => {
    const stream = new Readable({ read() { this.push(Buffer.alloc(64_000)); } });
    expect((await readBounded(stream, 1024)).length).toBe(1024);
    expect(stream.destroyed).toBe(true);
  });
  it('enforces an idle timeout after response headers', async () => {
    const response = await outboundStream({ url: `http://first.test:${port}/stalled-body`, addressPolicy: 'any', resolver, timeoutMs: 30 });
    await expect(readBounded(response.stream, 1024)).rejects.toThrow();
    response.abort();
  });
  it('rejects premature close and already-aborted reads', async () => {
    const stream = new Readable({ read() { this.push(Buffer.alloc(8)); this.destroy(); } });
    await expect(readBounded(stream, 1024)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    const controller = new AbortController(); controller.abort();
    await expect(readBounded(Readable.from([Buffer.alloc(8)]), 1024, controller.signal)).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  });
});
