// @ts-check
// UX & security guardrails from documents/design-system.md:
// light-only color-scheme, zero native alert/confirm/prompt, accessible dialogs
// dismissed by Escape & ×, zero overflow & desktop split tabletop, zero banned
// internal jargon, and strict XSS escaping for hostile player names.
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { BASE, BASE_API, apiJson, playerState } = require('./helpers');
const { MONOPOLY_PROPERTIES } = require('../../backend/domain/gameRules');

const ROOT = path.resolve(__dirname, '../..');
const PAGES = ['index.html', 'auth.html', 'lobby.html', 'waiting.html', 'game.html', 'hotseat.html', 'home-screen.html', 'design-system.html'];
const HOSTILE = `Eve" onmouseover="window.__pwned=1" x="<img src=x onerror=window.__pwned=2>`;
const BANNED = [
    /\bLLC\b/, /\bNAV\b/, /\bCorps\b/, /\bcorporation\b/i, /book value/i, /insolven/i, /governance/i,
    /New agent key/i, /Seat link:/i,
    /\w\(s\)/, /\$\d+\.\d{3,}/, /Actor is not/i, /Not the current player/i,
    /\bundefined\b/, /\bNaN\b/, /\[object Object\]/,
];

async function seedGame(request) {
    const alice = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
    const bob = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
    const room = await apiJson(request, 'post', `${BASE_API}/rooms`, {
        headers: { Authorization: `Bearer ${alice.token}` },
        data: { name: 'Guardrails', player_name: 'Alice', max_players: 4 },
    });
    await apiJson(request, 'post', `${BASE_API}/rooms/${room.id}/join`, {
        headers: { Authorization: `Bearer ${bob.token}` },
        data: { player_name: 'Bob' },
    });
    const properties = MONOPOLY_PROPERTIES.map((prop, i) => ({ ...prop, id: `prop-${i}`, ownerId: null, ownerName: null, houses: 0 }));
    const boardwalk = properties.find(p => p.name === 'Boardwalk');
    Object.assign(boardwalk, { ownerId: alice.user.id, ownerName: 'Alice' });
    const parkPlace = properties.find(p => p.name === 'Park Place');
    Object.assign(parkPlace, { ownerId: 'corp-abc', ownerName: 'ABC' });
    const game = await apiJson(request, 'post', `${BASE_API}/games`, {
        headers: { Authorization: `Bearer ${alice.token}` },
        data: {
            room_id: room.id,
            game_state: {
                currentPlayerIndex: 0,
                players: [playerState(alice.user.id, 'Alice', { properties: [boardwalk] }), playerState(bob.user.id, 'Bob')],
                properties,
                corporations: [{
                    id: 'corp-abc', name: 'ABC Corporation', ticker: 'ABC',
                    founderId: alice.user.id, founderName: 'Alice', chairmanId: alice.user.id, chairmanName: 'Alice',
                    totalShares: 12000, treasuryShares: 0, cash: 0, rentPolicy: 'reinvest',
                    shareholders: [{ userId: alice.user.id, name: 'Alice', shares: 12000 }],
                    assets: [{ id: parkPlace.id, name: parkPlace.name, value: parkPlace.price }], debts: [],
                }],
                lastDiceRoll: null, lastCardDrawn: null,
                settings: { passGoAmount: 200, startingCash: 1500, loanRate: 5 },
            },
        },
    });
    return { room, game, alice, bob };
}

async function openGame(browser, room, user, viewport = { width: 1280, height: 800 }) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const popups = [];
    page.on('dialog', dialog => { popups.push(`${dialog.type()}: ${dialog.message()}`); dialog.dismiss(); });
    await page.goto(`${BASE}/index.html`);
    await page.evaluate(token => localStorage.setItem('auth_token', token), user.token);
    await page.goto(`${BASE}/game.html?room=${room.id}`);
    await expect(page.locator('.turn-ticket')).toBeVisible();
    return { context, page, popups };
}

function expectNoJargon(text, where) {
    for (const pattern of BANNED) {
        const match = text.match(pattern);
        expect(match ? `${where}: "${match[0]}" in "${text.slice(Math.max(0, match.index - 40), match.index + 40)}"` : null).toBeNull();
    }
}

test.describe('UX and security guardrails', () => {
    test('light-only color-scheme on all pages/CSS and zero native alert/confirm/prompt calls', async ({ page }) => {
        for (const file of PAGES) {
            expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toContain('<meta name="color-scheme" content="only light">');
        }
        const tokens = fs.readFileSync(path.join(ROOT, 'src/css/tokens.css'), 'utf8');
        expect(tokens).toContain('color-scheme: only light');
        expect(tokens).not.toMatch(/prefers-color-scheme:\s*dark/);
        for (const cssFile of ['src/css/base.css', 'src/css/game.css']) {
            expect(fs.readFileSync(path.join(ROOT, cssFile), 'utf8'), cssFile).not.toMatch(/prefers-color-scheme:\s*dark/);
        }

        await page.goto(`${BASE}/index.html`);
        expect((await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).split(' ').sort()).toEqual(['light', 'only']);

        const files = [
            ...fs.readdirSync(path.join(ROOT, 'src/js')).filter(n => n.endsWith('.js')).map(n => `src/js/${n}`),
            ...fs.readdirSync(path.join(ROOT, 'src/js/game')).filter(n => n.endsWith('.js')).map(n => `src/js/game/${n}`),
        ];
        const offenders = [];
        for (const file of files) {
            fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, idx) => {
                const code = line.replace(/\/\/.*$/, '');
                if (/(^|[^\w.$])(window\.)?(alert|confirm|prompt)\s*\(/.test(code)) offenders.push(`${file}:${idx + 1}: ${line.trim()}`);
            });
        }
        expect(offenders).toEqual([]);
    });

    test('accessible dialogs (ARIA, Escape, ×, in-app confirms, inline errors) and desktop split tabletop', async ({ browser, request }) => {
        const { room, alice } = await seedGame(request);
        const { context, page, popups } = await openGame(browser, room, alice, { width: 1280, height: 800 });

        // Desktop split tabletop: board left of rail, single Roll Dice visible
        await expect(page.locator('#board .board-frame')).toBeVisible();
        const board = await page.locator('#board .board-frame').boundingBox();
        const rail = await page.locator('#game').boundingBox();
        expect(board.x + board.width).toBeLessThanOrEqual(rail.x + 1);
        await expect(page.locator('[data-game-action="roll-dice"]:visible')).toHaveCount(1);

        // Modal ARIA
        const modals = await page.locator('.modal').evaluateAll(nodes => nodes.map(n => ({
            id: n.id, role: n.getAttribute('role'), modal: n.getAttribute('aria-modal'),
            named: !!(n.getAttribute('aria-labelledby') || n.getAttribute('aria-label')),
        })));
        expect(modals.length).toBeGreaterThan(5);
        for (const m of modals) expect(m, m.id).toMatchObject({ role: 'dialog', modal: 'true', named: true });

        // Escape & × close sheets; in-app confirm dialog; inline sheet error
        await page.click('#game [data-game-action="open-debt"]');
        await expect(page.locator('#debtModal')).toHaveClass(/active/);
        await page.keyboard.press('Escape');
        await expect(page.locator('#debtModal')).not.toHaveClass(/active/);
        await page.click('#game [data-game-action="open-debt"]');
        await page.locator('#debtModal .modal-close').click();
        await expect(page.locator('#debtModal')).not.toHaveClass(/active/);

        await page.click('[data-game-action="host-pause"]');
        await expect(page.locator('#confirmDialog')).toHaveAttribute('role', 'dialog');
        await page.keyboard.press('Escape');
        await expect(page.locator('#confirmDialog')).toHaveCount(0);

        await page.click('#game [data-game-action="open-ipo"]');
        await page.click('#create-ipo-btn');
        await expect(page.locator('#ipoModal .sheet-error[role="alert"]')).toContainText('ticker');
        await page.keyboard.press('Escape');

        // Short desktop window (1280x360): last move reachable above seat list while board stays in view
        await page.setViewportSize({ width: 1280, height: 360 });
        const lastMove = page.locator('.game-layout-main .move-tools > *').last();
        await lastMove.scrollIntoViewIfNeeded();
        await expect(lastMove).toBeInViewport({ ratio: 0.99 });
        await expect(page.locator('#board .board-frame')).toBeInViewport();

        expect(popups).toEqual([]);
        await context.close();
    });

    test('zero banned internal jargon across all tabs & sheets and strict Debt sheet viewport fit', async ({ browser, request }) => {
        const { room, alice } = await seedGame(request);
        const { context, page } = await openGame(browser, room, alice, { width: 390, height: 844 });

        for (const section of ['game', 'market', 'log', 'board']) {
            await page.click(`.nav-tab[data-section="${section}"]`);
            expectNoJargon(await page.evaluate(() => document.body.innerText), `${section} tab`);
        }
        await page.click('.nav-tab[data-section="game"]');
        for (const action of ['open-debt', 'open-corporation', 'open-ipo']) {
            await page.click(`#game [data-game-action="${action}"]`);
            if (action === 'open-debt') {
                expect(await page.evaluate(() => { const c = document.querySelector('#debtModal .modal-content'); return c.scrollWidth - c.clientWidth; })).toBeLessThanOrEqual(0);
                await expect(page.locator('#debtModal .modal-close')).toBeInViewport();
                await expect(page.locator('#process-debt-btn')).toBeInViewport();
            }
            expectNoJargon(await page.evaluate(() => document.body.innerText), action);
            await page.keyboard.press('Escape');
        }
        await page.click('#game [data-game-action="open-corporation"]');
        await page.click('#corporationModal [data-game-action="open-corporation-detail"][data-corp-id="corp-abc"]');
        await expect(page.locator('#corporationModal .corp-price')).toContainText('1% =');
        expectNoJargon(await page.evaluate(() => document.body.innerText), 'company detail');
        await page.keyboard.press('Escape');
        await page.click('#rules-btn');
        expectNoJargon(await page.evaluate(() => document.body.innerText), 'house rules');
        await page.keyboard.press('Escape');

        // #logSearch is styled as a full-height 16px+ search input (no iOS zoom)
        await page.click('.nav-tab[data-section="log"]');
        const searchMetrics = await page.locator('#logSearch').evaluate(el => {
            const s = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return { height: r.height, fontSize: parseFloat(s.fontSize) };
        });
        expect(searchMetrics.height).toBeGreaterThanOrEqual(44);
        expect(searchMetrics.fontSize).toBeGreaterThanOrEqual(16);

        // Destructive confirmation button uses solid danger fill (.btn-danger.is-confirm)
        await page.click('.nav-tab[data-section="game"]');
        await page.click('[data-game-action="host-end"]');
        const dangerBg = await page.locator('#confirmDialog [data-confirm-ok]').evaluate(el => getComputedStyle(el).backgroundColor);
        expect(dangerBg).not.toBe('rgba(0, 0, 0, 0)');
        await page.keyboard.press('Escape');

        // Completed game in My games routes to game.html (not waiting.html)
        await apiJson(request, 'post', `${BASE_API}/games/${room.id ? (await apiJson(request, 'get', `${BASE_API}/games/by-room/${room.id}`, { headers: { Authorization: `Bearer ${alice.token}` } })).id : ''}/actions`, {
            headers: { Authorization: `Bearer ${alice.token}` },
            data: { actionId: `end-guard-${Date.now()}`, type: 'host_end_game', payload: {}, expectedVersion: 0 },
        });
        await page.goto(`${BASE}/lobby.html`);
        const completedCard = page.locator(`.room-card[data-room-id="${room.id}"]`);
        await expect(completedCard.locator('.room-status')).toHaveText('Completed');
        await completedCard.focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(new RegExp(`game\\.html\\?room=${room.id}`));
        await context.close();
    });

    test('XSS escaping: hostile player names render strictly as text with zero injected handlers', async ({ browser, request }) => {
        const alice = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
        const evil = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
        const room = await apiJson(request, 'post', `${BASE_API}/rooms`, {
            headers: { Authorization: `Bearer ${alice.token}` },
            data: { name: 'Escaping Room', player_name: 'Alice', max_players: 4 },
        });
        await apiJson(request, 'post', `${BASE_API}/rooms/${room.id}/join`, {
            headers: { Authorization: `Bearer ${evil.token}` },
            data: { player_name: 'Eve' },
        });
        const properties = MONOPOLY_PROPERTIES.map((prop, i) => ({
            ...prop, id: `prop-${i}`, houses: 0,
            ownerId: i === 0 ? evil.user.id : null, ownerName: i === 0 ? HOSTILE : null,
        }));
        const game = await apiJson(request, 'post', `${BASE_API}/games`, {
            headers: { Authorization: `Bearer ${alice.token}` },
            data: {
                room_id: room.id,
                game_state: {
                    currentPlayerIndex: 0,
                    players: [
                        playerState(alice.user.id, 'Alice', { position: 1, diceRolled: true }),
                        playerState(evil.user.id, HOSTILE, { properties: [{ id: 'prop-0', name: properties[0].name, value: properties[0].price }] }),
                    ],
                    properties, corporations: [], lastDiceRoll: [0, 1], lastCardDrawn: null,
                    settings: { passGoAmount: 200, startingCash: 1500 },
                },
            },
        });
        await apiJson(request, 'post', `${BASE_API}/games/${game.id}/actions`, {
            headers: { Authorization: `Bearer ${alice.token}` },
            data: { actionId: `pay-${Date.now()}`, type: 'manual_payment', expectedVersion: game.state_version, payload: { fromPlayerId: alice.user.id, toPlayerId: evil.user.id, amount: 5 } },
        });

        const { context, page } = await openGame(browser, room, alice, { width: 390, height: 844 });
        const card = page.locator('#game .square-card');
        await expect(card).toContainText(`${HOSTILE}'s · 1 of 2 browns`);
        await expect(page.locator('#game .seat-list')).toContainText(HOSTILE);
        await expect(page.locator('#full-game-log')).toContainText(`You paid $5 to ${HOSTILE}`);
        expect(await page.locator('#gameContent [onmouseover], #gameContent img[onerror], #full-game-log [onmouseover], #full-game-log img[onerror]').count()).toBe(0);
        await card.hover({ force: true });
        expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
        await context.close();
    });
});
