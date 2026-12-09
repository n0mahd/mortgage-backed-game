'use strict';

// Auth & password accounts: OTP send/verify, anonymous guest sessions, /auth/me,
// signout, device transfer codes, username/password register (real N=16384 scrypt),
// guest upgrade, login, rate limit, and password/username changes.

process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createAccountFixture, createOtpFixture, createUserFixture, resetTestDb } = require('../helpers/fixtures');

let app, db;

beforeAll(() => {
    ({ app } = require('../../server'));
    db = require('../../db');
});

beforeEach(() => resetTestDb(db));

const auth = token => ({ Authorization: `Bearer ${token}` });

describe('OTP, guest sessions, /auth/me, signout, and device transfer', () => {
    test('send-otp validates, normalizes, replaces previous codes, and stores SQLite expiry', async () => {
        for (const bad of [{}, { email: 'notanemail' }, { email: 12345 }]) {
            await request(app).post('/api/auth/send-otp').send(bad).expect(400);
        }
        await request(app).post('/api/auth/send-otp').send({ email: '  Trim@Test.COM  ' }).expect(200, { ok: true });
        await request(app).post('/api/auth/send-otp').send({ email: 'TRIM@test.com' }).expect(200);
        const rows = db.prepare(`SELECT * FROM otps WHERE email = ?`).all('trim@test.com');
        expect(rows).toHaveLength(1);
        expect(rows[0].code).toMatch(/^\d{6}$/);
        expect(rows[0].expires_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
        expect(new Date(rows[0].expires_at).getTime() - Date.now()).toBeGreaterThan(9 * 60 * 1000);
    });

    test('verify-otp issues JWT for new/existing users, marks used, and rejects bad/expired/used codes', async () => {
        createOtpFixture(db, 'valid@example.com', '123456');
        const res = await request(app).post('/api/auth/verify-otp').send({ email: '  Valid@Example.COM  ', token: '123456' }).expect(200);
        expect(res.body.user).toEqual({ id: expect.any(String), email: 'valid@example.com', username: null, is_anonymous: false, has_password: false });
        expect(jwt.verify(res.body.token, 'test-secret').sub).toBe(res.body.user.id);
        expect(db.prepare(`SELECT used FROM otps WHERE email = ?`).get('valid@example.com').used).toBe(1);

        // Existing user reuses id
        createOtpFixture(db, 'valid@example.com', '654321');
        const again = await request(app).post('/api/auth/verify-otp').send({ email: 'valid@example.com', token: '654321' }).expect(200);
        expect(again.body.user.id).toBe(res.body.user.id);

        // Rejections: wrong, expired, already used, missing/non-string
        createOtpFixture(db, 'bad@example.com', '111111');
        createOtpFixture(db, 'exp@example.com', '222222', { expiredMinutesAgo: 15 });
        createOtpFixture(db, 'used@example.com', '333333', { used: 1 });
        for (const body of [
            { email: 'bad@example.com', token: '999999' },
            { email: 'exp@example.com', token: '222222' },
            { email: 'used@example.com', token: '333333' },
            { token: '123456' }, { email: 'a@b.com' }, { email: 123, token: '123456' },
        ]) {
            await request(app).post('/api/auth/verify-otp').send(body).expect(400);
        }
    });

    test('anonymous sessions, /auth/me auth checks, and signout', async () => {
        const a1 = await request(app).post('/api/auth/anonymous').expect(200);
        const a2 = await request(app).post('/api/auth/anonymous').expect(200);
        expect(a1.body.user.id).not.toBe(a2.body.user.id);
        expect(a1.body.user).toMatchObject({ email: null, is_anonymous: true, has_password: false });
        expect(() => jwt.verify(a1.body.token, 'test-secret')).not.toThrow();

        const me = await request(app).get('/api/auth/me').set(auth(a1.body.token)).expect(200);
        expect(me.body).toEqual(a1.body.user);
        await request(app).get('/api/auth/me').expect(401);
        await request(app).get('/api/auth/me').set(auth('notajwt')).expect(401);
        await request(app).get('/api/auth/me').set(auth(jwt.sign({ sub: a1.body.user.id }, 'test-secret', { expiresIn: '-1s' }))).expect(401);

        await request(app).post('/api/auth/signout').expect(401);
        await request(app).post('/api/auth/signout').set(auth(a1.body.token)).expect(200, { ok: true });
    });

    test('device transfer codes are hashed, single-use, superseded on reissue, and expire', async () => {
        await request(app).post('/api/auth/transfer-code').expect(401);
        const user = createUserFixture(db, { email: 'lee@example.com' });
        const first = await request(app).post('/api/auth/transfer-code').set(auth(user.token)).expect(200);
        expect(first.body.code).toMatch(/^[A-Z2-9]{8}$/);
        const stored = db.prepare(`SELECT code_hash FROM device_transfer_codes`).all();
        expect(stored).toHaveLength(1);
        expect(stored[0].code_hash).not.toContain(first.body.code);

        // Issuing a second code invalidates the first
        const second = await request(app).post('/api/auth/transfer-code').set(auth(user.token)).expect(200);
        await request(app).post('/api/auth/redeem-transfer').send({ code: first.body.code }).expect(400);

        // Case/separator tolerant redeem, same user shape, single-use
        const typed = `${second.body.code.slice(0, 4).toLowerCase()}-${second.body.code.slice(4)}`;
        const redeemed = await request(app).post('/api/auth/redeem-transfer').send({ code: typed }).expect(200);
        expect(redeemed.body.user).toEqual({ id: user.id, email: 'lee@example.com', username: null, is_anonymous: false, has_password: false });
        const replay = await request(app).post('/api/auth/redeem-transfer').send({ code: second.body.code }).expect(400);
        expect(replay.body.token).toBeUndefined();

        // Expired code refused
        const third = await request(app).post('/api/auth/transfer-code').set(auth(user.token)).expect(200);
        db.prepare(`UPDATE device_transfer_codes SET expires_at = datetime('now', '-1 minute')`).run();
        const exp = await request(app).post('/api/auth/redeem-transfer').send({ code: third.body.code }).expect(400);
        expect(exp.body.error).toMatch(/expired/);
    });
});

describe('username/password accounts', () => {
    test('register stores real N=16384 scrypt hash, logs in case-insensitively, and rejects duplicates/bad input', async () => {
        const reg = await request(app).post('/api/auth/register').send({ username: 'Alice_1', password: 'correct horse' }).expect(200);
        expect(reg.body.user).toEqual({ id: expect.any(String), email: null, username: 'Alice_1', is_anonymous: false, has_password: true });
        const row = db.prepare(`SELECT password_hash, username_key FROM users WHERE id = ?`).get(reg.body.user.id);
        expect(row.password_hash).toMatch(/^scrypt\$16384\$8\$1\$[^$]+\$[^$]+$/);
        expect(row.password_hash).not.toContain('correct');
        expect(row.username_key).toBe('alice_1');

        const login = await request(app).post('/api/auth/login').send({ login: 'alice_1', password: 'correct horse' }).expect(200);
        expect(login.body.user.id).toBe(reg.body.user.id);

        const taken = await request(app).post('/api/auth/register').send({ username: 'ALICE_1', password: 'password456' }).expect(409);
        expect(taken.body.error).toBe('That username is already taken. Pick another.');

        // Signed-in non-guest cannot re-register; invalid inputs 400
        await request(app).post('/api/auth/register').set(auth(reg.body.token)).send({ username: 'dave', password: 'password123' }).expect(400);
        for (const bad of [
            { username: 'ab', password: 'password123' }, { username: 'has space', password: 'password123' },
            { username: 'x'.repeat(25), password: 'password123' }, { username: 'okname', password: 'short' },
            { username: 'okname', password: 'x'.repeat(201) },
        ]) {
            await request(app).post('/api/auth/register').send(bad).expect(400);
        }
    });

    test('guest upgrades in place keeping their seat', async () => {
        const g = await request(app).post('/api/auth/anonymous').expect(200);
        const room = await request(app).post('/api/rooms').set(auth(g.body.token)).send({ name: 'R', player_name: 'Gus' }).expect(200);
        const up = await request(app).post('/api/auth/register').set(auth(g.body.token)).send({ username: 'gus', password: 'password123' }).expect(200);
        expect(up.body.user).toMatchObject({ id: g.body.user.id, is_anonymous: false, username: 'gus' });
        const mine = await request(app).get('/api/rooms/mine').set(auth(up.body.token)).expect(200);
        expect(mine.body[0].my_member_id).toBe(room.body.room_members[0].id);
    });

    test('login uses one 401 message for unknown/wrong password, supports email login, and rate-limits 10 tries', async () => {
        createAccountFixture(db, 'erin');
        const wrong = await request(app).post('/api/auth/login').send({ login: 'erin', password: 'nope-nope' }).expect(401);
        const unknown = await request(app).post('/api/auth/login').send({ login: 'nobody', password: 'password123' }).expect(401);
        expect(wrong.body.error).toBe('Wrong username or password. Check both and try again.');
        expect(unknown.body.error).toBe('Wrong username or password. Check both and try again.');

        // Email account with & without password
        const noPw = createUserFixture(db, { email: 'gina@example.com' });
        await request(app).post('/api/auth/login').send({ login: 'gina@example.com', password: '' }).expect(401);
        await request(app).post('/api/auth/password').set(auth(noPw.token)).send({ password: 'password123' }).expect(200);
        const emailLogin = await request(app).post('/api/auth/login').send({ login: 'Gina@Example.com', password: 'password123' }).expect(200);
        expect(emailLogin.body.user.id).toBe(noPw.id);

        // 10-try login brute-force cap per IP+login (uses fast-hash account so 10 tries stay fast)
        createAccountFixture(db, 'limited');
        for (let i = 0; i < 10; i++) {
            await request(app).post('/api/auth/login').send({ login: 'limited', password: 'wrong-password' }).expect(401);
        }
        await request(app).post('/api/auth/login').send({ login: 'limited', password: 'wrong-password' }).expect(429);
        await request(app).post('/api/auth/login').send({ login: 'erin', password: 'wrong-password' }).expect(401);
    });

    test('POST /api/auth/password requires auth, current password, free username, and guest username', async () => {
        await request(app).post('/api/auth/password').send({ password: 'password123' }).expect(401);
        createAccountFixture(db, 'ivy');
        const hank = createAccountFixture(db, 'hank');
        await request(app).post('/api/auth/password').set(auth(hank.token)).send({ password: 'newpassword1' }).expect(400);
        await request(app).post('/api/auth/password').set(auth(hank.token)).send({ password: 'newpassword1', current_password: 'wrong-one' }).expect(400);
        await request(app).post('/api/auth/password').set(auth(hank.token)).send({ username: 'IVY', password: 'password123', current_password: 'password123' }).expect(409);

        const changed = await request(app).post('/api/auth/password').set(auth(hank.token)).send({ username: 'hank2', password: 'newpassword1', current_password: 'password123' }).expect(200);
        expect(changed.body.user.username).toBe('hank2');
        await request(app).post('/api/auth/login').send({ login: 'hank2', password: 'password123' }).expect(401);
        await request(app).post('/api/auth/login').send({ login: 'hank2', password: 'newpassword1' }).expect(200);

        const g = await request(app).post('/api/auth/anonymous').expect(200);
        await request(app).post('/api/auth/password').set(auth(g.body.token)).send({ password: 'password123' }).expect(400);
        const gUp = await request(app).post('/api/auth/password').set(auth(g.body.token)).send({ username: 'kim', password: 'password123' }).expect(200);
        expect(gUp.body.user).toMatchObject({ id: g.body.user.id, username: 'kim', is_anonymous: false });
    });
});
