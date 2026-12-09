// @ts-check
// UX guardrails from documents/design-system.md: the pages are light only (and say so
// to the browser), nothing uses the browser's alert/confirm/prompt, every dialog is a
// real dialog that Escape and its close button dismiss, nothing scrolls sideways at
// phone or desktop widths, and no engine words leak into what players read.
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { BASE, BASE_API, apiJson, playerState } = require('./helpers');
const { MONOPOLY_PROPERTIES } = require('../../backend/domain/gameRules');

const ROOT = path.resolve(__dirname, '../..');
const PAGES = ['index.html', 'auth.html', 'lobby.html', 'waiting.html', 'game.html', 'hotseat.html', 'home-screen.html', 'design-system.html'];

// Words and shapes that are engine or developer language, never player copy.
const BANNED = [
    /\bLLC\b/,
    /\bNAV\b/,
    /book value/i,
    /insolven/i,
    /governance/i,
    /\w\(s\)/,
    /\$\d+\.\d{3,}/,
    /Actor is not/i,
    /Not the current player/i,
    /\bundefined\b/,
    /\bNaN\b/,
    /\[object Object\]/,
];

async function seedGame(request) {
    const users = [];
    for (const name of ['Alice', 'Bob']) {
        const auth = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
        users.push({ ...auth, name });
    }
    const [alice, bob] = users;
    const room = await apiJson(request, 'post', `${BASE_API}/rooms`, {
        headers: { Authorization: `Bearer ${alice.token}` },
        data: { name: 'Guardrails', player_name: 'Alice', max_players: 4 },
    });
    await apiJson(request, 'post', `${BASE_API}/rooms/${room.id}/join`, {
        headers: { Authorization: `Bearer ${bob.token}` },
        data: { player_name: 'Bob' },
    });
    const properties = MONOPOLY_PROPERTIES.map((prop, index) => ({ ...prop, id: `prop-${index}`, ownerId: null, ownerName: null, houses: 0 }));
    // Alice owns Boardwalk and a company with Park Place, so every sheet has something in it.
    const boardwalk = properties.find(prop => prop.name === 'Boardwalk');
    Object.assign(boardwalk, { ownerId: alice.user.id, ownerName: 'Alice' });
    const parkPlace = properties.find(prop => prop.name === 'Park Place');
    Object.assign(parkPlace, { ownerId: 'corp-abc', ownerName: 'ABC' });
    const game = await apiJson(request, 'post', `${BASE_API}/games`, {
        headers: { Authorization: `Bearer ${alice.token}` },
        data: {
            room_id: room.id,
            game_state: {
                currentPlayerIndex: 0,
                players: [
                    playerState(alice.user.id, 'Alice', { properties: [boardwalk] }),
                    playerState(bob.user.id, 'Bob'),
                ],
                properties,
                corporations: [{
                    id: 'corp-abc',
                    name: 'ABC Corporation',
                    ticker: 'ABC',
                    founderId: alice.user.id,
                    founderName: 'Alice',
                    chairmanId: alice.user.id,
                    chairmanName: 'Alice',
                    totalShares: 12000,
                    treasuryShares: 0,
                    cash: 0,
                    rentPolicy: 'reinvest',
                    shareholders: [{ userId: alice.user.id, name: 'Alice', shares: 12000 }],
                    assets: [{ id: parkPlace.id, name: parkPlace.name, value: parkPlace.price }],
                    debts: [],
                }],
                lastDiceRoll: null,
                lastCardDrawn: null,
                settings: { passGoAmount: 200, startingCash: 1500, loanRate: 5 },
            },
        },
    });
    return { room, game, alice, bob };
}

// Records any call to the browser's own popups; the page must make none.
async function openGame(browser, room, user, viewport = { width: 1280, height: 800 }) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const popups = [];
    page.on('dialog', dialog => {
        popups.push(`${dialog.type()}: ${dialog.message()}`);
        dialog.dismiss();
    });
    await page.goto(`${BASE}/index.html`);
    await page.evaluate(token => localStorage.setItem('auth_token', token), user.token);
    await page.goto(`${BASE}/game.html?room=${room.id}`);
    await expect(page.locator('.turn-ticket')).toBeVisible();
    return { context, page, popups };
}

async function visibleText(page) {
    return page.evaluate(() => document.body.innerText);
}

function expectNoJargon(text, where) {
    for (const pattern of BANNED) {
        const match = text.match(pattern);
        expect(match ? `${where}: "${match[0]}" in "${text.slice(Math.max(0, match.index - 40), match.index + 40)}"` : null).toBeNull();
    }
}

test.describe('UX guardrails', () => {
    test('every page is light only and tells the browser so', async ({ page }) => {
        for (const file of PAGES) {
            const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
            expect(html, `${file} meta`).toContain('<meta name="color-scheme" content="only light">');
        }
        const tokens = fs.readFileSync(path.join(ROOT, 'src/css/tokens.css'), 'utf8');
        expect(tokens).toContain('color-scheme: only light');
        expect(tokens).not.toMatch(/prefers-color-scheme:\s*dark/);
        expect(fs.readFileSync(path.join(ROOT, 'src/css/style.css'), 'utf8')).not.toMatch(/prefers-color-scheme:\s*dark/);
        await page.goto(`${BASE}/index.html`);
        // Chromium reports it as "light only".
        expect((await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).split(' ').sort()).toEqual(['light', 'only']);
    });

    test('no script calls the browser alert, confirm or prompt', async () => {
        const files = [
            ...fs.readdirSync(path.join(ROOT, 'src/js')).filter(name => name.endsWith('.js')).map(name => `src/js/${name}`),
            ...fs.readdirSync(path.join(ROOT, 'src/js/game')).filter(name => name.endsWith('.js')).map(name => `src/js/game/${name}`),
        ];
        const offenders = [];
        for (const file of files) {
            fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, index) => {
                const code = line.replace(/\/\/.*$/, '');
                if (/(^|[^\w.$])(window\.)?(alert|confirm|prompt)\s*\(/.test(code)) offenders.push(`${file}:${index + 1}: ${line.trim()}`);
            });
        }
        expect(offenders).toEqual([]);
    });

    test('dialogs are real dialogs: named, Escape and × close them, confirms are in-app', async ({ browser, request }) => {
        const { room, alice } = await seedGame(request);
        const { context, page, popups } = await openGame(browser, room, alice);

        const modals = await page.locator('.modal').evaluateAll(nodes => nodes.map(node => ({
            id: node.id,
            role: node.getAttribute('role'),
            modal: node.getAttribute('aria-modal'),
            named: !!(node.getAttribute('aria-labelledby') || node.getAttribute('aria-label')),
        })));
        expect(modals.length).toBeGreaterThan(5);
        for (const modal of modals) {
            expect(modal, modal.id).toMatchObject({ role: 'dialog', modal: 'true', named: true });
        }

        // Escape closes the Debt sheet; the × closes it too.
        await page.click('#game [data-game-action="open-debt"]');
        await expect(page.locator('#debtModal')).toHaveClass(/active/);
        await page.keyboard.press('Escape');
        await expect(page.locator('#debtModal')).not.toHaveClass(/active/);
        await page.click('#game [data-game-action="open-debt"]');
        await page.locator('#debtModal .modal-close').click();
        await expect(page.locator('#debtModal')).not.toHaveClass(/active/);

        // The host's Pause asks in an in-app sheet; Escape there says no.
        await page.click('[data-game-action="host-pause"]');
        const confirm = page.locator('#confirmDialog');
        await expect(confirm).toHaveAttribute('role', 'dialog');
        await expect(confirm).toContainText('Pause the game?');
        await page.keyboard.press('Escape');
        await expect(confirm).toHaveCount(0);
        await expect(page.locator('[data-game-action="host-pause"]')).toBeVisible();

        // A refusal inside a sheet is said in the sheet, not in a popup.
        await page.click('#game [data-game-action="open-ipo"]');
        await page.click('#create-ipo-btn');
        await expect(page.locator('#ipoModal .sheet-error[role="alert"]')).toContainText('ticker');
        await page.keyboard.press('Escape');

        expect(popups).toEqual([]);
        await context.close();
    });

    test('nothing scrolls sideways at 320, 375, 390 and 1280 wide', async ({ browser, request }) => {
        const { room, alice } = await seedGame(request);
        for (const viewport of [{ width: 320, height: 640 }, { width: 375, height: 667 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
            const { context, page } = await openGame(browser, room, alice, viewport);
            for (const section of ['game', 'market', 'log', 'board']) {
                await page.click(`.nav-tab[data-section="${section}"]`);
                const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
                expect(overflow, `${section} at ${viewport.width}px`).toBeLessThanOrEqual(0);
            }
            await page.click('.nav-tab[data-section="game"]');
            await page.click('#game [data-game-action="open-debt"]');
            const sheet = await page.evaluate(() => {
                const content = document.querySelector('#debtModal .modal-content');
                return content.scrollWidth - content.clientWidth;
            });
            expect(sheet, `Debt sheet at ${viewport.width}px`).toBeLessThanOrEqual(0);
            // The sheet's close button and its main button are on screen.
            await expect(page.locator('#debtModal .modal-close')).toBeInViewport();
            await expect(page.locator('#process-debt-btn')).toBeInViewport();
            await context.close();
        }
    });

    test('desktop shows the board beside the turn rail', async ({ browser, request }) => {
        const { room, alice } = await seedGame(request);
        const { context, page } = await openGame(browser, room, alice, { width: 1280, height: 800 });
        await expect(page.locator('#board .board-frame')).toBeVisible();
        const board = await page.locator('#board .board-frame').boundingBox();
        const rail = await page.locator('#game').boundingBox();
        expect(board.x + board.width).toBeLessThanOrEqual(rail.x + 1);
        // The rail's dock is the only Roll Dice on screen.
        await expect(page.locator('[data-game-action="roll-dice"]:visible')).toHaveCount(1);
        await context.close();
    });

    test('players read plain words, not engine words', async ({ browser, request }) => {
        const { room, alice } = await seedGame(request);
        const { context, page } = await openGame(browser, room, alice, { width: 390, height: 844 });
        for (const section of ['game', 'market', 'log', 'board']) {
            await page.click(`.nav-tab[data-section="${section}"]`);
            expectNoJargon(await visibleText(page), `${section} tab`);
        }
        await page.click('.nav-tab[data-section="game"]');
        for (const action of ['open-debt', 'open-corporation', 'open-ipo']) {
            await page.click(`#game [data-game-action="${action}"]`);
            expectNoJargon(await visibleText(page), action);
            await page.keyboard.press('Escape');
        }
        // The company's detail: its price reads per 1% or per 1,000 shares, never $0.0x.
        await page.click('#game [data-game-action="open-corporation"]');
        await page.click('#corporationModal [data-game-action="open-corporation-detail"][data-corp-id="corp-abc"]');
        await expect(page.locator('#corporationModal .corp-price')).toContainText('1% =');
        expectNoJargon(await visibleText(page), 'company detail');
        await page.keyboard.press('Escape');
        await page.click('#rules-btn');
        expectNoJargon(await visibleText(page), 'house rules');
        await context.close();
    });
});
