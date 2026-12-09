'use strict';

// Games HTTP API: creation, retrieval, authoritative actions, optimistic
// locking (409), idempotency, pause/resume, loan rate enforcement, corporate
// borrowing, chairman governance, events, and JSON state integrity.

process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';

const request = require('supertest');
const { addRoomMemberFixture, createRoomFixture, createUserFixture, resetTestDb } = require('../helpers/fixtures');
const { MONOPOLY_PROPERTIES } = require('../../domain/gameRules');

let app, db, user1, user2, room;

beforeAll(() => {
    ({ app } = require('../../server'));
    db = require('../../db');
});

beforeEach(() => {
    resetTestDb(db);
    user1 = createUserFixture(db);
    user2 = createUserFixture(db);
    room = createRoomFixture(db, user1.id, { inviteCode: 'ROOM01', maxPlayers: 4 });
});

const auth = token => ({ Authorization: `Bearer ${token}` });
const actPayload = (type, payload = {}, expectedVersion = 0, actionId = `act-${Math.random().toString(16).slice(2)}`) => ({ actionId, type, payload, expectedVersion });

function minimalGameState(overrides = {}) {
    return {
        currentPlayerIndex: 0,
        players: [
            { userId: user1.id, name: 'Alice', cash: 1500, position: 0, bankrupt: false, inJail: false, properties: [], corporations: [], debts: [] },
            { userId: user2.id, name: 'Bob',   cash: 1500, position: 0, bankrupt: false, inJail: false, properties: [], corporations: [], debts: [] },
        ],
        properties: [], corporations: [], gameLog: [], lastDiceRoll: null, lastCardDrawn: null,
        settings: { passGoAmount: 200, startingCash: 1500 },
        ...overrides,
    };
}

function governedCorp(overrides = {}) {
    return {
        id: 'corp-1', ticker: 'ALPH', name: 'ALPH Corporation',
        founderId: overrides.founderId || overrides.chairmanId, founderName: overrides.founderName || overrides.chairmanName,
        chairmanId: overrides.chairmanId, chairmanName: overrides.chairmanName,
        totalShares: overrides.totalShares || 8, availableShares: overrides.availableShares || 0,
        assets: [{ id: 'prop-0', name: 'Mediterranean Avenue', value: 60 }],
        shareholders: overrides.shareholders || [], debts: [], cash: 0, chairmanVotes: [],
    };
}

describe('Games HTTP API', () => {
    test('POST /api/games creates/returns idempotent game, marks room in_progress, and enforces host/auth', async () => {
        await request(app).post('/api/games').send({ room_id: room.id }).expect(401);
        await request(app).post('/api/games').set(auth(user1.token)).send({}).expect(400);
        await request(app).post('/api/games').set(auth(user2.token)).send({ room_id: room.id }).expect(403);

        const first = await request(app).post('/api/games').set(auth(user1.token)).send({ room_id: room.id }).expect(200);
        expect(typeof first.body.game_state).toBe('object');
        expect(db.prepare(`SELECT status FROM rooms WHERE id = ?`).get(room.id).status).toBe('in_progress');

        // Duplicate create returns existing game cleanly
        const dup = await request(app).post('/api/games').set(auth(user1.token)).send({ room_id: room.id }).expect(200);
        expect(dup.body.id).toBe(first.body.id);
    });

    test('GET by-room, GET by-id, and GET events enforce auth/404 and parse JSON', async () => {
        const created = await request(app).post('/api/games').set(auth(user1.token)).send({
            room_id: room.id,
            game_state: { ...minimalGameState(), meta: { deep: { n: 42 } }, players: [{ ...minimalGameState().players[0], name: '日本語プレーヤー' }, minimalGameState().players[1]] },
        }).expect(200);
        const gameId = created.body.id;

        await request(app).get(`/api/games/by-room/${room.id}`).expect(401);
        await request(app).get(`/api/games/${gameId}`).expect(401);
        await request(app).get(`/api/games/${gameId}/events`).expect(401);
        await request(app).get('/api/games/nonexistent').set(auth(user1.token)).expect(404);
        const emptyRoom = createRoomFixture(db, user1.id, { inviteCode: 'EMPTY1' });
        await request(app).get(`/api/games/by-room/${emptyRoom.id}`).set(auth(user1.token)).expect(404);

        const byRoom = await request(app).get(`/api/games/by-room/${room.id}`).set(auth(user1.token)).expect(200);
        expect(byRoom.body.game_state.meta.deep.n).toBe(42);
        expect(byRoom.body.game_state.players[0].name).toBe('日本語プレーヤー');

        db.prepare(`INSERT INTO game_events (id, game_id, player_id, event_type, event_data) VALUES (?, ?, ?, ?, ?)`)
            .run('ev-buy', gameId, user1.id, 'buy', JSON.stringify({ property: 'prop-0', price: 60 }));
        const events = await request(app).get(`/api/games/${gameId}/events`).set(auth(user1.token)).expect(200);
        expect(events.body.some(e => e.event_type === 'game_started')).toBe(true);
        expect(events.body.find(e => e.event_type === 'buy').event_data).toEqual({ property: 'prop-0', price: 60 });
    });

    test('POST /actions validates payload, auth, room membership, turn order, 409 lock, and idempotency', async () => {
        const state = minimalGameState();
        state.players[0].diceRolled = true;
        const gameId = (await request(app).post('/api/games').set(auth(user1.token)).send({ room_id: room.id, game_state: state }).expect(200)).body.id;
        addRoomMemberFixture(db, room.id, user2.id, 'Bob');
        const outsider = createUserFixture(db);

        await request(app).post(`/api/games/${gameId}/actions`).send(actPayload('end_turn')).expect(401);
        await request(app).post('/api/games/nonexistent/actions').set(auth(user1.token)).send(actPayload('end_turn')).expect(404);
        await request(app).post(`/api/games/${gameId}/actions`).set(auth(outsider.token)).send(actPayload('end_turn')).expect(403);
        await request(app).post(`/api/games/${gameId}/actions`).set(auth(user2.token)).send(actPayload('end_turn')).expect(403);
        for (const bad of [{ type: 'end_turn', expectedVersion: 0 }, { actionId: 'x', expectedVersion: 0 }, { actionId: 'x', type: 'end_turn' }]) {
            await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(bad).expect(400);
        }

        // Apply + idempotent replay + 409 stale version
        const first = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(actPayload('end_turn', {}, 0, 'idem-1')).expect(200);
        expect(first.body.game.state_version).toBe(1);
        expect(first.body.game.game_state.currentPlayerIndex).toBe(1);
        const replay = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(actPayload('end_turn', {}, 0, 'idem-1')).expect(200);
        expect(replay.body.game.state_version).toBe(1);
        await request(app).post(`/api/games/${gameId}/actions`).set(auth(user2.token)).send(actPayload('end_turn', {}, 0)).expect(409);

        // Unrolled end_turn 400
        const unrolled = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user2.token)).send(actPayload('end_turn', {}, 1)).expect(400);
        expect(unrolled.body.error).toBe('Roll the dice before ending your turn.');
    });

    test('host pause/resume blocks normal actions and rejects non-hosts', async () => {
        const state = minimalGameState();
        state.players[0].diceRolled = true;
        const gameId = (await request(app).post('/api/games').set(auth(user1.token)).send({ room_id: room.id, game_state: state }).expect(200)).body.id;
        addRoomMemberFixture(db, room.id, user2.id, 'Bob');

        await request(app).post(`/api/games/${gameId}/actions`).set(auth(user2.token)).send(actPayload('host_pause_game')).expect(403);
        const paused = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(actPayload('host_pause_game', { reason: 'Break' })).expect(200);
        expect(paused.body.game.game_state.paused).toBe(true);
        await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(actPayload('end_turn', {}, 1)).expect(400);
        const resumed = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(actPayload('host_resume_game', {}, 1)).expect(200);
        expect(resumed.body.game.game_state.paused).toBe(false);
        expect(resumed.body.game.game_state.pauseHistory[0].reason).toBe('Break');
    });

    test('personal & corporate borrowing enforce fixed rate; chairman change & pooled vote work over HTTP', async () => {
        const user3 = createUserFixture(db);
        addRoomMemberFixture(db, room.id, user2.id, 'Bob');
        addRoomMemberFixture(db, room.id, user3.id, 'Carol');

        const state = minimalGameState();
        state.players.push({ userId: user3.id, name: 'Carol', cash: 1500, position: 0, bankrupt: false, inJail: false, properties: [], corporations: [], debts: [] });
        state.properties = MONOPOLY_PROPERTIES.map((p, i) => ({ ...p, id: `prop-${i}`, ownerId: null, ownerName: null, houses: 0 }));
        Object.assign(state.properties.find(p => p.id === 'prop-26'), { ownerId: user1.id, ownerName: 'Alice' });
        state.corporations = [governedCorp({
            chairmanId: user1.id, chairmanName: 'Alice', totalShares: 9,
            shareholders: [{ userId: user2.id, name: 'Bob', shares: 3 }, { userId: user3.id, name: 'Carol', shares: 3 }],
        })];
        const gameId = (await request(app).post('/api/games').set(auth(user1.token)).send({ room_id: room.id, game_state: state }).expect(200)).body.id;

        // Personal & corp borrowing ignore client interestRate
        const pDebt = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(actPayload('issue_debt', { amount: 100, interestRate: 99 }, 0)).expect(200);
        expect(pDebt.body.game.game_state.players[0].debts[0].interestRate).toBe(5);
        const cDebt = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token)).send(actPayload('issue_debt', { amount: 50, interestRate: 99, issuerType: 'corporation', corpId: 'corp-1' }, 1)).expect(200);
        expect(cDebt.body.game.game_state.corporations[0]).toMatchObject({ cash: 50, debts: [expect.objectContaining({ principal: 50, interestRate: 5 })] });

        // Non-majority cannot directly change chairman, but pooled shareholder vote succeeds
        await request(app).post(`/api/games/${gameId}/actions`).set(auth(user2.token)).send(actPayload('change_chairman', { corpId: 'corp-1', candidateUserId: user2.id }, 2)).expect(403);
        const propVote = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user2.token)).send(actPayload('propose_chairman_vote', { corpId: 'corp-1', candidateUserId: user2.id }, 2)).expect(200);
        const voteId = propVote.body.game.game_state.corporations[0].chairmanVotes[0].id;
        const supVote = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user3.token)).send(actPayload('support_chairman_vote', { corpId: 'corp-1', voteId }, 3)).expect(200);
        expect(supVote.body.game.game_state.corporations[0]).toMatchObject({ chairmanId: user2.id, chairmanName: 'Bob' });
    });

    test('client HTTP payloads strip chanceCards, communityChestCards, and gameLog while SQLite retains them', async () => {
        addRoomMemberFixture(db, room.id, user2.id, 'Bob');
        const created = await request(app).post('/api/games').set(auth(user1.token)).send({ room_id: room.id }).expect(200);
        const gameId = created.body.id;

        const assertStripped = gameState => {
            expect(gameState).not.toHaveProperty('chanceCards');
            expect(gameState).not.toHaveProperty('communityChestCards');
            expect(gameState).not.toHaveProperty('gameLog');
        };
        assertStripped(created.body.game_state);

        const byId = await request(app).get(`/api/games/${gameId}`).set(auth(user1.token)).expect(200);
        assertStripped(byId.body.game_state);

        const byRoom = await request(app).get(`/api/games/by-room/${room.id}`).set(auth(user1.token)).expect(200);
        assertStripped(byRoom.body.game_state);

        const rolled = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token))
            .send(actPayload('roll_dice', {}, 0, 'proj-roll-1')).expect(200);
        assertStripped(rolled.body.game.game_state);

        // Idempotent replay stays stripped too
        const replayed = await request(app).post(`/api/games/${gameId}/actions`).set(auth(user1.token))
            .send(actPayload('roll_dice', {}, 0, 'proj-roll-1')).expect(200);
        assertStripped(replayed.body.game.game_state);

        // SQLite retains the full authoritative state
        const raw = JSON.parse(db.prepare('SELECT game_state FROM games WHERE id = ?').get(gameId).game_state);
        expect(Array.isArray(raw.chanceCards) && raw.chanceCards.length).toBeGreaterThan(0);
        expect(Array.isArray(raw.communityChestCards) && raw.communityChestCards.length).toBeGreaterThan(0);
        expect(Array.isArray(raw.gameLog) && raw.gameLog.length).toBeGreaterThan(0);
    });
});
