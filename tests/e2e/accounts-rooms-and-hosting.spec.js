// @ts-check
// Accounts, rooms, waiting room, rejoin requests, hosting tools (seat links,
// host transfer, agent invites), hotseat session isolation, and turn alerts smoke.
const { test, expect } = require('@playwright/test');
const { BASE, BASE_API, apiJson, loginPage, confirmInApp } = require('./helpers');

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
const whoAmI = page => page.evaluate(async () => (await apiFetch('/auth/me')).id);

async function mcpCall(request, name, args) {
    const res = await request.post(`${BASE_API}/mcp`, {
        headers: { Accept: 'application/json, text/event-stream' },
        data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
    expect(res.status()).toBe(200);
    const { result } = await res.json();
    return { isError: !!result.isError, body: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
}

test.describe('Accounts, rooms, and hosting', () => {
    test('landing, password registration, logout/login, ?next= open-redirect guard, and guest upgrade', async ({ page, request }) => {
        // Landing smoke
        await page.goto(`${BASE}/index.html`);
        await expect(page.locator('#resume-code')).toBeVisible();

        // Register with mismatch check -> logout -> bad password -> valid sign-in
        const username = uniqueUsername('pw');
        await page.goto(`${BASE}/auth.html?mode=register`);
        await page.fill('#register-username', username);
        await page.fill('#register-password', PASSWORD);
        await page.fill('#register-confirm', 'mismatch');
        await page.click('#register-btn');
        await expect(page.locator('#register-error')).toContainText("don't match");

        await page.fill('#register-confirm', PASSWORD);
        await page.click('#register-btn');
        await page.waitForURL(/lobby\.html/);
        await expect(page.locator('#account-name')).toHaveText(username);
        await expect(page.locator('#guest-banner')).toBeHidden();

        await page.click('#logout-btn');
        await page.waitForURL(/index\.html|\/$/);
        expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBeFalsy();

        // ?next= blocks off-site redirect and honours same-site redirect
        await page.goto(`${BASE}/auth.html?next=${encodeURIComponent('//example.com/x')}`);
        await page.fill('#login-input', username);
        await page.fill('#password-input', 'wrong password');
        await page.click('#signin-btn');
        await expect(page.locator('#signin-error')).toContainText('Wrong username or password');
        await page.fill('#password-input', PASSWORD);
        await page.click('#signin-btn');
        await page.waitForURL(/lobby\.html/);

        await page.evaluate(() => localStorage.removeItem('auth_token'));
        await page.goto(`${BASE}/auth.html?next=${encodeURIComponent('hotseat.html')}`);
        await page.fill('#login-input', username);
        await page.fill('#password-input', PASSWORD);
        await page.click('#signin-btn');
        await page.waitForURL(/hotseat\.html/);
        await page.waitForLoadState('networkidle');

        // Guest upgrades in place keeping their existing room
        const g = await guest(request);
        const room = await createRoom(request, g.token, 'Guest Upgrade Room');
        await page.goto(`${BASE}/index.html`);
        await loginPage(page, g.token);
        await page.goto(`${BASE}/lobby.html`);
        await expect(page.locator('#guest-banner')).toBeVisible();
        await page.locator('#guest-banner').getByRole('link', { name: 'Create an account' }).click();
        await page.waitForURL(/auth\.html\?mode=register/);
        await expect(page.locator('#register-keeps-games')).toHaveText('Your guest games move to this account.');
        const upName = uniqueUsername('up');
        await page.fill('#register-username', upName);
        await page.fill('#register-password', PASSWORD);
        await page.fill('#register-confirm', PASSWORD);
        await page.click('#register-btn');
        await page.waitForURL(/lobby\.html/);
        await expect(page.locator(`#active-rooms-list [data-room-id="${room.id}"]`)).toContainText('Guest Upgrade Room');
        expect(await whoAmI(page)).toBe(g.user.id);
    });

    test('bad room code error, room-code rejoin approval, and declined rejoin grants nothing', async ({ page, browser, request }) => {
        await page.goto(`${BASE}/waiting.html?code=BAD999`);
        await page.fill('#guest-player-name', 'Lost');
        await page.click('#guest-join-btn');
        await expect(page.locator('#guest-join-error')).toContainText(/Game not found|Room not found|Could not join/i);
        expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBeNull();

        // Start a 2-player game and test decline then approve rejoin
        const host = await guest(request);
        const p2 = await guest(request);
        const room = await createRoom(request, host.token, 'Rejoin Room', 'Resume Host');
        await joinRoom(request, p2.token, room.id, 'Resume Guest');
        await apiJson(request, 'post', `${BASE_API}/games`, { headers: auth(host.token), data: { room_id: room.id } });

        const hostCtx = await browser.newContext();
        const hostPage = await hostCtx.newPage();
        await loginPage(hostPage, host.token);
        await hostPage.goto(`${BASE}/game.html?room=${room.id}`);
        await expect(hostPage.locator('#gameContent')).toContainText('Current Turn', { timeout: 10000 });

        await page.addInitScript(() => {
            const origInterval = window.setInterval;
            window.setInterval = (fn, ms, ...args) => origInterval(fn, ms >= 1000 ? 150 : ms, ...args);
            const origTimeout = window.setTimeout;
            window.setTimeout = (fn, ms, ...args) => origTimeout(fn, ms >= 1000 ? 150 : ms, ...args);
        });
        await page.goto(`${BASE}/waiting.html?code=${room.invite_code}`);
        await page.getByRole('button', { name: 'Resume Guest' }).click();
        const prompt = hostPage.locator('#rejoinPromptModal');
        await expect(prompt).toBeVisible({ timeout: 5000 });
        await prompt.getByRole('button', { name: 'Decline' }).click();
        await expect(page.locator('#hotseat-resume-options')).toContainText('Request declined', { timeout: 5000 });
        expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBeNull();

        // Ask again and approve -> enters game as Resume Guest
        await page.getByRole('button', { name: 'Back' }).click();
        await page.getByRole('button', { name: 'Resume Guest' }).click();
        await expect(prompt).toBeVisible({ timeout: 5000 });
        await prompt.getByRole('button', { name: 'Approve' }).click();
        await page.waitForURL(new RegExp(`game\\.html\\?room=${room.id}`), { timeout: 10000 });
        expect(await whoAmI(page)).toBe(p2.user.id);
        await hostCtx.close();
    });

    test('hosting tools: seat links (guest single-use & account gate), host transfer, and agent invites', async ({ page, browser, request }) => {
        const host = await guest(request);
        const bob = await guest(request);
        const carol = await account(request, 'cr');
        const room = await createRoom(request, host.token, 'Hosting Room');
        await joinRoom(request, bob.token, room.id, 'Bob');
        await joinRoom(request, carol.token, room.id, 'Carol');

        // Waiting room agent invite: create, MCP join, rename, revoke
        await loginPage(page, host.token);
        await page.goto(`${BASE}/waiting.html?room=${room.id}`);
        await page.fill('#agent-invite-name', 'Claude A');
        await page.click('#agent-invite-create-btn');
        await expect(page.locator('#agent-invite-prompt')).toHaveValue(/mbagent_/);
        const promptText = await page.locator('#agent-invite-prompt').inputValue();
        const key = (promptText.match(/mbagent_[A-Za-z0-9_-]+/) || [])[0];
        expect(key).toBeTruthy();
        await page.click('#agent-invite-close-btn');
        expect((await mcpCall(request, 'join_game', { agent_key: key, player_name: 'Robo' })).isError).toBe(false);
        await expect(page.locator('#players-list')).toContainText('Claude A');
        await page.locator('[data-agent-seat-rename]').click();
        await confirmInApp(page, { value: 'Claude B' });
        await expect(page.locator('#players-list')).toContainText('Claude B');
        await page.locator('[data-agent-seat-revoke]').click();
        await confirmInApp(page);
        await expect(page.locator('#players-list')).not.toContainText('Claude B');

        // Manage players: guest single-use seat link & account seat link & host transfer
        await page.locator('[data-manage-room-link]').click();
        await page.waitForURL(/lobby\.html\?manage=/);
        const bobRow = page.locator('.manage-player-row', { hasText: 'Bob' });
        const [bobLinkRes] = await Promise.all([
            page.waitForResponse(res => /\/members\/[^/]+\/link$/.test(res.url())),
            bobRow.getByRole('button', { name: 'Copy player link' }).click(),
        ]);
        const bobSeatUrl = new URL((await bobLinkRes.json()).url);
        const guestCtx = await browser.newContext();
        const guestPage = await guestCtx.newPage();
        await guestPage.goto(`${BASE}${bobSeatUrl.pathname}${bobSeatUrl.search}`);
        await guestPage.waitForURL(new RegExp(`waiting\\.html\\?room=${room.id}`));
        expect(await whoAmI(guestPage)).toBe(bob.user.id);
        // Second use fails cleanly
        const lateCtx = await browser.newContext();
        const latePage = await lateCtx.newPage();
        await latePage.goto(`${BASE}${bobSeatUrl.pathname}${bobSeatUrl.search}`);
        await expect(latePage.locator('#resume-error')).toContainText('expired or was replaced');
        await lateCtx.close();
        await guestCtx.close();

        const carolRow = page.locator('.manage-player-row', { hasText: 'Carol' });
        const [carolLinkRes] = await Promise.all([
            page.waitForResponse(res => /\/members\/[^/]+\/link$/.test(res.url())),
            carolRow.getByRole('button', { name: 'Copy player link' }).click(),
        ]);
        const carolSeatUrl = new URL((await carolLinkRes.json()).url);
        const acctCtx = await browser.newContext();
        const acctPage = await acctCtx.newPage();
        await acctPage.goto(`${BASE}${carolSeatUrl.pathname}${carolSeatUrl.search}`);
        await acctPage.waitForURL(/auth\.html/);
        await expect(acctPage.locator('#auth-reason')).toContainText('belongs to an account');
        await acctPage.fill('#login-input', carol.username);
        await acctPage.fill('#password-input', PASSWORD);
        await acctPage.click('#signin-btn');
        await acctPage.waitForURL(new RegExp(`waiting\\.html\\?room=${room.id}`));

        // Host transfer to Carol
        await carolRow.getByRole('button', { name: 'Make host' }).click();
        await confirmInApp(page);
        await acctPage.goto(`${BASE}/lobby.html`);
        const offer = acctPage.locator('.host-offer', { hasText: 'Hosting Room' });
        await expect(offer).toBeVisible();
        await offer.getByRole('button', { name: 'Accept' }).click();
        await expect(acctPage.locator(`[data-room-manage="${room.id}"]`)).toBeVisible();
        await acctCtx.close();
    });

    test('hotseat keeps browser sign-in intact and PWA manifest/service worker load cleanly', async ({ page, request }) => {
        // Static manifest + service worker smoke
        expect((await request.get(`${BASE}/manifest.webmanifest`)).status()).toBe(200);
        expect((await request.get(`${BASE}/sw.js`)).status()).toBe(200);

        const g = await guest(request);
        const onlineRoom = await createRoom(request, g.token, 'Online Room', 'Gus');
        await loginPage(page, g.token);
        await page.goto(`${BASE}/hotseat.html`);
        await page.locator('.player-name-input').nth(0).fill('Ann');
        await page.locator('.player-name-input').nth(1).fill('Ben');
        await page.click('#start-hotseat-btn');
        await expect(page).toHaveURL(/game\.html\?room=/, { timeout: 10000 });
        if (await page.locator('#hotseat-interstitial').isVisible()) await page.click('#dismiss-hotseat-btn');
        await expect(page.locator('[data-game-action="roll-dice"]').first()).toBeVisible();
        const hotseatRoomId = new URL(page.url()).searchParams.get('room');
        const code = (await page.locator('#room-code').innerText()).replace(/[^A-Z0-9]/g, '');
        expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(g.token);

        await page.goto(`${BASE}/lobby.html`);
        await expect(page.locator(`.room-card[data-room-id="${onlineRoom.id}"]`)).toBeVisible();
        await expect(page.locator(`.room-card[data-room-id="${hotseatRoomId}"]`)).toHaveCount(0);

        await page.goto(`${BASE}/`);
        await page.fill('#resume-code', code);
        await page.click('#resume-code-btn');
        await page.getByRole('button', { name: 'Everyone on this phone' }).click();
        await expect(page).toHaveURL(new RegExp(`game\\.html\\?room=${hotseatRoomId}`), { timeout: 10000 });
        expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe(g.token);
    });
});
