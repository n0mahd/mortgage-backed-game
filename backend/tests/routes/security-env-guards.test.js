'use strict';

// Security & operational environment guards: JWT secret rotation (on & off),
// production rate limits (HTTP + MCP), CORS origin allowlist & JSON error
// scrubbing, and /api/health + operational SQLite indexes.

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { io: ioClient } = require('socket.io-client');
const {
    addRoomMemberFixture,
    buildGameState,
    createGameFixture,
    createRoomFixture,
    createUserFixture,
    resetTestDb,
} = require('../helpers/fixtures');

function bootFreshServer(env) {
    jest.resetModules();
    const saved = {};
    const keys = [
        'DB_PATH', 'JWT_SECRET', 'JWT_SECRET_PREVIOUS', 'CORS_ORIGINS',
        'RATE_LIMIT_ENABLED', 'AUTH_RATE_LIMIT_MAX', 'AUTH_RATE_LIMIT_WINDOW_MS',
        'ROOM_CREATE_RATE_LIMIT_MAX', 'ROOM_CREATE_RATE_LIMIT_WINDOW_MS',
        'GAME_ACTION_RATE_LIMIT_MAX', 'GAME_ACTION_RATE_LIMIT_WINDOW_MS',
    ];
    for (const k of keys) {
        saved[k] = process.env[k];
        delete process.env[k];
    }
    Object.assign(process.env, { DB_PATH: ':memory:', JWT_SECRET: 'test-secret', ...env });
    const srv = require('../../server');
    const db = require('../../db');
    const authMod = require('../../auth');
    const agentSeats = require('../../services/agentSeats');
    return {
        ...srv,
        db,
        authMod,
        agentSeats,
        restore() {
            for (const k of keys) {
                if (saved[k] === undefined) delete process.env[k];
                else process.env[k] = saved[k];
            }
        },
    };
}

describe('JWT secret rotation', () => {
    test('with JWT_SECRET_PREVIOUS: old tokens work, refresh over HTTP/batch/socket, and forged tokens fail', async () => {
        const ctx = bootFreshServer({ JWT_SECRET: 'new-secret', JWT_SECRET_PREVIOUS: 'test-secret' });
        await new Promise(resolve => ctx.server.listen(0, resolve));
        const port = ctx.server.address().port;
        try {
            const user = createUserFixture(ctx.db, { anonymous: true }); // signed with test-secret
            expect(ctx.authMod.readToken(user.token)).toEqual({ userId: user.id, stale: true });

            // HTTP refresh header + subsequent call clean
            const res = await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${user.token}`).expect(200);
            const fresh = res.headers['x-refreshed-token'];
            expect(jwt.verify(fresh, 'new-secret').sub).toBe(user.id);
            expect(res.headers['access-control-expose-headers']).toMatch(/X-Refreshed-Token/i);
            const again = await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${fresh}`).expect(200);
            expect(again.headers['x-refreshed-token']).toBeUndefined();

            // Forged secret rejected
            const forged = jwt.sign({ sub: user.id }, 'not-a-secret-we-know', { expiresIn: '1h' });
            const bad = await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${forged}`).expect(401);
            expect(bad.headers['x-refreshed-token']).toBeUndefined();

            // Batch refresh-tokens (hotseat)
            const current = jwt.sign({ sub: user.id }, 'new-secret', { expiresIn: '1h' });
            const batch = await request(ctx.app).post('/api/auth/refresh-tokens').send({ tokens: [user.token, current, 'garbage', 42] }).expect(200);
            expect(jwt.verify(batch.body.tokens[0], 'new-secret').sub).toBe(user.id);
            expect(batch.body.tokens.slice(1)).toEqual([current, null, null]);

            // Socket refresh event
            const client = ioClient(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true, auth: { token: user.token } });
            try {
                const sockFresh = await new Promise((resolve, reject) => {
                    client.once('auth:token_refreshed', resolve);
                    client.once('connect_error', reject);
                    setTimeout(() => reject(new Error('no refresh')), 5000);
                });
                expect(jwt.verify(sockFresh, 'new-secret').sub).toBe(user.id);
            } finally {
                client.close();
            }
        } finally {
            ctx.io.close();
            await new Promise(resolve => ctx.server.close(resolve));
            ctx.restore();
        }
    });

    test('without JWT_SECRET_PREVIOUS: old-secret tokens are refused', async () => {
        const ctx = bootFreshServer({ JWT_SECRET: 'new-secret' });
        try {
            const user = createUserFixture(ctx.db, { anonymous: true });
            await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${user.token}`).expect(401);
        } finally {
            ctx.restore();
        }
    });
});

describe('production rate limits', () => {
    let ctx;
    beforeAll(() => {
        ctx = bootFreshServer({
            RATE_LIMIT_ENABLED: 'true',
            AUTH_RATE_LIMIT_MAX: '2', AUTH_RATE_LIMIT_WINDOW_MS: '60000',
            ROOM_CREATE_RATE_LIMIT_MAX: '1', ROOM_CREATE_RATE_LIMIT_WINDOW_MS: '60000',
            GAME_ACTION_RATE_LIMIT_MAX: '1', GAME_ACTION_RATE_LIMIT_WINDOW_MS: '60000',
        });
    });
    afterAll(() => ctx.restore());
    beforeEach(() => resetTestDb(ctx.db));

    test('enforces auth, room-create, game-action, and MCP per-seat rate limits', async () => {
        // Auth limit
        await request(ctx.app).post('/api/auth/send-otp').send({ email: 'limit@example.com' }).expect(200);
        await request(ctx.app).post('/api/auth/send-otp').send({ email: 'limit@example.com' }).expect(200);
        const authLim = await request(ctx.app).post('/api/auth/send-otp').send({ email: 'limit@example.com' }).expect(429);
        expect(authLim.body.error).toBe('Too many tries. Wait a minute and try again.');
        expect(authLim.headers['retry-after']).toBeTruthy();
        expect(authLim.headers['x-ratelimit-remaining']).toBe('0');

        // Room create limit
        const u1 = createUserFixture(ctx.db);
        const u2 = createUserFixture(ctx.db);
        await request(ctx.app).post('/api/rooms').set('Authorization', `Bearer ${u1.token}`).send({ name: 'R1', player_name: 'Alice' }).expect(200);
        await request(ctx.app).post('/api/rooms').set('Authorization', `Bearer ${u1.token}`).send({ name: 'R2', player_name: 'Alice' }).expect(429);
        expect(ctx.db.prepare(`SELECT COUNT(*) AS count FROM rooms`).get().count).toBe(1);

        // HTTP game action limit
        const room = createRoomFixture(ctx.db, u1.id, { maxPlayers: 4 });
        addRoomMemberFixture(ctx.db, room.id, u2.id, 'Bob');
        const gs = buildGameState(['Alice', 'Bob']);
        gs.players[0].userId = u1.id;
        gs.players[0].diceRolled = true;
        gs.players[1].userId = u2.id;
        const game = createGameFixture(ctx.db, room.id, { gameState: gs });
        await request(ctx.app).post(`/api/games/${game.id}/actions`).set('Authorization', `Bearer ${u1.token}`).send({ actionId: 'a1', type: 'end_turn', expectedVersion: 0 }).expect(200);
        await request(ctx.app).post(`/api/games/${game.id}/actions`).set('Authorization', `Bearer ${u1.token}`).send({ actionId: 'a2', type: 'end_turn', expectedVersion: 1 }).expect(429);

        // MCP game action limit per seat
        const mcpRoom = createRoomFixture(ctx.db, u1.id, { maxPlayers: 4 });
        const { key } = ctx.agentSeats.createAgentSeat({ roomId: mcpRoom.id, hostUserId: u1.id });
        const { seat } = ctx.agentSeats.claimAgentSeat({ key, playerName: 'Robo' });
        const mcpGs = buildGameState(['Robo', 'Alice']);
        mcpGs.players[0].userId = seat.user_id;
        mcpGs.players[0].diceRolled = true;
        mcpGs.players[1].userId = u1.id;
        const mcpGame = createGameFixture(ctx.db, mcpRoom.id, { gameState: mcpGs });
        const callMcp = id => request(ctx.app).post('/api/mcp').set('Accept', 'application/json, text/event-stream')
            .send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'take_action', arguments: { agent_key: key, type: 'end_turn' } } }).expect(200);
        expect((await callMcp(1)).body.result.isError).toBeFalsy();
        const mcpLim = await callMcp(2);
        expect(mcpLim.body.result.isError).toBe(true);
        expect(mcpLim.body.result.content[0].text).toMatch(/Too many requests/);
        expect(ctx.db.prepare(`SELECT COUNT(*) AS count FROM game_actions WHERE game_id = ?`).get(mcpGame.id).count).toBe(1);
    });
});

describe('CORS origin checks, error scrubbing, health, and DB indexes', () => {
    test('enforces CORS allowlist, scrubs malformed JSON errors, and verifies health & hot-path indexes', async () => {
        const ctx = bootFreshServer({ CORS_ORIGINS: 'https://mortgage.abdlh.com' });
        try {
            const badOrigin = await request(ctx.app).get('/api/health').set('Origin', 'https://evil.example').expect(403);
            expect(badOrigin.body).toEqual({ error: 'Origin not allowed' });

            const health = await request(ctx.app).get('/api/health').set('Origin', 'https://mortgage.abdlh.com').expect(200);
            expect(health.body).toMatchObject({ ok: true, env: 'test', db: { ok: true }, uptimeSeconds: expect.any(Number) });
            expect(health.body.db.migrationsApplied).toBeGreaterThanOrEqual(3);

            const badJson = await request(ctx.app).post('/api/auth/anonymous').set('Content-Type', 'application/json').send('{"broken":').expect(400);
            expect(badJson.headers['content-type']).toMatch(/json/);
            expect(JSON.stringify(badJson.body)).not.toMatch(/node_modules|backend\/|\bat /);

            const indexes = new Set(
                ['room_members', 'games', 'game_events', 'game_actions', 'otps', 'rooms']
                    .flatMap(t => ctx.db.prepare(`PRAGMA index_list(${t})`).all().map(r => r.name))
            );
            for (const name of [
                'idx_room_members_room_joined', 'idx_room_members_user_joined', 'idx_games_room',
                'idx_game_events_game_created', 'idx_game_actions_game_created', 'idx_game_actions_actor_created',
                'idx_otps_email_used_expires', 'idx_rooms_status_created',
            ]) {
                expect(indexes.has(name)).toBe(true);
            }
        } finally {
            ctx.restore();
        }
    });
});
