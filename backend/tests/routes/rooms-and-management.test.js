'use strict';

// Rooms & game management: room CRUD, join/leave/status, invite/forgot-code
// emails (escaping & RBAC), rejoin requests, My games archiving, Manage players,
// seat links, agent key reissue, and host transfers.

process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';

const http = require('http');
const request = require('supertest');
const {
    addRoomMemberFixture,
    createAccountFixture,
    createRoomFixture,
    createUserFixture,
    resetTestDb,
} = require('../helpers/fixtures');

let app, db, agentSeats;
let user1, user2;
const originalUseSendApiKey = process.env.USESEND_API_KEY;

beforeAll(() => {
    ({ app } = require('../../server'));
    db = require('../../db');
    agentSeats = require('../../services/agentSeats');
});

beforeEach(() => {
    delete process.env.USESEND_API_KEY;
    resetTestDb(db);
    user1 = createUserFixture(db);
    user2 = createUserFixture(db);
});

afterAll(() => {
    if (originalUseSendApiKey) process.env.USESEND_API_KEY = originalUseSendApiKey;
    else delete process.env.USESEND_API_KEY;
});

const auth = token => ({ Authorization: `Bearer ${token}` });

async function setupManagedRoom() {
    const host = createAccountFixture(db, 'hosty');
    const room = (await request(app).post('/api/rooms').set(auth(host.token)).send({ name: 'Table', player_name: 'Host' }).expect(200)).body;
    const g = createUserFixture(db, { anonymous: true });
    await request(app).post(`/api/rooms/${room.id}/join`).set(auth(g.token)).send({ player_name: 'Gus' }).expect(200);
    const acct = createAccountFixture(db, 'annie');
    await request(app).post(`/api/rooms/${room.id}/join`).set(auth(acct.token)).send({ player_name: 'Annie' }).expect(200);
    const members = db.prepare(`SELECT * FROM room_members WHERE room_id = ?`).all(room.id);
    const memberOf = user => members.find(m => m.user_id === user.id);
    return { host, room, guest: { ...g, member: memberOf(g) }, acct: { ...acct, member: memberOf(acct) }, hostMember: memberOf(host) };
}

describe('Room CRUD, lookup, join, leave, and status', () => {
    test('POST /api/rooms creates waiting room with unique 6-char code and validates input/auth', async () => {
        await request(app).post('/api/rooms').send({ name: 'Unauth', player_name: 'Alice' }).expect(401);
        await request(app).post('/api/rooms').set(auth(user1.token)).send({ player_name: 'Alice' }).expect(400);
        await request(app).post('/api/rooms').set(auth(user1.token)).send({ name: 'No Player' }).expect(400);

        const r1 = await request(app).post('/api/rooms').set(auth(user1.token)).send({ name: 'My Room', player_name: 'Alice' }).expect(200);
        const r2 = await request(app).post('/api/rooms').set(auth(user2.token)).send({ name: 'Big Room', player_name: 'Bob', max_players: 8 }).expect(200);
        expect(r1.body).toMatchObject({ name: 'My Room', status: 'waiting', max_players: 4, invite_code: expect.stringMatching(/^[A-Z0-9]{6}$/) });
        expect(r1.body.room_members[0]).toMatchObject({ user_id: user1.id, player_name: 'Alice' });
        expect(r2.body.max_players).toBe(8);
        expect(r1.body.invite_code).not.toBe(r2.body.invite_code);
    });

    test('GET by-code, GET by-id, GET /mine, join, leave, and PATCH status enforce RBAC and validation', async () => {
        const room = createRoomFixture(db, user1.id, { inviteCode: 'ABCDEF', maxPlayers: 2 });
        const byCode = await request(app).get('/api/rooms/by-code/abcdef').expect(200);
        expect(byCode.body.id).toBe(room.id);
        await request(app).get('/api/rooms/by-code/ZZZZZZ').expect(404);

        await request(app).get(`/api/rooms/${room.id}`).expect(401);
        await request(app).get(`/api/rooms/${room.id}`).set(auth(user1.token)).expect(200);
        await request(app).get('/api/rooms/nonexistent').set(auth(user1.token)).expect(404);

        // Join: auth, default name, idempotent self-join, full, non-waiting, 404
        await request(app).post(`/api/rooms/${room.id}/join`).send({ player_name: 'Anon' }).expect(401);
        await request(app).post('/api/rooms/nonexistent/join').set(auth(user1.token)).send({ player_name: 'A' }).expect(404);
        await request(app).post(`/api/rooms/${room.id}/join`).set(auth(user1.token)).send({ player_name: 'Again' }).expect(200);
        await request(app).post(`/api/rooms/${room.id}/join`).set(auth(user2.token)).send({}).expect(200);
        expect(db.prepare(`SELECT player_name FROM room_members WHERE room_id = ? AND user_id = ?`).get(room.id, user2.id).player_name).toBe('Guest');
        const user3 = createUserFixture(db);
        await request(app).post(`/api/rooms/${room.id}/join`).set(auth(user3.token)).send({ player_name: 'Late' }).expect(400);

        // /mine scopes to member rooms
        await request(app).get('/api/rooms/mine').expect(401);
        expect((await request(app).get('/api/rooms/mine').set(auth(user3.token)).expect(200)).body).toEqual([]);
        expect((await request(app).get('/api/rooms/mine').set(auth(user1.token)).expect(200)).body.map(r => r.id)).toEqual([room.id]);

        // Leave: auth, removes member, no-op for non-member
        await request(app).delete(`/api/rooms/${room.id}/leave`).expect(401);
        await request(app).delete(`/api/rooms/${room.id}/leave`).set(auth(user2.token)).expect(200, { ok: true });
        expect(db.prepare(`SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?`).get(room.id, user2.id)).toBeUndefined();
        await request(app).delete(`/api/rooms/${room.id}/leave`).set(auth(user3.token)).expect(200);

        // PATCH status: host ok, non-host 403, invalid status 400, non-waiting join 400
        await request(app).patch(`/api/rooms/${room.id}/status`).send({ status: 'in_progress' }).expect(401);
        await request(app).patch(`/api/rooms/${room.id}/status`).set(auth(user2.token)).send({ status: 'in_progress' }).expect(403);
        await request(app).patch(`/api/rooms/${room.id}/status`).set(auth(user1.token)).send({ status: 'banana' }).expect(400);
        await request(app).patch(`/api/rooms/${room.id}/status`).set(auth(user1.token)).send({ status: 'in_progress' }).expect(200);
        await request(app).post(`/api/rooms/${room.id}/join`).set(auth(user2.token)).send({ player_name: 'Late' }).expect(400);
        await request(app).patch(`/api/rooms/${room.id}/status`).set(auth(user1.token)).send({ status: 'completed' }).expect(200);
    });
});

describe('POST /api/rooms/send-code email safety & RBAC', () => {
    let mailServer, sent;
    beforeAll(async () => {
        mailServer = http.createServer((req, res) => {
            let body = '';
            req.on('data', c => { body += c; });
            req.on('end', () => {
                sent.push(JSON.parse(body));
                res.setHeader('Content-Type', 'application/json');
                res.end('{"id":"test"}');
            });
        });
        await new Promise(resolve => mailServer.listen(0, '127.0.0.1', resolve));
    });
    afterAll(async () => {
        delete process.env.USESEND_API_KEY;
        delete process.env.USESEND_URL;
        await new Promise(resolve => mailServer.close(resolve));
    });
    beforeEach(() => {
        sent = [];
        process.env.USESEND_API_KEY = 'test-key';
        process.env.USESEND_URL = `http://127.0.0.1:${mailServer.address().port}/emails`;
    });

    test('escapes DB room names, ignores attacker payload, blocks guests/outsiders/bad codes, and handles forgot_code', async () => {
        createRoomFixture(db, user1.id, { inviteCode: 'INVIT1', name: '<b>Friday</b> "game"' });
        await request(app).post('/api/rooms/send-code').send({ email: 'f@t.com', inviteCode: 'INVIT1' }).expect(401);
        await request(app).post('/api/rooms/send-code').send({ action: 'forgot_code', email: '' }).expect(400);

        // Member invite uses DB name & ignores injected URL/html
        await request(app).post('/api/rooms/send-code').set(auth(user1.token))
            .send({ email: 'Friend@Test.com', inviteCode: 'invit1', roomName: 'http://evil.example', html: '<script>' }).expect(200);
        expect(sent).toHaveLength(1);
        expect(sent[0].to).toEqual(['friend@test.com']);
        expect(sent[0].html).toContain('<strong>INVIT1</strong>');
        expect(JSON.stringify(sent[0])).not.toContain('evil.example');

        // Guest, non-member, and unknown code send nothing
        const g = createUserFixture(db, { anonymous: true });
        createRoomFixture(db, g.id, { inviteCode: 'INVIT2' });
        await request(app).post('/api/rooms/send-code').set(auth(g.token)).send({ email: 'v@t.com', inviteCode: 'INVIT2' }).expect(403);
        await request(app).post('/api/rooms/send-code').set(auth(user2.token)).send({ email: 'v@t.com', inviteCode: 'INVIT1' }).expect(404);
        await request(app).post('/api/rooms/send-code').set(auth(user1.token)).send({ email: 'v@t.com', inviteCode: '<a href=x>' }).expect(404);
        expect(sent).toHaveLength(1);

        // forgot_code escapes XSS in room name
        createRoomFixture(db, user1.id, { inviteCode: 'FORGT2', name: '<img src=x onerror=alert(1)>' });
        await request(app).post('/api/rooms/send-code').send({ action: 'forgot_code', email: user1.email }).expect(200);
        expect(sent[1].html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(sent[1].html).not.toContain('<img');
    });
});

describe('rejoin requests', () => {
    const ask = (code, memberId) => request(app).post(`/api/rooms/by-code/${code}/rejoin-requests`).send(memberId ? { member_id: memberId } : {});
    const collect = asked => request(app).post(`/api/rooms/rejoin-requests/${asked.body.request_id}/collect`).send({ secret: asked.body.secret });
    const decide = (roomId, reqId, token, decision) => request(app).post(`/api/rooms/${roomId}/rejoin-requests/${reqId}/${decision}`).set(auth(token));
    const listFor = (roomId, token) => request(app).get(`/api/rooms/${roomId}/rejoin-requests`).set(auth(token));

    test('approval flow, secret check, single-collect, self-approve, host recovery, and unauthorized approver block', async () => {
        const guest = createUserFixture(db, { anonymous: true });
        const other = createUserFixture(db, { anonymous: true });
        const room = createRoomFixture(db, user1.id, { inviteCode: 'CLAIM1', status: 'in_progress', maxPlayers: 4 });
        const member = addRoomMemberFixture(db, room.id, guest.id, 'Bob');
        addRoomMemberFixture(db, room.id, other.id, 'Eve');

        const asked = await ask('claim1', member.id).expect(200);
        expect(asked.body.token).toBeUndefined();
        expect((await collect(asked)).body).toEqual({ status: 'pending' });
        expect((await listFor(room.id, other.token)).body).toEqual([]);
        await decide(room.id, asked.body.request_id, other.token, 'approve').expect(403);
        await request(app).post(`/api/rooms/rejoin-requests/${asked.body.request_id}/collect`).send({ secret: 'guess' }).expect(404);

        await decide(room.id, asked.body.request_id, user1.token, 'approve').expect(200);
        const approved = await collect(asked).expect(200);
        expect(approved.body.user.id).toBe(guest.id);
        expect((await collect(asked)).body).toEqual({ status: 'collected' });

        // Self-approve for device move & host seat recovery by another player
        const selfAsk = await ask('CLAIM1', member.id).expect(200);
        await decide(room.id, selfAsk.body.request_id, guest.token, 'approve').expect(200);
        expect((await collect(selfAsk)).body.status).toBe('approved');

        const anonHost = createUserFixture(db, { anonymous: true });
        const hRoom = createRoomFixture(db, anonHost.id, { inviteCode: 'CLAIM4', status: 'in_progress' });
        addRoomMemberFixture(db, hRoom.id, other.id, 'Eve');
        const hostAsk = await ask('CLAIM4', hRoom.room_members[0].id).expect(200);
        await decide(hRoom.id, hostAsk.body.request_id, other.token, 'approve').expect(200);
        expect((await collect(hostAsk)).body.user.id).toBe(anonHost.id);
    });

    test('denial, superseding, expiry, cancel, account-seat refusal, whole-room hotseat, and removed legacy claim routes', async () => {
        const g = createUserFixture(db, { anonymous: true });
        const room = createRoomFixture(db, user1.id, { inviteCode: 'CLAIM5', status: 'in_progress' });
        const member = addRoomMemberFixture(db, room.id, g.id, 'Bob');

        // Deny
        const dAsk = await ask('CLAIM5', member.id).expect(200);
        await decide(room.id, dAsk.body.request_id, user1.token, 'deny').expect(200);
        expect((await collect(dAsk)).body).toEqual({ status: 'denied' });

        // Supersede + expire + cancel
        const f1 = await ask('CLAIM5', member.id).expect(200);
        const f2 = await ask('CLAIM5', member.id).expect(200);
        expect((await collect(f1)).body).toEqual({ status: 'superseded' });
        expect((await listFor(room.id, user1.token)).body[0].otherRecentRequests).toBe(2);
        await request(app).post(`/api/rooms/rejoin-requests/${f2.body.request_id}/cancel`).send({ secret: f2.body.secret }).expect(200);
        expect((await collect(f2)).body).toEqual({ status: 'cancelled' });

        const expAsk = await ask('CLAIM5', member.id).expect(200);
        db.prepare(`UPDATE rejoin_requests SET expires_at = datetime('now', '-1 minute')`).run();
        await decide(room.id, expAsk.body.request_id, user1.token, 'approve').expect(404);
        expect((await collect(expAsk)).body).toEqual({ status: 'expired' });

        // Account seat refused, open room 400, bad member 404, whole-room hotseat vs online
        const accRes = await ask('CLAIM5', room.room_members[0].id).expect(403);
        expect(accRes.body.error).toMatch(/has an account/);
        createRoomFixture(db, user1.id, { inviteCode: 'OPEN01', maxPlayers: 4 });
        await ask('OPEN01', 'any').expect(400);
        await ask('CLAIM5', 'not-in-room').expect(404);

        const h1 = createUserFixture(db, { anonymous: true });
        const h2 = createUserFixture(db, { anonymous: true });
        const local = createRoomFixture(db, h1.id, { inviteCode: 'HSEAT1', maxPlayers: 2 });
        addRoomMemberFixture(db, local.id, h2.id, 'Bob');
        expect((await request(app).get('/api/rooms/by-code/HSEAT1')).body.whole_room_rejoin).toBe(true);
        const wAsk = await ask('HSEAT1').expect(200);
        await decide(local.id, wAsk.body.request_id, h2.token, 'approve').expect(403);
        await decide(local.id, wAsk.body.request_id, h1.token, 'approve').expect(200);
        expect((await collect(wAsk)).body.tokens.map(t => t.name).sort()).toEqual(['Bob', 'Host']);
        await ask('CLAIM5').expect(403);

        // Legacy claim routes removed
        await request(app).post('/api/rooms/by-code/HSEAT1/claim-member').send({ member_id: local.room_members[0].id }).expect(404);
        await request(app).post('/api/rooms/by-code/HSEAT1/claim-hotseat').send({}).expect(404);
    });
});

describe('My games archiving, Manage players, seat links, agent reissue, and host transfer', () => {
    test('per-user archiving, spectating host, Manage players view, and host-only 403 guards', async () => {
        const { host, room, guest: g, acct, hostMember } = await setupManagedRoom();
        await request(app).post(`/api/rooms/${room.id}/archive`).set(auth(g.token)).expect(200, { ok: true });
        expect((await request(app).get('/api/rooms/mine').set(auth(g.token)).expect(200)).body[0].archived).toBe(true);
        expect((await request(app).get('/api/rooms/mine').set(auth(host.token)).expect(200)).body[0]).toMatchObject({ archived: false, is_host: true });
        await request(app).delete(`/api/rooms/${room.id}/archive`).set(auth(g.token)).expect(200);
        await request(app).post(`/api/rooms/${room.id}/archive`).set(auth(user1.token)).expect(403);

        // Spectating host has null my_member_id
        await request(app).post('/api/rooms').set(auth(user1.token)).send({ name: 'Bots', spectate: true }).expect(200);
        expect((await request(app).get('/api/rooms/mine').set(auth(user1.token)).expect(200)).body[0]).toMatchObject({ is_host: true, my_member_id: null });

        // Manage players + host-only 403s
        const manage = await request(app).get(`/api/rooms/${room.id}/manage`).set(auth(host.token)).expect(200);
        expect(manage.body.members).toEqual([
            { id: hostMember.id, player_name: 'Host', user_id: host.id, is_agent: false, is_host: true, has_account: true, agent_seat_id: null },
            { id: g.member.id, player_name: 'Gus', user_id: g.id, is_agent: false, is_host: false, has_account: false, agent_seat_id: null },
            { id: acct.member.id, player_name: 'Annie', user_id: acct.id, is_agent: false, is_host: false, has_account: true, agent_seat_id: null },
        ]);
        await request(app).get(`/api/rooms/${room.id}/manage`).set(auth(g.token)).expect(403);
        await request(app).post(`/api/rooms/${room.id}/members/${acct.member.id}/link`).set(auth(g.token)).expect(403);
        await request(app).post(`/api/rooms/${room.id}/host-transfer`).set(auth(g.token)).send({ member_id: g.member.id }).expect(403);
        await request(app).delete(`/api/rooms/${room.id}/host-transfer`).set(auth(g.token)).expect(403);
    });

    test('seat links: hashed single-use guest link, replacement, expiry, account sign-in gate, and agent refusal', async () => {
        const { host, room, guest: g, acct } = await setupManagedRoom();
        const makeLink = async mid => new URL((await request(app).post(`/api/rooms/${room.id}/members/${mid}/link`).set(auth(host.token)).expect(200)).body.url).searchParams.get('seat');

        const first = await makeLink(g.member.id);
        expect(db.prepare(`SELECT COUNT(*) AS n FROM seat_links WHERE token_hash = ?`).get(first).n).toBe(0);
        const second = await makeLink(g.member.id);
        await request(app).post('/api/seat-links/redeem').send({ token: first }).expect(400);
        const redeemed = await request(app).post('/api/seat-links/redeem').send({ token: second }).expect(200);
        expect(redeemed.body.user.id).toBe(g.id);
        await request(app).post('/api/seat-links/redeem').send({ token: second }).expect(400);

        const expToken = await makeLink(g.member.id);
        db.prepare(`UPDATE seat_links SET expires_at = datetime('now', '-1 minute')`).run();
        await request(app).post('/api/seat-links/redeem').send({ token: expToken }).expect(400);
        await request(app).post('/api/seat-links/redeem').send({ token: 'x'.repeat(43) }).expect(400);

        // Account seat requires sign-in and stays reusable
        const accToken = await makeLink(acct.member.id);
        const prompt = await request(app).post('/api/seat-links/redeem').send({ token: accToken }).expect(200);
        expect(prompt.body).toEqual({ requires_sign_in: true, room: { id: room.id, name: 'Table' } });
        const signed = await request(app).post('/api/seat-links/redeem').set(auth(acct.token)).send({ token: accToken }).expect(200);
        expect(signed.body.room.id).toBe(room.id);

        // Agents use reissue, not seat links
        const { key } = agentSeats.createAgentSeat({ roomId: room.id, hostUserId: host.id, label: 'Robo' });
        const { seat } = agentSeats.claimAgentSeat({ key });
        const aMem = db.prepare(`SELECT id FROM room_members WHERE user_id = ?`).get(seat.user_id);
        await request(app).post(`/api/rooms/${room.id}/members/${aMem.id}/link`).set(auth(host.token)).expect(400);
    });

    test('agent key reissue swaps key in-game and blocks non-hosts / completed rooms', async () => {
        const { host, room, guest: g } = await setupManagedRoom();
        const { key: oldKey, seat: invite } = agentSeats.createAgentSeat({ roomId: room.id, hostUserId: host.id, label: 'Robo' });
        const { seat: joined } = agentSeats.claimAgentSeat({ key: oldKey });
        await request(app).post('/api/games').set(auth(host.token)).send({ room_id: room.id }).expect(200);

        const res = await request(app).post(`/api/rooms/${room.id}/agent-seats/${invite.id}/reissue`).set(auth(host.token)).expect(201);
        expect(res.body.prompt).toContain(res.body.key);
        expect(agentSeats.findSeatByKey(oldKey)).toBeNull();
        expect(agentSeats.claimAgentSeat({ key: res.body.key }).seat.user_id).toBe(joined.user_id);

        await request(app).post(`/api/rooms/${room.id}/agent-seats/${res.body.seat.id}/reissue`).set(auth(g.token)).expect(403);
        db.prepare(`UPDATE rooms SET status = 'completed' WHERE id = ?`).run(room.id);
        await request(app).post(`/api/rooms/${room.id}/agent-seats/${res.body.seat.id}/reissue`).set(auth(host.token)).expect(400);
    });

    test('host transfer (account gate, accept moves host rights, decline/cancel/replace, invalid targets) & leave-after-start block', async () => {
        const { host, room, guest: g, acct, hostMember } = await setupManagedRoom();
        // Invalid targets: self, agent, stranger
        await request(app).post(`/api/rooms/${room.id}/host-transfer`).set(auth(host.token)).send({ member_id: hostMember.id }).expect(400);
        await request(app).post(`/api/rooms/${room.id}/host-transfer`).set(auth(host.token)).send({ member_id: 'nope' }).expect(404);
        const { key } = agentSeats.createAgentSeat({ roomId: room.id, hostUserId: host.id, label: 'Robo' });
        const { seat } = agentSeats.claimAgentSeat({ key });
        const aMem = db.prepare(`SELECT id FROM room_members WHERE user_id = ?`).get(seat.user_id);
        await request(app).post(`/api/rooms/${room.id}/host-transfer`).set(auth(host.token)).send({ member_id: aMem.id }).expect(400);

        // Decline, cancel, replace
        const o1 = await request(app).post(`/api/rooms/${room.id}/host-transfer`).set(auth(host.token)).send({ member_id: acct.member.id }).expect(200);
        await request(app).post(`/api/host-transfers/${o1.body.host_transfer.id}/decline`).set(auth(acct.token)).expect(200);
        await request(app).post(`/api/host-transfers/${o1.body.host_transfer.id}/accept`).set(auth(acct.token)).expect(404);

        const o2 = await request(app).post(`/api/rooms/${room.id}/host-transfer`).set(auth(host.token)).send({ member_id: acct.member.id }).expect(200);
        await request(app).post(`/api/host-transfers/${o2.body.host_transfer.id}/accept`).set(auth(g.token)).expect(404);
        await request(app).delete(`/api/rooms/${room.id}/host-transfer`).set(auth(host.token)).expect(200);
        await request(app).post(`/api/host-transfers/${o2.body.host_transfer.id}/accept`).set(auth(acct.token)).expect(404);

        // Start game: leave refused, guest must upgrade to accept transfer, host rights follow rooms.host_id
        const game = (await request(app).post('/api/games').set(auth(host.token)).send({ room_id: room.id }).expect(200)).body;
        await request(app).delete(`/api/rooms/${room.id}/leave`).set(auth(g.token)).expect(400);

        const o3 = await request(app).post(`/api/rooms/${room.id}/host-transfer`).set(auth(host.token)).send({ member_id: g.member.id }).expect(200);
        const refused = await request(app).post(`/api/host-transfers/${o3.body.host_transfer.id}/accept`).set(auth(g.token)).expect(403);
        expect(refused.body.code).toBe('account_required');

        // Upgrade guest in DB to account and accept
        db.prepare(`UPDATE users SET username = 'gus', username_key = 'gus', is_anonymous = 0 WHERE id = ?`).run(g.id);
        const accepted = await request(app).post(`/api/host-transfers/${o3.body.host_transfer.id}/accept`).set(auth(g.token)).expect(200);
        expect(accepted.body.room.host_id).toBe(g.id);
        await request(app).post(`/api/games/${game.id}/actions`).set(auth(host.token)).send({ actionId: 'old', type: 'host_pause_game', payload: {}, expectedVersion: game.state_version }).expect(403);
        const paused = await request(app).post(`/api/games/${game.id}/actions`).set(auth(g.token)).send({ actionId: 'new', type: 'host_pause_game', payload: {}, expectedVersion: game.state_version }).expect(200);
        expect(paused.body.game.game_state.paused).toBe(true);
    });
});
