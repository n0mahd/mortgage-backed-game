// @ts-check
// Live screens & network resilience (AGENTS.md, "Live screens"):
// Socket.IO multi-browser sync, room isolation, spectator host, live My games &
// Manage players updates, cross-tab sign-in reload, double-click/idempotency
// guards, Cloudflare 502 retry backoff, and offline reconnect catchup.
const { test, expect } = require('@playwright/test');
const { BASE, BASE_API, apiJson, loginPage, playerState, confirmInApp } = require('./helpers');

const PASSWORD = 'correct horse battery';
const auth = token => ({ Authorization: `Bearer ${token}` });

function uniqueUsername(prefix) {
    return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 24);
}
const guest = req => apiJson(req, 'post', `${BASE_API}/auth/anonymous`);
async function account(req, prefix) {
    const username = uniqueUsername(prefix);
    const data = await apiJson(req, 'post', `${BASE_API}/auth/register`, { data: { username, password: PASSWORD } });
    return { ...data, username };
}
const createRoom = (req, token, name, playerName = 'Host') => apiJson(req, 'post', `${BASE_API}/rooms`, { headers: auth(token), data: { name, player_name: playerName, max_players: 4 } });
const joinRoom = (req, token, roomId, playerName) => apiJson(req, 'post', `${BASE_API}/rooms/${roomId}/join`, { headers: auth(token), data: { player_name: playerName } });

async function openLobby(browser, token, { fastTimers = false } = {}) {
    const context = await browser.newContext();
    if (fastTimers) {
        await context.addInitScript(() => {
            const orig = window.setInterval;
            window.setInterval = (fn, ms, ...args) => orig(fn, ms >= 10000 ? 150 : ms, ...args);
        });
    }
    const page = await context.newPage();
    await loginPage(page, token);
    await page.goto(`${BASE}/lobby.html`);
    await expect(page.locator('#active-rooms-list .loading .spinner')).toHaveCount(0);
    return { context, page };
}

async function setupSimpleGame(request, name = 'Live Sync') {
    const alice = await guest(request);
    const bob = await guest(request);
    const room = await createRoom(request, alice.token, name, 'Alice');
    await joinRoom(request, bob.token, room.id, 'Bob');
    const game = await apiJson(request, 'post', `${BASE_API}/games`, {
        headers: auth(alice.token),
        data: {
            room_id: room.id,
            game_state: {
                currentPlayerIndex: 0,
                players: [playerState(alice.user.id, 'Alice'), playerState(bob.user.id, 'Bob')],
                properties: [], corporations: [], lastDiceRoll: null, lastCardDrawn: null,
                settings: { passGoAmount: 200, startingCash: 1500 },
            },
        },
    });
    return { room, game, alice, bob };
}

async function mcpCall(request, name, args) {
    const res = await request.post(`${BASE_API}/mcp`, {
        headers: { Accept: 'application/json, text/event-stream' },
        data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
    expect(res.status()).toBe(200);
    const { result } = await res.json();
    return { isError: !!result.isError, body: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
}

test.describe('Live screens and resilience', () => {
    test('two-browser Socket.IO sync, concurrent room isolation, and spectator host watching agents', async ({ browser, request }) => {
        const g1 = await setupSimpleGame(request, 'Room One');
        const g2 = await setupSimpleGame(request, 'Room Two');

        const ctx1 = await browser.newContext();
        const p1 = await ctx1.newPage();
        await loginPage(p1, g1.alice.token);
        await p1.goto(`${BASE}/game.html?room=${g1.room.id}`);
        await expect(p1.locator('[data-game-action="roll-dice"]')).toBeVisible();

        const p1Mirror = await ctx1.newPage();
        await p1Mirror.goto(`${BASE}/game.html?room=${g1.room.id}`);
        await expect(p1Mirror.locator('[data-game-action="roll-dice"]')).toBeVisible();

        const ctx2 = await browser.newContext();
        const p2 = await ctx2.newPage();
        await loginPage(p2, g2.alice.token);
        await p2.goto(`${BASE}/game.html?room=${g2.room.id}`);
        await expect(p2.locator('[data-game-action="roll-dice"]')).toBeVisible();

        // Roll in Room One: mirror updates live, Room Two stays untouched
        await p1.evaluate(() => { window.__E2E_NEXT_DICE = [1, 2]; });
        await p1.locator('[data-game-action="roll-dice"]').click();
        await expect(p1Mirror.locator('#gameContent .turn-ticket .dice-pair')).toHaveAttribute('aria-label', /^Rolled/, { timeout: 5000 });
        await expect(p2.locator('[data-game-action="roll-dice"]')).toBeVisible();
        await expect(p2.locator('#gameContent .turn-ticket .dice-pair')).not.toHaveAttribute('aria-label', /^Rolled/);
        await ctx1.close();
        await ctx2.close();

        // Spectator host runs agents-only room and watches MCP rolls live
        const host = await guest(request);
        const sCtx = await browser.newContext();
        const sPage = await sCtx.newPage();
        await loginPage(sPage, host.token);
        await sPage.goto(`${BASE}/lobby.html`);
        await sPage.locator('#show-create-room-btn').click();
        await sPage.locator('#room-name').fill('Agents Only');
        await sPage.locator('#host-spectate').check();
        await sPage.locator('#create-room-btn').click();
        await sPage.waitForURL(/waiting\.html\?room=/);
        const roomId = new URL(sPage.url()).searchParams.get('room');

        const keys = [];
        for (const label of ['Claude A', 'Claude B']) {
            const inv = await apiJson(request, 'post', `${BASE_API}/rooms/${roomId}/agent-seats`, { headers: auth(host.token), data: { label } });
            expect((await mcpCall(request, 'join_game', { agent_key: inv.key })).isError).toBe(false);
            keys.push(inv.key);
        }
        await expect(sPage.locator('#start-game-btn')).toHaveText('Start game · 2 players');
        await sPage.locator('#start-game-btn').click();
        await sPage.waitForURL(/game\.html\?room=/);
        await expect(sPage.locator('[data-game-action="roll-dice"]')).toHaveCount(0);
        await expect(sPage.locator('.nav-tab[data-section="market"]')).toBeHidden();
        const rolls = await Promise.all(keys.map(k => mcpCall(request, 'take_action', { agent_key: k, type: 'roll_dice' })));
        expect(rolls.filter(r => !r.isError)).toHaveLength(1);
        await expect(sPage.locator('#full-game-log')).toContainText(/Claude [AB] rolled/);
        await sCtx.close();
    });

    test('My games & Manage players stay live across devices (archive poll, status, joins, offers)', async ({ browser, request }) => {
        const host = await account(request, 'lv');
        const dana = await account(request, 'dn');
        const room = await createRoom(request, host.token, 'Live Table');
        const phone = await openLobby(browser, host.token, { fastTimers: true });
        const laptop = await openLobby(browser, host.token);

        // Per-user archive syncs via poll + visibilitychange
        await laptop.page.locator(`[data-room-archive="${room.id}"]`).click();
        await expect(phone.page.locator('#archived-rooms-list')).toContainText('Live Table', { timeout: 5000 });
        await laptop.page.locator(`[data-room-unarchive="${room.id}"]`).click();
        await phone.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await expect(phone.page.locator('#active-rooms-list')).toContainText('Live Table', { timeout: 5000 });

        // Manage players follows join, leave, and host transfer decline live
        await laptop.page.locator(`[data-room-manage="${room.id}"]`).click();
        const list = laptop.page.locator('#manage-player-list');
        const joined = await joinRoom(request, dana.token, room.id, 'Dana');
        const danaMember = joined.room_members.find(m => m.user_id === dana.user.id);
        await expect(list.locator('.manage-player-row', { hasText: 'Dana' })).toBeVisible({ timeout: 5000 });

        await apiJson(request, 'post', `${BASE_API}/rooms/${room.id}/host-transfer`, { headers: auth(host.token), data: { member_id: danaMember.id } });
        await expect(laptop.page.locator('#manage-transfer')).toContainText('Host offer sent to Dana', { timeout: 5000 });
        const danas = await openLobby(browser, dana.token);
        await danas.page.locator('.host-offer', { hasText: 'Live Table' }).getByRole('button', { name: 'Decline' }).click();
        await expect(laptop.page.locator('#manage-transfer')).toBeHidden({ timeout: 5000 });

        // Game start & end update Dana's lobby status card live
        const card = danas.page.locator(`.room-card[data-room-id="${room.id}"]`);
        await expect(card.locator('.room-status')).toHaveText('Waiting');
        const game = await apiJson(request, 'post', `${BASE_API}/games`, { headers: auth(host.token), data: { room_id: room.id } });
        await expect(card.locator('.room-status')).toHaveText('In Progress', { timeout: 5000 });
        await apiJson(request, 'post', `${BASE_API}/games/${game.id}/actions`, {
            headers: auth(host.token),
            data: { actionId: `end-${Date.now()}`, type: 'host_end_game', payload: {}, expectedVersion: game.state_version },
        });
        await expect(card.locator('.room-status')).toHaveText('Completed', { timeout: 5000 });

        await phone.context.close();
        await laptop.context.close();
        await danas.context.close();
    });

    test('signing in as another user in another tab reloads Lobby, Waiting, and Game pages', async ({ browser, request }) => {
        const host = await account(request, 'sw');
        const bob = await guest(request);
        const room = await createRoom(request, host.token, 'Tab Switch Room', 'Hosty');
        await joinRoom(request, bob.token, room.id, 'Bob');
        await createRoom(request, bob.token, 'Bobs Room', 'Bob');
        const gameRoom = await createRoom(request, host.token, 'Started Switch', 'Hosty');
        await joinRoom(request, bob.token, gameRoom.id, 'Bob');
        await apiJson(request, 'post', `${BASE_API}/games`, { headers: auth(host.token), data: { room_id: gameRoom.id } });

        const ctx = await browser.newContext();
        const lobbyPage = await ctx.newPage();
        await loginPage(lobbyPage, bob.token);
        await lobbyPage.goto(`${BASE}/lobby.html`);
        await expect(lobbyPage.locator('#active-rooms-list')).toContainText('Bobs Room');

        const waitPage = await ctx.newPage();
        await waitPage.goto(`${BASE}/waiting.html?room=${room.id}`);
        await expect(waitPage.locator('#host-controls')).toBeHidden();

        const gamePage = await ctx.newPage();
        await gamePage.goto(`${BASE}/game.html?room=${gameRoom.id}`);
        await expect(gamePage.locator('#user-email')).toHaveText('Bob');

        // Sign in as host in a fourth tab -> all three tabs reload as host
        const authTab = await ctx.newPage();
        await authTab.goto(`${BASE}/auth.html`);
        await authTab.fill('#login-input', host.username);
        await authTab.fill('#password-input', PASSWORD);
        await authTab.click('#signin-btn');
        await authTab.waitForURL(/lobby\.html/);

        await expect(lobbyPage.locator('#account-name')).toHaveText(host.username, { timeout: 5000 });
        await expect(waitPage.locator('#host-controls')).toBeVisible({ timeout: 5000 });
        await expect(gamePage.locator('#user-email')).toHaveText('Hosty', { timeout: 5000 });
        await ctx.close();
    });

    test('resilience: duplicate click guard, Cloudflare 502 retry & outage toast, and offline catchup', async ({ browser, request }) => {
        const CLOUDFLARE_502 = '<!DOCTYPE html><title>Bad gateway | Cloudflare</title>';
        const { room, game, alice, bob } = await setupSimpleGame(request, 'Resilience Room');

        // Accelerate retry backoff timers inside the browser so outage tests run in <1s instead of 30s
        const ctx = await browser.newContext();
        await ctx.addInitScript(() => {
            const orig = window.setTimeout;
            window.setTimeout = (fn, ms, ...args) => orig(fn, ms >= 500 ? 40 : ms, ...args);
        });
        const page = await ctx.newPage();
        const dialogs = [];
        page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
        await loginPage(page, alice.token);
        await page.goto(`${BASE}/game.html?room=${room.id}`);
        const rollBtn = page.locator('#game.section.active button[data-game-action="roll-dice"]').first();
        await expect(rollBtn).toBeVisible();

        // 1) Duplicate click while in flight sends only 1 request, and survives 2 transient 502s
        let calls = 0;
        await page.route('**/api/games/*/actions', async route => {
            calls += 1;
            if (calls <= 2) return route.fulfill({ status: 502, contentType: 'text/html', body: CLOUDFLARE_502 });
            await route.continue();
        });
        await page.evaluate(() => { window.__E2E_NEXT_DICE = [1, 3]; }); // Income tax -> ready to End Turn
        await rollBtn.dispatchEvent('click');
        await rollBtn.dispatchEvent('click');
        await expect(page.locator('#gameContent .turn-ticket .dice-pair')).toHaveAttribute('aria-label', /^Rolled/, { timeout: 5000 });
        expect(calls).toBe(3); // 2 failed retries + 1 success for the single action

        // 2) Permanent 502 outage shows clean toast without raw HTML
        await page.unroute('**/api/games/*/actions');
        await page.route('**/api/games/*/actions', route => route.fulfill({ status: 502, contentType: 'text/html', body: CLOUDFLARE_502 }));
        await page.locator('[data-game-action="end-turn"]').click();
        const toast = page.locator('.toast-error', { hasText: "Couldn't reach the game" });
        await expect(toast).toBeVisible({ timeout: 5000 });
        await expect(toast).not.toContainText('<');
        await page.unroute('**/api/games/*/actions');
        expect(dialogs).toEqual([]);

        // 3) Offline Bob catches up automatically on reconnect & foreground visibilitychange
        const bobCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
        const bobPage = await bobCtx.newPage();
        await loginPage(bobPage, bob.token);
        await bobPage.goto(`${BASE}/game.html?room=${room.id}`);
        await expect(bobPage.locator('.game-header')).toBeVisible();

        await bobCtx.setOffline(true);
        const latest = await apiJson(request, 'get', `${BASE_API}/games/${game.id}`, { headers: auth(alice.token) });
        await apiJson(request, 'post', `${BASE_API}/games/${game.id}/actions`, {
            headers: auth(alice.token),
            data: { actionId: `end-${Date.now()}`, type: 'end_turn', payload: {}, expectedVersion: latest.state_version },
        });
        await bobCtx.setOffline(false);
        await bobPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await expect(bobPage.locator('#gameContent [data-game-action="roll-dice"]')).toBeEnabled({ timeout: 8000 });

        await ctx.close();
        await bobCtx.close();
    });
});
