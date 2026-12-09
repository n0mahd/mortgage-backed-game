// @ts-check
// Core tabletop mechanics through the real browser UI: rolling, buying, rent
// stamp & stub, auctions, bankruptcy & standings, debt/loan terms, corporations
// (rent policy, dividends, property offers, mergers), trades & built-group locks,
// and house rule proposals.
const { test, expect } = require('@playwright/test');
const { BASE, BASE_API, apiJson, loginPage, playerState, showMarketPane, openCorporation, confirmInApp } = require('./helpers');
const { MONOPOLY_PROPERTIES } = require('../../backend/domain/gameRules');

async function seedGame(request, names, buildState) {
    const users = [];
    for (const name of names) {
        const auth = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
        users.push({ ...auth, name });
    }
    const room = await apiJson(request, 'post', `${BASE_API}/rooms`, {
        headers: { Authorization: `Bearer ${users[0].token}` },
        data: { name: `Table ${Date.now()}`, player_name: names[0], max_players: 4 },
    });
    for (const user of users.slice(1)) {
        await apiJson(request, 'post', `${BASE_API}/rooms/${room.id}/join`, {
            headers: { Authorization: `Bearer ${user.token}` },
            data: { player_name: user.name },
        });
    }
    const properties = MONOPOLY_PROPERTIES.map((prop, i) => ({ ...prop, id: `prop-${i}`, houses: 0, ownerId: null, ownerName: null }));
    const game = await apiJson(request, 'post', `${BASE_API}/games`, {
        headers: { Authorization: `Bearer ${users[0].token}` },
        data: { room_id: room.id, game_state: buildState(users, properties) },
    });
    return { users, room, game };
}

async function openGame(page, user, room) {
    await loginPage(page, user.token);
    await page.goto(`${BASE}/game.html?room=${room.id}`);
    await expect(page.locator('.turn-ticket')).toBeVisible({ timeout: 10000 });
}

async function postAction(request, game, user, type, payload = {}) {
    const latest = await apiJson(request, 'get', `${BASE_API}/games/${game.id}`, { headers: { Authorization: `Bearer ${user.token}` } });
    return apiJson(request, 'post', `${BASE_API}/games/${game.id}/actions`, {
        headers: { Authorization: `Bearer ${user.token}` },
        data: { actionId: `e2e-${Date.now()}-${Math.random()}`, type, payload, expectedVersion: latest.state_version },
    });
}

function baseState(players, properties, extra = {}) {
    return {
        currentPlayerIndex: 0,
        players,
        properties,
        corporations: [],
        marketOffers: [],
        gameLog: [],
        lastDiceRoll: null,
        lastCardDrawn: null,
        settings: { passGoAmount: 200, startingCash: 1500, loanRate: 5 },
        ...extra,
    };
}

function actionSaved(page) {
    return page.waitForResponse(res => res.url().includes('/actions') && res.status() === 200);
}

test.describe('Core game and mechanics', () => {
    test('tabletop turn flow: roll, buy, rent stamp & stub, board focus, and host pause/end modal', async ({ page, request }) => {
        const { users, room, game } = await seedGame(request, ['Alice', 'Bob'], ([a, b], props) => baseState([
            playerState(a.user.id, 'Alice'),
            playerState(b.user.id, 'Bob'),
        ], props));
        const [alice, bob] = users;
        await openGame(page, alice, room);
        await expect(page.locator('.ticket-stub')).toHaveCount(0);
        await expect(page.locator('.square-card')).toHaveCount(0);

        // Roll onto Reading Railroad (sq 5) and buy it
        await page.evaluate(() => { window.__E2E_NEXT_DICE = [2, 3]; });
        await page.locator('[data-game-action="roll-dice"]').click();
        await expect(page.locator('.square-card')).toContainText('Railroad · for sale');
        await expect(page.locator('.rent-ladder-step.is-lit')).toContainText('$25');
        await page.locator('.turn-dock [data-game-action="buy-property"]', { hasText: '· $200' }).click();
        await expect(page.locator('.square-card')).toContainText('Yours · 1 of 4 railroads');
        await expect(page.locator('.turn-ticket .ticket-cash')).toContainText('$1,300');

        // Board tab shows the board
        await expect(page.locator('#boardContent .board-frame')).toBeVisible();

        // End turn; Bob lands on Alice's railroad -> rent stamp & next-turn stub
        await page.locator('.action-btn-end-turn').click();
        await expect(page.locator('.turn-strip-title')).toContainText('Bob', { timeout: 5000 });
        await postAction(request, game, bob, 'roll_dice', { testDice: [2, 3] });
        await expect(page.locator('.square-stamp.is-in')).toHaveText('+$25', { timeout: 5000 });
        await postAction(request, game, bob, 'end_turn');
        const stub = page.locator('.turn-ticket .ticket-stub');
        await expect(stub).toContainText('Since your last turn', { timeout: 5000 });
        await expect(stub).toContainText('Rent from Bob');
        await expect(stub.locator('.ticket-stub-amount')).toHaveText('+$25');

        // Host pause/resume and centered end-game modal
        await page.locator('[data-game-action="host-pause"]').click();
        await confirmInApp(page);
        await expect(page.locator('[data-game-action="host-resume"]')).toBeVisible();
        await page.locator('[data-game-action="host-resume"]').click();
        await expect(page.locator('[data-game-action="host-pause"]')).toBeVisible();
        await page.locator('[data-game-action="host-end"]').click();
        await confirmInApp(page);
        const modal = page.locator('#winnerModal .modal-content');
        await expect(modal).toBeVisible();
        const box = await modal.boundingBox();
        const vp = page.viewportSize();
        expect(Math.abs((box.x + box.width / 2) - vp.width / 2)).toBeLessThan(24);
    });

    test('auctions (clock, whole-dollar bids, rival bid) and bankruptcy liquidation -> standings across reload', async ({ browser, request }) => {
        // Auction UI check
        const auc = await seedGame(request, ['Alice', 'Bob'], ([a, b], props) => baseState([
            playerState(a.user.id, 'Alice', { position: 1, diceRolled: true }),
            playerState(b.user.id, 'Bob'),
        ], props, { lastDiceRoll: [0, 1] }));
        const aucCtx = await browser.newContext();
        const aucPage = await aucCtx.newPage();
        await openGame(aucPage, auc.users[0], auc.room);
        await aucPage.locator('.turn-dock [data-game-action="start-auction"]').click();
        const panel = aucPage.locator('#auctionPanel');
        await expect(panel).toContainText('No bids yet', { timeout: 5000 });
        await expect(aucPage.locator('.turn-dock')).toHaveCount(0);
        await expect(aucPage.locator('#auctionExpiry')).toHaveText(/^Closes in \d:\d\d if no one bids or passes\.$/);
        await aucPage.locator('#auctionBidAmount').fill('70.5');
        await aucPage.getByRole('button', { name: /^Bid$/ }).click();
        await expect(panel).toContainText('No bids yet');
        await postAction(request, auc.game, auc.users[1], 'place_bid', { amount: 90 });
        await expect(panel).toContainText('Bob leads at $90', { timeout: 5000 });
        await expect(aucPage.locator('#auctionBidAmount')).toHaveValue('91');
        await aucCtx.close();

        // Bankruptcy -> liquidation modal -> winner modal -> ticket standings after reload
        const bp = await seedGame(request, ['Alice', 'Bob'], ([a, b], props) => {
            [21, 22, 23].forEach(i => { props[i] = { ...props[i], ownerId: b.user.id, ownerName: 'Bob', houses: 3 }; });
            props[1] = { ...props[1], ownerId: a.user.id, ownerName: 'Alice' };
            return baseState([
                playerState(a.user.id, 'Alice', { cash: 40, position: 30 }),
                playerState(b.user.id, 'Bob', { cash: 900 }),
            ], props);
        });
        const bpCtx = await browser.newContext();
        const bpPage = await bpCtx.newPage();
        await openGame(bpPage, bp.users[0], bp.room);
        await bpPage.evaluate(() => { window.__E2E_NEXT_DICE = [1, 3]; });
        await bpPage.locator('[data-game-action="roll-dice"]').click();
        await expect(bpPage.locator('.turn-warning.danger')).toContainText('You owe Bob $960.');
        await bpPage.locator('.action-btn-end-turn').click();
        const liq = bpPage.locator('#liquidationModal');
        await expect(liq).toBeVisible({ timeout: 5000 });
        await expect(liq).toContainText('Alice is bankrupt');
        await expect(bpPage.locator('#winnerModal')).toBeHidden();
        await liq.locator('button[data-close-modal="liquidationModal"]', { hasText: 'Got it' }).click();
        await expect(bpPage.locator('#winnerName')).toHaveText('Bob wins');
        await bpPage.locator('#winnerModal [data-close-modal="winnerModal"]').click();
        await expect(bpPage.locator('#gameContent .ticket-title')).toHaveText('Bob won');
        await bpPage.reload();
        await expect(bpPage.locator('#gameContent .ticket-title')).toHaveText('Bob won', { timeout: 10000 });
        await expect(bpPage.locator('#winnerModal')).toBeHidden();
        await bpCtx.close();
    });

    test('host sets loan rate & Pass GO in waiting room, borrows with term/autopay quotes, and pays off', async ({ page, request }) => {
        const alice = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
        const bob = await apiJson(request, 'post', `${BASE_API}/auth/anonymous`);
        const room = await apiJson(request, 'post', `${BASE_API}/rooms`, { headers: { Authorization: `Bearer ${alice.token}` }, data: { name: 'Loans', player_name: 'Alice', max_players: 4 } });
        await apiJson(request, 'post', `${BASE_API}/rooms/${room.id}/join`, { headers: { Authorization: `Bearer ${bob.token}` }, data: { player_name: 'Bob' } });

        await loginPage(page, alice.token);
        await page.goto(`${BASE}/waiting.html?room=${room.id}`);
        await expect(page.locator('#loan-rates-panel')).toBeVisible({ timeout: 5000 });
        await page.fill('#loan-rate', '40');
        await page.click('#start-game-btn');
        await expect(page.locator('#start-error')).toContainText('between 0% and 25%');

        await page.fill('#loan-rate', '5');
        await page.fill('#pass-go-amount', '250');
        await page.click('#start-game-btn');
        await page.waitForURL(/game\.html/, { timeout: 10000 });
        const game = await apiJson(request, 'get', `${BASE_API}/games/by-room/${room.id}`, { headers: { Authorization: `Bearer ${alice.token}` } });
        expect(game.game_state.settings).toMatchObject({ loanRate: 5, passGoAmount: 250 });

        // Give Alice Boardwalk via a fresh seeded game for debt UI flow
        const seeded = await seedGame(request, ['Alice', 'Bob'], ([a, b], props) => {
            Object.assign(props.find(p => p.id === 'prop-26'), { ownerId: a.user.id, ownerName: 'Alice' });
            return baseState([playerState(a.user.id, 'Alice', { diceRolled: true }), playerState(b.user.id, 'Bob')], props);
        });
        await openGame(page, seeded.users[0], seeded.room);
        await page.click('#game [data-game-action="open-debt"]');
        await expect(page.locator('#loanLimit')).toContainText('You can borrow up to $360');
        await page.fill('#loanAmount', '300');
        await page.selectOption('#loanTerm', '5');
        await expect(page.locator('#loanTermQuote')).toContainText('$69.29 a turn for 5 turns, $346.45 in total.');
        await page.selectOption('#loanAutopay', 'off');
        await Promise.all([actionSaved(page), page.click('#process-debt-btn')]);
        await expect(page.locator('#debtModal')).toBeHidden();

        await page.click('#game [data-game-action="open-debt"]');
        const row = page.locator('#loanList .loan-row');
        await expect(row).toContainText('5 turns left');
        await Promise.all([actionSaved(page), row.locator('[data-loan-autopay]').selectOption('interest_only')]);
        await expect(row.locator('[data-loan-autopay] option:checked')).toHaveText('Interest only · $15');
        await row.locator('input[type="number"]').fill('100');
        await Promise.all([actionSaved(page), row.locator('[data-loan-pay]').click()]);
        await expect(row.locator('.loan-balance')).toHaveText('$200');
        await Promise.all([actionSaved(page), row.locator('[data-loan-payoff]').click()]);
        await expect(page.locator('#loanList')).toContainText('No loans');
    });

    test('corporations: rent policy toggle, dividends, and two-browser merger setup + live update + vote', async ({ browser, request }) => {
        const rent = [25, 50, 100, 200];
        const prop = (id, name, color, price, ownerId, ownerName) => ({ id, name, color, price, rent, ownerId, ownerName, houses: 0 });
        const { users, room, game } = await seedGame(request, ['Priya', 'Sam', 'Lee'], ([priya, sam, lee]) => {
            const mbsProps = ['Pacific Ave', 'North Carolina Ave', 'Pennsylvania Ave', 'Atlantic Ave', 'Kentucky Ave']
                .map((n, i) => prop(`prop-m${i}`, n, i < 3 ? 'Green' : i === 3 ? 'Yellow' : 'Red', [300, 300, 320, 260, 220][i], 'corp-mbs', '[MBS]'));
            const rrxProps = ['Reading Railroad', 'Pennsylvania Railroad', 'B. & O. Railroad', 'Short Line']
                .map((n, i) => prop(`prop-r${i}`, n, 'Railroad', 200, 'corp-rrx', '[RRX]'));
            const mk = (cid, ticker, chair, holders, cash, assets, debts = []) => ({
                id: cid, ticker, name: `${ticker} Corporation`, founderId: chair.user.id, founderName: chair.name, chairmanId: chair.user.id, chairmanName: chair.name,
                totalShares: 12000, shareholders: holders.map(([u, shares]) => ({ userId: u.user.id, name: u.name, shares })),
                availableShares: 0, treasuryShares: 0, cash, debts, chairmanVotes: [], rentPolicy: 'reinvest',
                assets: assets.map(p => ({ id: p.id, name: p.name, value: p.price, color: p.color })),
            });
            return baseState([playerState(priya.user.id, 'Priya'), playerState(sam.user.id, 'Sam'), playerState(lee.user.id, 'Lee')], [...mbsProps, ...rrxProps], {
                currentPlayerIndex: 2,
                corporations: [
                    mk('corp-mbs', 'MBS', sam, [[sam, 12000]], 800, mbsProps),
                    mk('corp-rrx', 'RRX', priya, [[priya, 7200], [lee, 3600], [sam, 1200]], 150, rrxProps, [{ id: 'loan-1', principal: 150, interestRate: 5, termTurns: 10, turnsRemaining: 10 }]),
                ],
            });
        });
        const [priya, sam, lee] = users;
        const samCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
        const priyaCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
        const samPage = await samCtx.newPage();
        const priyaPage = await priyaCtx.newPage();
        await Promise.all([openGame(samPage, sam, room), openGame(priyaPage, priya, room)]);

        // Policy toggle & dividend on MBS
        await openCorporation(samPage, 'corp-mbs');
        await samPage.click('[data-game-action="set-rent-policy"][data-policy="payout"]');
        await expect(samPage.locator('.corp-rent-policy .policy-option.is-current')).toContainText('Payout');
        await samPage.fill('#dividend-corp-mbs', '100');
        await Promise.all([actionSaved(samPage), samPage.click('[data-game-action="pay-dividend"][data-corp-id="corp-mbs"]')]);
        await samPage.click('[data-close-modal="corporationModal"]');

        // Merger setup in Market -> live update when Lee pays RRX $100 -> Priya votes yes
        await samPage.click('.nav-tab[data-section="market"]');
        await showMarketPane(samPage, 'New trade');
        await samPage.selectOption('#player1Select', 'corp:corp-mbs');
        await samPage.selectOption('#player2Select', 'corp:corp-rrx');
        await samPage.check('#player2Destination input[name="tradeMergeChoice"][value="merge"]');
        await samPage.click('#executeTradeBtn');
        const sheet = samPage.locator('#mergerModal');
        await expect(sheet).toHaveClass(/active/);
        await sheet.locator('#mergerCash').fill('300');
        await sheet.locator('#mergerStake').fill('20');
        await postAction(request, game, lee, 'manual_payment', { fromPlayerId: lee.user.id, toCorpId: 'corp-rrx', amount: 100 });
        await expect(sheet.locator('#mergerBefore')).toContainText('$900');
        await sheet.locator('#mergerSendBtn').click();
        await expect(sheet).not.toHaveClass(/active/);

        await priyaPage.click('.nav-tab[data-section="market"]');
        await expect(priyaPage.locator('#marketProposalsCount')).toHaveText('1', { timeout: 5000 });
        await showMarketPane(priyaPage, 'Trade proposals');
        const card = priyaPage.locator('#tradeOffersList .trade-offer-card[data-merger-id]');
        await expect(card).toContainText('RRX closes and you stop being its chairman.');
        await card.locator('[data-game-action="merger-vote"][data-approve="true"]').click();
        await expect(card).toHaveCount(0);

        await samPage.click('.nav-tab[data-section="game"]');
        await samPage.locator('[data-game-action="open-corporation"]').first().click();
        await expect(samPage.locator('#corporationModal')).toContainText('Merged into MBS');

        await samCtx.close();
        await priyaCtx.close();
    });

    test('market built-group lock, trade offer/accept, and two-browser house rule vote', async ({ browser, request }) => {
        const { users, room, game } = await seedGame(request, ['Alice', 'Bob', 'Carol'], ([a, b, c], props) => {
            Object.assign(props[0], { ownerId: a.user.id, ownerName: 'Alice', houses: 1 });
            Object.assign(props[1], { ownerId: a.user.id, ownerName: 'Alice', houses: 0 });
            Object.assign(props[5], { ownerId: a.user.id, ownerName: 'Alice', houses: 0 });
            return baseState([
                playerState(a.user.id, 'Alice'),
                playerState(b.user.id, 'Bob'),
                playerState(c.user.id, 'Carol', { bankrupt: true, cash: 0 }),
            ], props);
        });
        const [alice, bob] = users;
        const aCtx = await browser.newContext();
        const bCtx = await browser.newContext();
        const aPage = await aCtx.newPage();
        const bPage = await bCtx.newPage();
        await Promise.all([openGame(aPage, alice, room), openGame(bPage, bob, room)]);

        // Built-up Brown group shows locked once; unbuilt St. Charles (prop-5) can be traded
        await aPage.click('.nav-tab[data-section="market"]');
        await aPage.selectOption('#player1Select', alice.user.id);
        await aPage.selectOption('#player2Select', bob.user.id);
        const locked = aPage.locator('#player1Assets .asset-locked-group');
        await expect(locked).toHaveCount(1);
        await expect(locked.locator('.asset-locked-note')).toHaveText(/Brown set has buildings/);
        await aPage.check('#player1Assets input[value="prop-5"]');
        await aPage.fill('#player2Cash', '150');
        await Promise.all([actionSaved(aPage), aPage.click('#executeTradeBtn')]);

        await bPage.click('.nav-tab[data-section="market"]');
        await showMarketPane(bPage, 'Deals');
        const acceptBtn = bPage.locator('#tradeOffersList [data-game-action="accept-trade-offer"]').first();
        await expect(acceptBtn).toBeVisible({ timeout: 5000 });
        await Promise.all([actionSaved(bPage), acceptBtn.click()]);

        // House rule vote: Alice proposes Pass GO $300 -> Bob sees vote dot on Rules pill & approves
        await aPage.click('#rules-btn');
        const aPane = aPage.locator('#ruleProposalsPane');
        await aPane.locator('[data-game-action="rule-start"]').click();
        await expect(aPage.locator('#ruleValueInput')).toHaveValue('250');
        await aPane.locator('[data-game-action="rule-adjust"][data-delta="1"]').click();
        await aPane.locator('[data-game-action="rule-review"]').click();
        await Promise.all([actionSaved(aPage), aPane.locator('[data-game-action="rule-send"]').click()]);

        const bobRules = bPage.locator('#rules-btn');
        await expect(bobRules).toHaveClass(/has-vote/, { timeout: 5000 });
        await bobRules.click();
        await Promise.all([actionSaved(bPage), bPage.locator('#ruleProposalsPane [data-game-action="rule-vote"][data-approve="true"]').click()]);
        await expect(aPane.locator('.house-rule').first()).toContainText('$300', { timeout: 5000 });
        const saved = await apiJson(request, 'get', `${BASE_API}/games/${game.id}`, { headers: { Authorization: `Bearer ${alice.token}` } });
        expect(saved.game_state.settings.passGoAmount).toBe(300);

        await aCtx.close();
        await bCtx.close();
    });
});
