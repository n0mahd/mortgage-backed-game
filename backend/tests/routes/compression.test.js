'use strict';

const express = require('express');
const http = require('http');
const zlib = require('zlib');
const request = require('supertest');
const { startTestServer, closeTestServer } = require('../helpers/testServer');

function rawRequest(port, { method = 'GET', path = '/', headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, method, path, headers }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                resolve({
                    statusCode: res.statusCode,
                    headers: res.headers,
                    body: Buffer.concat(chunks),
                });
            });
        });
        req.on('error', reject);
        req.end();
    });
}

describe('Async HTTP response compression middleware', () => {
    let app;
    let middleware;
    let testServer;
    let testPort;

    beforeAll(async () => {
        ({ app } = await startTestServer());
        const { createCompressionMiddleware } = require('../../server');
        middleware = createCompressionMiddleware;

        const harness = express();
        harness.use(middleware());

        const largeJsonPayload = {
            items: Array.from({ length: 60 }, (_, i) => ({
                id: i,
                name: `property-${i}`,
                description: 'A repeated compressible string for mortgage-backed payloads.',
            })),
        };
        const largeTextPayload = 'Mortgage Backed Monopoly async compression test.\n'.repeat(60);

        harness.get('/large-json', (_req, res) => {
            res.json(largeJsonPayload);
        });

        harness.get('/large-send-object', (_req, res) => {
            const ret = res.status(201).send(largeJsonPayload);
            if (ret !== res) {
                throw new Error('res.send did not return res for chaining');
            }
        });

        harness.get('/large-text', (_req, res) => {
            res.type('text/plain').send(largeTextPayload);
        });

        harness.get('/small-json', (_req, res) => {
            res.json({ ok: true, tiny: 'hi' });
        });

        harness.get('/binary-octet', (_req, res) => {
            res.type('application/octet-stream').send(Buffer.alloc(2048, 0xab));
        });

        harness.get('/binary-png', (_req, res) => {
            res.type('image/png').send(Buffer.alloc(2048, 0xcd));
        });

        harness.get('/already-encoded', (_req, res) => {
            const preCompressed = zlib.gzipSync(Buffer.from(largeTextPayload));
            res.setHeader('Content-Encoding', 'gzip');
            res.type('text/plain').send(preCompressed);
        });

        harness.get('/double-send', (_req, res) => {
            res.status(200).send(largeJsonPayload);
            res.send({ ignored: true });
        });

        harness.get('/headers-sent-race', (_req, res) => {
            res.type('text/plain').send(largeTextPayload);
            res.end('early-finish');
        });

        harness.get('/concurrent/:id', (req, res) => {
            const id = req.params.id;
            res.json({
                id,
                data: `payload-for-request-${id}-`.repeat(80),
            });
        });

        await new Promise((resolve) => {
            testServer = harness.listen(0, '127.0.0.1', () => {
                testPort = testServer.address().port;
                resolve();
            });
        });
    });

    afterAll(async () => {
        if (testServer && testServer.listening) {
            await new Promise((resolve) => testServer.close(resolve));
        }
        await closeTestServer();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('compresses >=1 KiB JSON responses with br and sets valid headers', async () => {
        const res = await rawRequest(testPort, {
            path: '/large-json',
            headers: { 'Accept-Encoding': 'gzip, deflate, br' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('br');
        expect(String(res.headers['vary'] || '')).toMatch(/accept-encoding/i);
        expect(Number(res.headers['content-length'])).toBe(res.body.length);
        expect(res.headers['etag']).toBeTruthy();

        const decompressed = zlib.brotliDecompressSync(res.body).toString('utf8');
        const parsed = JSON.parse(decompressed);
        expect(parsed.items).toHaveLength(60);
        expect(parsed.items[0].name).toBe('property-0');
        expect(res.body.length).toBeLessThan(Buffer.byteLength(decompressed));
    });

    test('compresses >=1 KiB responses with gzip when br is not offered', async () => {
        const res = await rawRequest(testPort, {
            path: '/large-text',
            headers: { 'Accept-Encoding': 'gzip, deflate' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('gzip');
        expect(String(res.headers['vary'] || '')).toMatch(/accept-encoding/i);
        expect(Number(res.headers['content-length'])).toBe(res.body.length);

        const decompressed = zlib.gunzipSync(res.body).toString('utf8');
        expect(decompressed).toContain('Mortgage Backed Monopoly async compression test.');
        expect(res.body.length).toBeLessThan(Buffer.byteLength(decompressed));
    });

    test('handles Express res.send(object) chaining and recursive res.json without double-wrapping', async () => {
        const res = await rawRequest(testPort, {
            path: '/large-send-object',
            headers: { 'Accept-Encoding': 'br' },
        });

        expect(res.statusCode).toBe(201);
        expect(res.headers['content-encoding']).toBe('br');
        expect(String(res.headers['content-type'] || '')).toMatch(/application\/json/i);

        const parsed = JSON.parse(zlib.brotliDecompressSync(res.body).toString('utf8'));
        expect(parsed.items).toHaveLength(60);
    });

    test('leaves small payloads (<1 KiB / below threshold) uncompressed', async () => {
        const res = await rawRequest(testPort, {
            path: '/small-json',
            headers: { 'Accept-Encoding': 'br, gzip' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBeUndefined();
        expect(JSON.parse(res.body.toString('utf8'))).toEqual({ ok: true, tiny: 'hi' });
    });

    test('skips compression on HEAD requests', async () => {
        const res = await rawRequest(testPort, {
            method: 'HEAD',
            path: '/large-json',
            headers: { 'Accept-Encoding': 'br, gzip' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBeUndefined();
        expect(res.body.length).toBe(0);
    });

    test('skips compression for non-compressible MIME types', async () => {
        const octetRes = await rawRequest(testPort, {
            path: '/binary-octet',
            headers: { 'Accept-Encoding': 'br, gzip' },
        });
        expect(octetRes.statusCode).toBe(200);
        expect(octetRes.headers['content-encoding']).toBeUndefined();
        expect(octetRes.body.length).toBe(2048);
        expect(octetRes.body[0]).toBe(0xab);

        const pngRes = await rawRequest(testPort, {
            path: '/binary-png',
            headers: { 'Accept-Encoding': 'br, gzip' },
        });
        expect(pngRes.statusCode).toBe(200);
        expect(pngRes.headers['content-encoding']).toBeUndefined();
        expect(pngRes.body.length).toBe(2048);
        expect(pngRes.body[0]).toBe(0xcd);
    });

    test('skips responses that already have Content-Encoding set', async () => {
        const res = await rawRequest(testPort, {
            path: '/already-encoded',
            headers: { 'Accept-Encoding': 'br, gzip' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('gzip');
        const decompressed = zlib.gunzipSync(res.body).toString('utf8');
        expect(decompressed).toContain('Mortgage Backed Monopoly async compression test.');
    });

    test('falls back cleanly to uncompressed body when async compression errors', async () => {
        jest.spyOn(zlib, 'gzip').mockImplementation((_buf, _opts, cb) => {
            process.nextTick(() => cb(new Error('simulated gzip failure')));
        });

        const res = await rawRequest(testPort, {
            path: '/large-json',
            headers: { 'Accept-Encoding': 'gzip' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBeUndefined();
        const parsed = JSON.parse(res.body.toString('utf8'));
        expect(parsed.items).toHaveLength(60);
    });

    test('guards against double-send and headers-sent races without crashing', async () => {
        const doubleRes = await rawRequest(testPort, {
            path: '/double-send',
            headers: { 'Accept-Encoding': 'br' },
        });
        expect(doubleRes.statusCode).toBe(200);
        expect(doubleRes.headers['content-encoding']).toBe('br');
        const parsed = JSON.parse(zlib.brotliDecompressSync(doubleRes.body).toString('utf8'));
        expect(parsed.items).toHaveLength(60);

        const raceRes = await rawRequest(testPort, {
            path: '/headers-sent-race',
            headers: { 'Accept-Encoding': 'gzip' },
        });
        expect(raceRes.statusCode).toBe(200);
        expect(raceRes.body.toString('utf8')).toBe('early-finish');
    });

    test('handles concurrent compressed requests without payload corruption or double-send errors', async () => {
        const requests = Array.from({ length: 24 }, (_, i) => {
            const encoding = i % 2 === 0 ? 'br' : 'gzip';
            return rawRequest(testPort, {
                path: `/concurrent/${i}`,
                headers: { 'Accept-Encoding': encoding },
            }).then((res) => ({ i, encoding, res }));
        });

        const results = await Promise.all(requests);
        for (const { i, encoding, res } of results) {
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-encoding']).toBe(encoding);
            const raw = encoding === 'br'
                ? zlib.brotliDecompressSync(res.body)
                : zlib.gunzipSync(res.body);
            const parsed = JSON.parse(raw.toString('utf8'));
            expect(parsed.id).toBe(String(i));
            expect(parsed.data).toBe(`payload-for-request-${i}-`.repeat(80));
        }
    });

    test('wires middleware cleanly on the production Express app', async () => {
        const health = await request(app)
            .get('/api/health')
            .set('Accept-Encoding', 'br, gzip');
        expect(health.status).toBe(200);
        expect(health.body.ok).toBe(true);
    });
});
