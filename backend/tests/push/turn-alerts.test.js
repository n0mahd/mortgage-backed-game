'use strict';

// Turn alerts end to end: real web-push encryption & VAPID signing delivered to
// a local HTTPS stand-in, SSRF allowlist & production guard, 410 cleanup,
// device cap, rule-vote alerts, and presence suppression.

process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_ALLOW_LOCAL_ENDPOINTS = 'true';
process.env.ALLOW_STATE_REPAIR = 'true';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const request = require('supertest');
const webpush = require('web-push');
const { io: ioClient } = require('socket.io-client');
const { createUserFixture, createRoomFixture, addRoomMemberFixture, resetTestDb } = require('../helpers/fixtures');

const vapid = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.VAPID_PRIVATE_KEY = vapid.privateKey;

let app, server, db, pushServer, pushBase, serverUrl;
let received = [];
let respondWith = 201;
let pushWaiters = [];

function fakeSub(id) {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    return {
        endpoint: `${pushBase}/push/${id}`,
        keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
    };
}

function waitForPushCount(count, timeout = 3000) {
    if (received.length >= count) return Promise.resolve(received);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Expected ${count} push(es), got ${received.length}`)), timeout);
        pushWaiters.push({ count, resolve: () => { clearTimeout(timer); resolve(received); } });
    });
}

async function settleBrief() {
    await new Promise(r => setTimeout(r, 40));
    return received;
}

beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-test-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
        '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    const cert = fs.readFileSync(path.join(dir, 'cert.pem'));
    https.globalAgent.options.ca = cert;
    pushServer = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            received.push({ path: req.url, headers: req.headers, bytes: Buffer.concat(chunks).length });
            res.statusCode = respondWith;
            res.end();
            const remaining = [];
            for (const w of pushWaiters) {
                if (received.length >= w.count) w.resolve();
                else remaining.push(w);
            }
            pushWaiters = remaining;
        });
    });
    await new Promise(resolve => pushServer.listen(0, '127.0.0.1', resolve));
    pushBase = `https://127.0.0.1:${pushServer.address().port}`;
    ({ app, server } = require('../../server'));
    db = require('../../db');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    serverUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
    await new Promise(resolve => pushServer.close(resolve));
    await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
    received = [];
    respondWith = 201;
    pushWaiters = [];
    resetTestDb(db);
});

async function startTwoPlayerGame() {
    const alice = createUserFixture(db, { anonymous: true });
    const bob = createUserFixture(db, { anonymous: true });
    const room = createRoomFixture(db, alice.id, { name: 'Friday night', playerName: 'Alice', maxPlayers: 2 });
    addRoomMemberFixture(db, room.id, bob.id, 'Bob');
    const game = await request(app).post('/api/games').set('Authorization', `Bearer ${alice.token}`).send({ room_id: room.id });
    return { alice, bob, room, game: game.body };
}

async function act(user, game, type, payload = {}) {
    const latest = await request(app).get(`/api/games/${game.id}`).set('Authorization', `Bearer ${user.token}`);
    return request(app).post(`/api/games/${game.id}/actions`).set('Authorization', `Bearer ${user.token}`)
        .send({ actionId: crypto.randomUUID(), type, payload, expectedVersion: latest.body.state_version });
}

const ROLL_THREE = { testDice: [1, 2] };
async function passTurn(user, game) {
    expect((await act(user, game, 'roll_dice', ROLL_THREE)).status).toBe(200);
    expect((await act(user, game, 'end_turn')).status).toBe(200);
}
const subscribe = (user, subscription) => request(app).post('/api/push/subscriptions').set('Authorization', `Bearer ${user.token}`).send({ subscription });

describe('Web Push turn alerts', () => {
    test('config, auth, SSRF endpoint allowlist, and production local-endpoint guard', async () => {
        expect((await request(app).get('/api/push/config')).body).toEqual({ enabled: true, publicKey: vapid.publicKey });
        await request(app).post('/api/push/subscriptions').send({ subscription: fakeSub('anon') }).expect(401);

        const user = createUserFixture(db, { anonymous: true });
        const keys = fakeSub('x').keys;
        for (const endpoint of [
            'http://web.push.apple.com/abc', 'https://evil.example/push', 'https://web.push.apple.com.evil.example/abc',
            'https://169.254.169.254/latest/meta-data', 'https://fcm.googleapis.com:8443/fcm/send/abc', 'file:///etc/passwd',
        ]) {
            expect((await subscribe(user, { endpoint, keys })).status).toBe(400);
        }
        process.env.PUSH_ALLOW_LOCAL_ENDPOINTS = 'false';
        expect((await subscribe(user, fakeSub('local'))).status).toBe(400);
        process.env.PUSH_ALLOW_LOCAL_ENDPOINTS = 'true';

        const push = require('../../services/push');
        process.env.APP_ENV = 'production';
        process.env.CORS_ORIGINS = 'https://example.test';
        try {
            expect(push.validateSubscription(fakeSub('local-prod'))).toBeNull();
            expect(() => require('../../config').getConfig()).toThrow(/PUSH_ALLOW_LOCAL_ENDPOINTS/);
        } finally {
            delete process.env.APP_ENV;
            delete process.env.CORS_ORIGINS;
        }
        expect((await subscribe(user, { endpoint: 'https://web.push.apple.com/QGx1', keys })).status).toBe(200);
    });

    test('encrypted VAPID turn alert fires on end_turn only (not on roll or starter-initiated start)', async () => {
        const alice = createUserFixture(db, { anonymous: true });
        const bob = createUserFixture(db, { anonymous: true });
        const room = createRoomFixture(db, alice.id, { name: 'Friday night', playerName: 'Alice', maxPlayers: 2 });
        addRoomMemberFixture(db, room.id, bob.id, 'Bob');
        await subscribe(alice, fakeSub('alice-phone'));
        await subscribe(bob, fakeSub('bob-phone'));
        const game = (await request(app).post('/api/games').set('Authorization', `Bearer ${alice.token}`).send({ room_id: room.id })).body;
        expect(await settleBrief()).toEqual([]);

        expect((await act(alice, game, 'roll_dice', ROLL_THREE)).status).toBe(200);
        expect(await settleBrief()).toEqual([]);

        expect((await act(alice, game, 'end_turn')).status).toBe(200);
        const pushes = await waitForPushCount(1);
        expect(pushes.map(p => p.path)).toEqual(['/push/bob-phone']);
        expect(pushes[0].headers['content-encoding']).toBe('aes128gcm');
        expect(pushes[0].headers.authorization).toMatch(/^vapid t=.+, k=/);
        expect(Number(pushes[0].headers.ttl)).toBeGreaterThan(0);
        expect(pushes[0].bytes).toBeGreaterThan(0);
    });

    test('410 deletes stale subscription, 500 never breaks actions, unsubscribe & 5-device cap work', async () => {
        const { alice, bob, game } = await startTwoPlayerGame();
        await subscribe(bob, fakeSub('bob-old'));
        respondWith = 410;
        await passTurn(alice, game);
        await waitForPushCount(1);
        // Let 410 handler delete row
        const deadline = Date.now() + 1000;
        while (db.prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?`).get(bob.id).n > 0 && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 10));
        }
        expect(db.prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?`).get(bob.id).n).toBe(0);

        // 500 resilience
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        await subscribe(alice, fakeSub('alice-500'));
        respondWith = 500;
        await passTurn(bob, game);
        await waitForPushCount(2);
        errSpy.mockRestore();

        // Unsubscribe + 5-device cap
        const sub = fakeSub('temp');
        const user = createUserFixture(db, { anonymous: true });
        await subscribe(user, sub);
        expect((await request(app).delete('/api/push/subscriptions').set('Authorization', `Bearer ${user.token}`).send({ endpoint: sub.endpoint })).body).toEqual({ ok: true, devices: 0 });
        for (let i = 0; i < 7; i++) await subscribe(user, fakeSub(`dev-${i}`));
        const rows = db.prepare(`SELECT endpoint FROM push_subscriptions WHERE user_id = ?`).all(user.id).map(r => r.endpoint);
        expect(rows).toHaveLength(5);
        expect(rows.some(e => e.endsWith('/dev-6'))).toBe(true);
        expect(rows.some(e => e.endsWith('/dev-0'))).toBe(false);
    });

    test('new rule vote alerts other players once, and closing vote sends none', async () => {
        const { alice, bob, game } = await startTwoPlayerGame();
        await subscribe(alice, fakeSub('alice-phone'));
        await subscribe(bob, fakeSub('bob-phone'));
        await act(alice, game, 'roll_dice', ROLL_THREE);
        received = [];
        await act(alice, game, 'propose_rule_change', { rule: 'passGoAmount', value: 300 });
        expect((await waitForPushCount(1)).map(p => p.path)).toEqual(['/push/bob-phone']);
        received = [];
        await act(alice, game, 'end_turn');
        expect((await waitForPushCount(1)).map(p => p.path)).toEqual(['/push/bob-phone']);
        await act(bob, game, 'vote_rule_change', { approve: true });
        received = [];
        expect(await settleBrief()).toEqual([]);
    });

    test('presence suppresses push only while that player has the game visible', async () => {
        const { alice, bob, game, room } = await startTwoPlayerGame();
        await subscribe(bob, fakeSub('bob-phone'));

        const openPage = async user => {
            const socket = ioClient(serverUrl, { auth: { token: user.token }, transports: ['websocket'], forceNew: true });
            await new Promise((res, rej) => { socket.once('connect', res); socket.once('connect_error', rej); });
            await new Promise(res => socket.emit('join_room', room.id, res));
            return socket;
        };
        const setVisible = async (socket, visible) => {
            socket.emit('presence', { visible });
            await new Promise(res => socket.emit('join_room', room.id, res)); // FIFO sync barrier
        };

        const bobPage = await openPage(bob);
        const alicePage = await openPage(alice);
        await setVisible(bobPage, true);
        await passTurn(alice, game);
        expect(await settleBrief()).toEqual([]);

        await passTurn(bob, game);
        await setVisible(bobPage, false);
        await setVisible(alicePage, true); // Alice looking doesn't silence Bob
        await passTurn(alice, game);
        expect((await waitForPushCount(1)).map(p => p.path)).toEqual(['/push/bob-phone']);

        received = [];
        await passTurn(bob, game);
        await setVisible(bobPage, true);
        bobPage.disconnect();
        await new Promise(r => setTimeout(r, 30));
        await passTurn(alice, game);
        expect((await waitForPushCount(1)).map(p => p.path)).toEqual(['/push/bob-phone']);
        alicePage.disconnect();
    });
});
