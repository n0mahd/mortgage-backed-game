// @ts-check
// Guards the mobile-first layout from documents/design-system.md at 320, 375, and 390px:
// nothing scrolls sideways, the turn's next move sits in the dock above the tab bar
// (>=44px), host controls stay out of the dock, waiting players see no dock, and
// dialogs open as full-width bottom sheets.
const { test, expect } = require('@playwright/test');
const { BASE, BASE_API, apiJson, playerState } = require('./helpers');

const PHONES = [
    { name: 'small phone', viewport: { width: 320, height: 640 } },
    { name: 'iPhone SE', viewport: { width: 375, height: 667 } },
    { name: 'iPhone 13', viewport: { width: 390, height: 844 } },
];

async function setupGame(request) {
    const alice = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
    const bob = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
    const room = await apiJson(request, 'post', `${BASE_API}/rooms`, {
        headers: { Authorization: `Bearer ${alice.token}` },
        data: { name: 'A room name long enough to need truncating on a phone', player_name: 'Alice', max_players: 4 },
    });
    await apiJson(request, 'post', `${BASE_API}/rooms/${room.id}/join`, {
        headers: { Authorization: `Bearer ${bob.token}` },
        data: { player_name: 'Bob' },
    });
    await apiJson(request, 'post', `${BASE_API}/games`, {
        headers: { Authorization: `Bearer ${alice.token}` },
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
    return { room, alice, bob };
}

async function openGameAs(browser, viewport, room, user) {
    const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.goto(`${BASE}/index.html`);
    await page.evaluate(token => localStorage.setItem('auth_token', token), user.token);
    await page.goto(`${BASE}/game.html?room=${room.id}`);
    await expect(page.locator('.turn-ticket')).toBeVisible();
    return { context, page };
}

const overflowOf = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test.describe('Mobile layout (320 / 375 / 390px)', () => {
    for (const phone of PHONES) {
        test(`${phone.name} (${phone.viewport.width}px): zero overflow, reachable dock above tab bar, host out of dock`, async ({ browser, request }) => {
            const { room, alice } = await setupGame(request);
            const { context, page } = await openGameAs(browser, phone.viewport, room, alice);

            // Dock & tab bar ergonomics
            const tabBar = await page.locator('.nav-tabs').boundingBox();
            expect(Math.round(tabBar.y + tabBar.height)).toBe(phone.viewport.height);
            const roll = page.locator('.turn-dock [data-game-action="roll-dice"]');
            await expect(roll).toBeInViewport();
            const rollBox = await roll.boundingBox();
            expect(rollBox.y + rollBox.height).toBeLessThanOrEqual(tabBar.y);
            expect(rollBox.height).toBeGreaterThanOrEqual(44);
            await expect(page.locator('.turn-dock .action-btn-end-turn')).toHaveCount(0);
            await expect(page.locator('.turn-dock [data-game-action="host-end"]')).toHaveCount(0);
            await expect(page.locator('.host-panel [data-game-action="host-end"]')).toHaveCount(1);

            // Zero overflow across all 4 game tabs & all outer screens
            for (const section of ['game', 'market', 'log', 'board']) {
                await page.click(`.nav-tab[data-section="${section}"]`);
                await expect(page.locator(`#${section}.section.active`)).toBeVisible();
                expect(await overflowOf(page), `${section} at ${phone.viewport.width}px`).toBeLessThanOrEqual(0);
            }
            for (const p of ['index.html', 'auth.html', 'hotseat.html', 'lobby.html', `waiting.html?code=${room.invite_code}`]) {
                if (p.startsWith('waiting.html')) await page.evaluate(() => localStorage.removeItem('auth_token'));
                await page.goto(`${BASE}/${p}`);
                await page.waitForLoadState('domcontentloaded');
                expect(await overflowOf(page), `${p} at ${phone.viewport.width}px`).toBeLessThanOrEqual(0);
            }
            await context.close();
        });
    }

    test('waiting player sees no dock/Your turn, and dialogs open as bottom sheets on phones', async ({ browser, request }) => {
        const { room, alice, bob } = await setupGame(request);
        const waiting = await openGameAs(browser, PHONES[2].viewport, room, bob);
        await expect(waiting.page.locator('.turn-dock')).toHaveCount(0);
        await expect(waiting.page.locator('.waiting-indicator')).toBeVisible();
        await waiting.page.click('.nav-tab[data-section="market"]');
        await expect(waiting.page.locator('.nav-tab[data-section="game"]')).not.toHaveClass(/is-turn/);
        await expect(waiting.page.locator('.nav-tab[data-section="game"]')).toHaveText('Game');
        await waiting.context.close();

        const active = await openGameAs(browser, PHONES[2].viewport, room, alice);
        await active.page.click('#game [data-game-action="open-debt"]');
        const sheet = active.page.locator('#debtModal .modal-content');
        await expect(sheet).toBeVisible();
        await expect.poll(async () => {
            const box = await sheet.boundingBox();
            return box ? Math.round(box.y + box.height) : 0;
        }, { timeout: 2000 }).toBe(PHONES[2].viewport.height);
        const box = await sheet.boundingBox();
        expect(Math.round(box.width)).toBe(PHONES[2].viewport.width);
        await active.context.close();
    });
});
