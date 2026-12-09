'use strict';

// Socket.IO realtime: connection auth, join_room acks & isolation, multi-client
// broadcasts, game:state_update, and single room:status_change on game end.

process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';

const request = require('supertest');
const { io: ioClient } = require('socket.io-client');
const { buildGameState, createRoomFixture, createUserFixture, resetTestDb } = require('../helpers/fixtures');

let app, server, io, db, serverPort;

beforeAll((done) => {
    ({ app, server, io } = require('../../server'));
    db = require('../../db');
    server.listen(0, () => {
        serverPort = server.address().port;
        done();
    });
});

afterAll((done) => {
    io.close();
    server.close(done);
});

beforeEach(() => resetTestDb(db));

function makeClient(token) {
    const opts = { transports: ['websocket'], forceNew: true };
    if (token) opts.auth = { token };
    return ioClient(`http://127.0.0.1:${serverPort}`, opts);
}

function waitForConnect(client) {
    return new Promise((resolve, reject) => {
        if (client.connected) return resolve();
        client.once('connect', resolve);
        client.once('connect_error', reject);
        setTimeout(() => reject(new Error('connect timeout')), 5000);
    });
}

function joinRoom(client, roomId) {
    return new Promise(resolve => client.emit('join_room', roomId, resolve));
}

function waitForEvent(client, event, timeout = 3000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${event}`)), timeout);
        client.once(event, data => { clearTimeout(timer); resolve(data); });
    });
}

describe('Socket.IO realtime', () => {
    test('authenticates valid/observer sockets, rejects invalid JWT, and enforces join_room membership', async () => {
        const { id: u1, token: t1 } = createUserFixture(db);
        const { token: outsider } = createUserFixture(db);
        const room = createRoomFixture(db, u1, { inviteCode: 'SCKT01', maxPlayers: 4 });

        const [valid, obs, outSock] = [makeClient(t1), makeClient(null), makeClient(outsider)];
        await Promise.all([waitForConnect(valid), waitForConnect(obs), waitForConnect(outSock)]);
        expect(await joinRoom(valid, room.id)).toEqual({ ok: true });
        expect(await joinRoom(obs, room.id)).toMatchObject({ ok: false });
        expect(await joinRoom(outSock, room.id)).toMatchObject({ ok: false });

        valid.emit('leave_room', room.id);
        expect(valid.connected).toBe(true);
        [valid, obs, outSock].forEach(c => c.disconnect());

        const bad = makeClient('invalid-jwt-token');
        await expect(waitForConnect(bad)).rejects.toThrow();
        bad.disconnect();
    });

    test('two clients in same room receive broadcasts; another room is isolated', async () => {
        const u1 = createUserFixture(db);
        const u2 = createUserFixture(db);
        const u3 = createUserFixture(db);
        const uOther = createUserFixture(db);
        const roomA = createRoomFixture(db, u1.id, { inviteCode: 'ROOMA1', maxPlayers: 4 });
        const roomB = createRoomFixture(db, uOther.id, { inviteCode: 'ROOMB1', maxPlayers: 4 });
        await request(app).post(`/api/rooms/${roomA.id}/join`).set('Authorization', `Bearer ${u2.token}`).send({ player_name: 'P2' }).expect(200);

        const [c1, c2, cOther] = [makeClient(u1.token), makeClient(u2.token), makeClient(uOther.token)];
        await Promise.all([waitForConnect(c1), waitForConnect(c2), waitForConnect(cOther)]);
        await Promise.all([joinRoom(c1, roomA.id), joinRoom(c2, roomA.id), joinRoom(cOther, roomB.id)]);

        let leaked = false;
        cOther.on('room:member_change', () => { leaked = true; });
        const p1 = waitForEvent(c1, 'room:member_change');
        const p2 = waitForEvent(c2, 'room:member_change');

        await request(app).post(`/api/rooms/${roomA.id}/join`).set('Authorization', `Bearer ${u3.token}`).send({ player_name: 'P3' }).expect(200);
        const [ev1, ev2] = await Promise.all([p1, p2]);
        expect(ev1.room_members).toHaveLength(3);
        expect(ev2.room_members).toHaveLength(3);
        // Round-trip barrier on cOther ensures any errant event would have arrived.
        await joinRoom(cOther, roomB.id);
        expect(leaked).toBe(false);
        [c1, c2, cOther].forEach(c => c.disconnect());
    });

    test('game action broadcasts game:state_update only to its own room', async () => {
        const u1 = createUserFixture(db);
        const u2 = createUserFixture(db);
        const room1 = createRoomFixture(db, u1.id, { inviteCode: 'GUPD01', maxPlayers: 4 });
        const room2 = createRoomFixture(db, u2.id, { inviteCode: 'GUPD02', maxPlayers: 4 });
        const gs = buildGameState(['Alice', 'Bob']);
        gs.players[0].userId = u1.id;
        gs.players[1].userId = u2.id;
        gs.players[0].diceRolled = true;
        const gameId = (await request(app).post('/api/games').set('Authorization', `Bearer ${u1.token}`).send({ room_id: room1.id, game_state: gs }).expect(200)).body.id;

        const [c1, c2] = [makeClient(u1.token), makeClient(u2.token)];
        await Promise.all([waitForConnect(c1), waitForConnect(c2)]);
        await Promise.all([joinRoom(c1, room1.id), joinRoom(c2, room2.id)]);

        let leaked = false;
        c2.on('game:state_update', () => { leaked = true; });
        const updateP = waitForEvent(c1, 'game:state_update');

        await request(app).post(`/api/games/${gameId}/actions`).set('Authorization', `Bearer ${u1.token}`)
            .send({ actionId: 'sock-act-1', type: 'end_turn', payload: {}, expectedVersion: 0 }).expect(200);
        const update = await updateP;
        expect(update.game_state.currentPlayerIndex).toBe(1);
        expect(update.game_state).not.toHaveProperty('chanceCards');
        expect(update.game_state).not.toHaveProperty('communityChestCards');
        expect(update.game_state).not.toHaveProperty('gameLog');
        const raw = JSON.parse(db.prepare('SELECT game_state FROM games WHERE id = ?').get(gameId).game_state);
        expect(Array.isArray(raw.chanceCards) && raw.chanceCards.length).toBeGreaterThan(0);
        expect(Array.isArray(raw.communityChestCards) && raw.communityChestCards.length).toBeGreaterThan(0);
        expect(Array.isArray(raw.gameLog) && raw.gameLog.length).toBeGreaterThan(0);
        await joinRoom(c2, room2.id);
        expect(leaked).toBe(false);
        [c1, c2].forEach(c => c.disconnect());
    });

    test('ending the game emits room:status_change completed once', async () => {
        const host = createUserFixture(db);
        const bob = createUserFixture(db);
        const room = createRoomFixture(db, host.id, { inviteCode: 'ENDS01', maxPlayers: 4 });
        await request(app).post(`/api/rooms/${room.id}/join`).set('Authorization', `Bearer ${bob.token}`).send({ player_name: 'Bob' }).expect(200);
        const gs = buildGameState(['Alice', 'Bob']);
        gs.players[0].userId = host.id;
        gs.players[1].userId = bob.id;
        const started = await request(app).post('/api/games').set('Authorization', `Bearer ${host.token}`).send({ room_id: room.id, game_state: gs }).expect(200);

        const client = makeClient(bob.token);
        await waitForConnect(client);
        await joinRoom(client, room.id);
        const statuses = [];
        const firstStatus = waitForEvent(client, 'room:status_change');
        client.on('room:status_change', payload => statuses.push(payload));

        const end = (actionId, expectedVersion) => request(app).post(`/api/games/${started.body.id}/actions`)
            .set('Authorization', `Bearer ${host.token}`).send({ actionId, type: 'host_end_game', payload: {}, expectedVersion });
        const first = await end('end-1', started.body.state_version).expect(200);
        await end('end-2', first.body.game.state_version);
        await firstStatus;
        await joinRoom(client, room.id); // barrier

        expect(statuses).toHaveLength(1);
        expect(statuses[0]).toMatchObject({ id: room.id, status: 'completed' });
        expect(statuses[0].room_members.map(m => m.player_name)).toContain('Bob');
        client.disconnect();
    });
});
