'use strict';

// Core game rules: movement, jail, doubles, cards, rent, bankruptcy liquidation,
// corporation insolvency, cash ledger, host controls, and property auctions.

const {
    MONOPOLY_PROPERTIES,
    applyAction,
    calculateNetWorth,
    normalizeState,
} = require('../../domain/gameRules');
const { listLegalActions } = require('../../domain/actionCatalog');

const GO_TO_JAIL_CARD = { id: 'cc-6', text: 'Go to Jail. Do not pass GO.', action: { type: 'go_to_jail' } };
const BACK_3_CARD = { id: 'ch-8', text: 'Go Back 3 Spaces.', action: { type: 'back_3' } };

function makePlayer(userId, name, overrides = {}) {
    return {
        userId, name, cash: 1500, position: 0, bankrupt: false, inJail: false, jailTurns: 0,
        hasGetOutOfJailCard: false, doubleCount: 0, diceRolled: false, properties: [], corporations: [], debts: [],
        ...overrides,
    };
}

function makeState(overrides = {}) {
    return normalizeState({
        currentPlayerIndex: 0,
        players: [makePlayer('alice', 'Alice'), makePlayer('bob', 'Bob')],
        properties: MONOPOLY_PROPERTIES.map((prop, i) => ({ ...prop, id: `prop-${i}`, ownerId: null, ownerName: null, houses: 0 })),
        corporations: [], marketOffers: [], gameLog: [],
        settings: { passGoAmount: 200, startingCash: 1500, interestRate: 5 },
        chanceCards: [], communityChestCards: [], lastDiceRoll: null, lastCardDrawn: null, ended: false,
        ...overrides,
    });
}

function ownProperty(state, propertyId, ownerId = 'bob', ownerName = 'Bob') {
    Object.assign(state.properties.find(p => p.id === propertyId), { ownerId, ownerName });
}

const findPlayer = (state, id) => state.players.find(p => p.userId === id);

describe('IPO equity, treasury sales, and special rents', () => {
    test('IPO gives founder all shares (trade-only); legacy 0-founder corps repair', () => {
        const state = makeState();
        ownProperty(state, 'prop-0', 'alice', 'Alice');
        const created = applyAction(state, 'alice', { type: 'create_ipo', payload: { ticker: 'BRWN', totalShares: 12, assetIds: ['prop-0'] } });
        const corp = created.state.corporations[0];
        expect(corp).toMatchObject({ shareholders: [{ userId: 'alice', name: 'Alice', shares: 12 }], availableShares: 0, treasuryShares: 0 });
        expect(corp.pricePerShare).toBeUndefined();
        expect(findPlayer(created.state, 'alice').corporations[0]).toMatchObject({ sharesOwned: 12, shareValue: 5 });

        created.state.currentPlayerIndex = 1;
        expect(() => applyAction(created.state, 'bob', { type: 'buy_shares', payload: { corpId: corp.id, shares: 3 } })).toThrow(/make them an offer in the Market/);

        const offered = applyAction(created.state, 'bob', {
            type: 'propose_trade',
            payload: { player1Id: 'bob', player2Id: 'alice', player1Cash: 150, player2Cash: 0, player1AssetIds: [], player2AssetIds: [], player2Shares: [{ corpId: corp.id, shares: 3 }] },
        });
        const bought = applyAction(offered.state, 'alice', { type: 'accept_trade', payload: { offerId: offered.state.marketOffers[0].id } });
        expect(findPlayer(bought.state, 'alice').cash).toBe(1650);
        expect(findPlayer(bought.state, 'bob').cash).toBe(1350);
        expect(calculateNetWorth(bought.state, 'bob')).toBe(1365);

        const legacy = makeState({
            corporations: [{ id: 'corp-1', ticker: 'OLD', name: 'OLD Corporation', founderId: 'alice', founderName: 'Alice', chairmanId: 'alice', chairmanName: 'Alice', totalShares: 12, availableShares: 9, assets: [], shareholders: [{ userId: 'bob', name: 'Bob', shares: 3 }], debts: [], cash: 0 }],
        });
        expect(legacy.corporations[0].shareholders.find(h => h.userId === 'alice').shares).toBe(9);
        expect(legacy.corporations[0].availableShares).toBe(0);
    });

    test('treasury shares sell at NAV and $0-NAV treasury shares are refused', () => {
        const state = makeState({
            corporations: [{ id: 'corp-1', ticker: 'TRSY', name: 'TRSY Corporation', founderId: 'alice', founderName: 'Alice', chairmanId: 'alice', chairmanName: 'Alice', totalShares: 12, availableShares: 3, treasuryShares: 3, assets: [], shareholders: [{ userId: 'alice', name: 'Alice', shares: 9 }], debts: [], cash: 600, pricePerShare: 5 }],
        });
        const res = applyAction(state, 'alice', { type: 'buy_shares', payload: { corpId: 'corp-1', shares: 2 } });
        expect(findPlayer(res.state, 'alice').cash).toBe(1400);
        expect(res.state.corporations[0]).toMatchObject({ cash: 700, treasuryShares: 1, availableShares: 1 });
        expect(res.events.find(e => e.type === 'share_purchase').data).toMatchObject({ pricePerShare: 50, treasuryProceeds: 100 });

        const zero = makeState({
            corporations: [{ id: 'corp-1', ticker: 'ZERO', name: 'ZERO Corporation', founderId: 'alice', founderName: 'Alice', chairmanId: 'alice', chairmanName: 'Alice', totalShares: 10, availableShares: 2, treasuryShares: 2, assets: [], shareholders: [{ userId: 'alice', name: 'Alice', shares: 8 }], debts: [], cash: 0 }],
        });
        expect(() => applyAction(zero, 'alice', { type: 'buy_shares', payload: { corpId: 'corp-1', shares: 1 } })).toThrow(/worth \$0/);
    });

    test('corporation rent goes to treasury; Chance nearest utility (10x) & railroad (2x)', () => {
        const corpState = makeState({
            players: [makePlayer('alice', 'Alice', { position: 39 }), makePlayer('bob', 'Bob')],
            corporations: [{ id: 'corp-1', ticker: 'MBS', name: 'MBS Corporation', founderId: 'bob', founderName: 'Bob', chairmanId: 'bob', chairmanName: 'Bob', totalShares: 8, availableShares: 8, assets: [{ id: 'prop-0', name: 'Mediterranean Avenue', value: 60, color: 'Brown' }], shareholders: [], debts: [], cash: 0 }],
        });
        ownProperty(corpState, 'prop-0', 'corp-1', '[MBS]');
        const corpRent = applyAction(corpState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 1] });
        expect(corpRent.state.players[0]).toMatchObject({ position: 1, cash: 1698 });
        expect(corpRent.state.corporations[0].cash).toBe(2);

        const utilState = makeState({ chanceCards: [{ id: 'legacy-ch-4', text: 'Advance to nearest Utility.', action: { type: 'advance_nearest', nearestType: 'utility' } }] });
        ownProperty(utilState, 'prop-6');
        const utilRes = applyAction(utilState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [3, 4] });
        expect(utilRes.state.players[0]).toMatchObject({ position: 12, cash: 1430 });
        expect(utilRes.state.players[1].cash).toBe(1570);

        const rrState = makeState({ chanceCards: [{ id: 'ch-5', text: 'Advance to nearest Railroad.', action: { type: 'advance_nearest', nearestType: 'railroad', rentMultiplier: 2 } }] });
        ownProperty(rrState, 'prop-16');
        const rrRes = applyAction(rrState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [3, 4] });
        expect(rrRes.state.players[0]).toMatchObject({ position: 15, cash: 1450 });
        expect(rrRes.state.players[1].cash).toBe(1550);
    });
});

describe('creditor claims, doubles, and bankruptcy liquidation', () => {
    test('unaffordable rent creates a creditor claim that can be settled before end_turn', () => {
        const state = makeState({ players: [makePlayer('alice', 'Alice', { cash: 20, position: 36 }), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')] });
        ownProperty(state, 'prop-26', 'bob', 'Bob');
        const rolled = applyAction(state, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 2] });
        expect(findPlayer(rolled.state, 'alice').cash).toBe(0);
        expect(findPlayer(rolled.state, 'bob').cash).toBe(1520);
        expect(rolled.state.bankruptcyClaims.alice).toMatchObject({ creditorId: 'bob', creditorType: 'player', amountOwed: 50, paidAmount: 20, unpaidAmount: 30 });

        findPlayer(rolled.state, 'alice').cash = 30;
        const ended = applyAction(rolled.state, 'alice', { type: 'end_turn', payload: {} });
        expect(findPlayer(ended.state, 'alice')).toMatchObject({ bankrupt: false, cash: 0 });
        expect(findPlayer(ended.state, 'bob').cash).toBe(1550);
        expect(ended.state.bankruptcyClaims.alice).toBeUndefined();
        expect(ended.events.some(e => e.type === 'bankruptcy_claim_settled' && e.data.creditor === 'Bob')).toBe(true);
    });

    test('doubles onto unaffordable rent: re-roll settles if raised, else refuses roll & end_turn bankrupts', () => {
        const setup = () => {
            const s = makeState({ players: [makePlayer('alice', 'Alice', { cash: 20, position: 37 }), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')] });
            ownProperty(s, 'prop-26', 'bob', 'Bob');
            return applyAction(s, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 1] }).state;
        };
        const settledState = setup();
        findPlayer(settledState, 'alice').cash = 100;
        const rolled = applyAction(settledState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [2, 3] });
        expect(rolled.state.bankruptcyClaims.alice).toBeUndefined();
        expect(findPlayer(rolled.state, 'alice')).toMatchObject({ position: 4, cash: 70 }); // 100 - 30 + 200 - 200
        expect(rolled.events.findIndex(e => e.type === 'bankruptcy_claim_settled')).toBeLessThan(rolled.events.findIndex(e => e.type === 'dice_roll'));

        const unpaidState = setup();
        expect(() => applyAction(unpaidState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [2, 3] })).toThrow('raise $30 more');
        const bankrupt = applyAction(unpaidState, 'alice', { type: 'end_turn', payload: {} });
        expect(findPlayer(bankrupt.state, 'alice').bankrupt).toBe(true);
        expect(bankrupt.state.currentPlayerIndex).toBe(1);

        // Paid doubles still requires rolling again before end_turn.
        const paid = makeState({ players: [makePlayer('alice', 'Alice', { position: 37 }), makePlayer('bob', 'Bob')] });
        ownProperty(paid, 'prop-26', 'bob', 'Bob');
        const afterDoubles = applyAction(paid, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 1] }).state;
        expect(() => applyAction(afterDoubles, 'alice', { type: 'end_turn', payload: {} })).toThrow('Roll the dice before ending your turn.');
    });

    test('rent bankruptcy transfers properties & shares to player creditor or properties to corp creditor', () => {
        // Player creditor
        const pState = makeState({
            players: [makePlayer('alice', 'Alice', { cash: 20, position: 36 }), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')],
            corporations: [{ id: 'corp-1', ticker: 'MBS', name: 'MBS Corporation', founderId: 'alice', founderName: 'Alice', chairmanId: 'alice', chairmanName: 'Alice', totalShares: 8, availableShares: 5, treasuryShares: 5, assets: [], shareholders: [{ userId: 'alice', name: 'Alice', shares: 2 }, { userId: 'bob', name: 'Bob', shares: 1 }], debts: [], cash: 0, chairmanVotes: [] }],
        });
        ownProperty(pState, 'prop-26', 'bob', 'Bob');
        ownProperty(pState, 'prop-0', 'alice', 'Alice');
        pState.properties.find(p => p.id === 'prop-0').houses = 2;
        const pEnd = applyAction(applyAction(pState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 2] }).state, 'alice', { type: 'end_turn', payload: {} });
        expect(findPlayer(pEnd.state, 'alice').bankrupt).toBe(true);
        expect(pEnd.state.properties.find(p => p.id === 'prop-0')).toMatchObject({ ownerId: 'bob', houses: 0 });
        expect(pEnd.state.corporations[0].chairmanId).toBe('bob');
        expect(pEnd.state.corporations[0].shareholders.find(h => h.userId === 'bob').shares).toBe(3);

        // Corporation creditor
        const cState = makeState({
            players: [makePlayer('alice', 'Alice', { cash: 20, position: 36 }), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')],
            corporations: [{ id: 'corp-1', ticker: 'MBS', name: 'MBS Corporation', founderId: 'bob', founderName: 'Bob', chairmanId: 'bob', chairmanName: 'Bob', totalShares: 8, availableShares: 8, assets: [{ id: 'prop-26', name: 'Boardwalk', value: 400, color: 'Dark Blue' }], shareholders: [], debts: [], cash: 0, chairmanVotes: [] }],
        });
        ownProperty(cState, 'prop-26', 'corp-1', '[MBS]');
        ownProperty(cState, 'prop-0', 'alice', 'Alice');
        cState.properties.find(p => p.id === 'prop-0').houses = 2;
        const cEnd = applyAction(applyAction(cState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 2] }).state, 'alice', { type: 'end_turn', payload: {} });
        expect(cEnd.state.corporations[0].cash).toBe(20);
        expect(cEnd.state.properties.find(p => p.id === 'prop-0')).toMatchObject({ ownerId: 'corp-1', ownerName: '[MBS]', houses: 0 });
        expect(cEnd.events.some(e => e.type === 'bankruptcy_liquidation' && e.data.assetDestinationType === 'corporation')).toBe(true);
    });

    test('bank bankruptcy releases assets, returns shares, reassigns chairman, and cancels only bankrupt offers', () => {
        const state = makeState({
            players: [makePlayer('alice', 'Alice', { cash: -5, diceRolled: true, debts: [{ id: 'debt-1', principal: 100, interestRate: 5 }] }), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')],
            corporations: [{
                id: 'corp-1', ticker: 'MBS', name: 'MBS Corporation', founderId: 'alice', founderName: 'Alice', chairmanId: 'alice', chairmanName: 'Alice',
                totalShares: 8, availableShares: 1, treasuryShares: 1, assets: [], debts: [], cash: 0,
                shareholders: [{ userId: 'alice', name: 'Alice', shares: 3 }, { userId: 'bob', name: 'Bob', shares: 2 }, { userId: 'carol', name: 'Carol', shares: 2 }],
                chairmanVotes: [{ id: 'vote-1', type: 'chairman', status: 'open', candidateUserId: 'carol', candidateName: 'Carol', supporters: [{ userId: 'alice', name: 'Alice' }], createdBy: 'alice', createdAt: '2026-01-01T00:00:00.000Z' }],
            }],
            marketOffers: [
                { id: 'offer-ab', status: 'pending', proposedById: 'alice', proposedByName: 'Alice', recipientId: 'bob', recipientName: 'Bob', player1Id: 'alice', player1Name: 'Alice', player2Id: 'bob', player2Name: 'Bob', player1Cash: 10, player2Cash: 0, player1AssetIds: [], player2AssetIds: [], createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2999-01-01T00:00:00.000Z' },
                { id: 'offer-bc', status: 'pending', proposedById: 'bob', proposedByName: 'Bob', recipientId: 'carol', recipientName: 'Carol', player1Id: 'bob', player1Name: 'Bob', player2Id: 'carol', player2Name: 'Carol', player1Cash: 20, player2Cash: 0, player1AssetIds: [], player2AssetIds: [], createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2999-01-01T00:00:00.000Z' },
            ],
        });
        ownProperty(state, 'prop-0', 'alice', 'Alice');
        state.properties.find(p => p.id === 'prop-0').houses = 3;

        const res = applyAction(state, 'alice', { type: 'end_turn', payload: {} });
        expect(findPlayer(res.state, 'alice')).toMatchObject({ bankrupt: true, debts: [] });
        expect(res.state.properties.find(p => p.id === 'prop-0')).toMatchObject({ ownerId: null, houses: 0 });
        expect(res.state.corporations[0]).toMatchObject({ availableShares: 4, chairmanId: 'bob' });
        expect(res.state.corporations[0].chairmanVotes[0]).toMatchObject({ status: 'closed', closeReason: 'bankruptcy' });
        expect(res.state.marketOffers.find(o => o.id === 'offer-ab')).toMatchObject({ status: 'canceled', cancelReason: 'bankruptcy' });
        expect(res.state.marketOffers.find(o => o.id === 'offer-bc').status).toBe('pending');
    });

    test.each([
        ['forced jail bail', { cash: 25, position: 10, inJail: true, jailTurns: 2 }, {}, [1, 2], -25],
        ['income tax', { cash: 100, position: 1 }, {}, [1, 2], -100],
        ['chance card payment', { cash: 10, position: 4 }, { chanceCards: [{ id: 'ch-pay', text: 'Pay $15.', action: { type: 'pay', amount: 15 } }] }, [1, 2], -5],
        ['matured unpaid loan', { cash: 0, diceRolled: true, debts: [{ id: 'd1', principal: 100, interestRate: 5, termTurns: 5, turnsRemaining: 1 }] }, {}, null, -105],
    ])('bank-return bankruptcy triggered by %s', (_, aliceOverrides, stateOverrides, dice, expectedCash) => {
        const state = makeState({ players: [makePlayer('alice', 'Alice', aliceOverrides), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')], ...stateOverrides });
        ownProperty(state, 'prop-0', 'alice', 'Alice');
        state.properties.find(p => p.id === 'prop-0').houses = 1;
        const mid = dice ? applyAction(state, 'alice', { type: 'roll_dice', payload: {} }, { dice }).state : state;
        const ended = applyAction(mid, 'alice', { type: 'end_turn', payload: {} });
        expect(findPlayer(ended.state, 'alice')).toMatchObject({ bankrupt: true, cash: expectedCash, debts: [] });
        expect(ended.state.properties.find(p => p.id === 'prop-0')).toMatchObject({ ownerId: null, houses: 0 });
        expect(ended.events.some(e => e.type === 'bankruptcy_liquidation' && e.data.assetDestinationType === 'bank')).toBe(true);
    });

    test('corporation insolvency wipes assets/shares/votes and blocks all actions', () => {
        const state = makeState({
            players: [makePlayer('alice', 'Alice', { diceRolled: true }), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')],
            corporations: [{
                id: 'corp-1', ticker: 'MBS', name: 'MBS Corporation', founderId: 'alice', founderName: 'Alice', chairmanId: 'alice', chairmanName: 'Alice',
                totalShares: 8, availableShares: 5, treasuryShares: 5, assets: [{ id: 'prop-0', name: 'Mediterranean Ave', value: 60, color: 'Brown' }],
                shareholders: [{ userId: 'bob', name: 'Bob', shares: 2 }, { userId: 'carol', name: 'Carol', shares: 1 }],
                debts: [{ id: 'cd1', principal: 100, interestRate: 5, termTurns: 5, turnsRemaining: 1, issuerType: 'corporation' }],
                cash: 1, chairmanVotes: [{ id: 'vote-1', type: 'chairman', status: 'open', candidateUserId: 'bob', candidateName: 'Bob', supporters: [{ userId: 'bob', name: 'Bob' }], createdBy: 'bob', createdAt: '2026-01-01T00:00:00.000Z' }],
            }],
        });
        ownProperty(state, 'prop-0', 'corp-1', '[MBS]');
        state.properties.find(p => p.id === 'prop-0').houses = 3;

        const res = applyAction(state, 'alice', { type: 'end_turn', payload: {} });
        const corp = res.state.corporations[0];
        expect(corp).toMatchObject({ insolvent: true, status: 'insolvent', cash: 0, assets: [], debts: [], shareholders: [], availableShares: 0, treasuryShares: 0, chairmanId: null });
        expect(corp.chairmanVotes[0]).toMatchObject({ status: 'closed', closeReason: 'corporation_insolvent' });
        expect(res.state.properties.find(p => p.id === 'prop-0')).toMatchObject({ ownerId: null, houses: 0 });
        expect(res.events.find(e => e.type === 'corporation_insolvent').data).toMatchObject({ ticker: 'MBS', cashBeforeReset: -104, closedVotes: 1 });

        for (const action of [
            { type: 'buy_shares', payload: { corpId: 'corp-1', shares: 1 } },
            { type: 'issue_debt', payload: { issuerType: 'corporation', corpId: 'corp-1', amount: 100 } },
            { type: 'change_chairman', payload: { corpId: 'corp-1', candidateUserId: 'bob' } },
            { type: 'propose_chairman_vote', payload: { corpId: 'corp-1', candidateUserId: 'bob' } },
            { type: 'support_chairman_vote', payload: { corpId: 'corp-1', voteId: 'vote-1' } },
        ]) {
            expect(() => applyAction(res.state, 'alice', action)).toThrow('That company went bust.');
        }
    });
});

describe('jail rules, cash ledger, host controls, and auctions', () => {
    test('jail mechanics: doubles exit consumes roll, card is manual, fine/card release before move roll', () => {
        const dblState = makeState({ players: [makePlayer('alice', 'Alice', { position: 10, inJail: true, jailTurns: 1 }), makePlayer('bob', 'Bob')] });
        const dbl = applyAction(dblState, 'alice', { type: 'roll_dice', payload: {} }, { dice: [2, 2] });
        expect(findPlayer(dbl.state, 'alice')).toMatchObject({ inJail: false, position: 14, diceRolled: true, doubleCount: 0 });
        expect(() => applyAction(dbl.state, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 1] })).toThrow("You've already rolled.");

        // Rolling doesn't auto-consume GOOJF card.
        const keepCard = applyAction(makeState({ players: [makePlayer('alice', 'Alice', { position: 10, inJail: true, hasGetOutOfJailCard: true }), makePlayer('bob', 'Bob')] }), 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 2] });
        expect(findPlayer(keepCard.state, 'alice')).toMatchObject({ inJail: true, jailTurns: 1, hasGetOutOfJailCard: true, diceRolled: true });

        // Pay fine then roll
        const paid = applyAction(makeState({ players: [makePlayer('alice', 'Alice', { cash: 40, position: 10, inJail: true, jailTurns: 2 }), makePlayer('bob', 'Bob')], communityChestCards: [{ id: 'cc', text: '+20', action: { type: 'collect', amount: 20 } }] }), 'alice', { type: 'pay_jail_fine', payload: {} });
        expect(findPlayer(paid.state, 'alice')).toMatchObject({ inJail: false, cash: -10, diceRolled: false });
        expect(applyAction(paid.state, 'alice', { type: 'roll_dice', payload: {} }, { dice: [3, 4] }).state.players[0].position).toBe(17);

        // Use card then roll; missing card throws
        const used = applyAction(makeState({ players: [makePlayer('alice', 'Alice', { position: 10, inJail: true, hasGetOutOfJailCard: true }), makePlayer('bob', 'Bob')] }), 'alice', { type: 'use_get_out_of_jail_card', payload: {} });
        expect(findPlayer(used.state, 'alice')).toMatchObject({ inJail: false, hasGetOutOfJailCard: false, diceRolled: false });
        expect(applyAction(used.state, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 3] }).state.players[0].position).toBe(14);
        expect(() => applyAction(makeState({ players: [makePlayer('alice', 'Alice', { position: 10, inJail: true }), makePlayer('bob', 'Bob')] }), 'alice', { type: 'use_get_out_of_jail_card', payload: {} })).toThrow("You don't have a Get Out of Jail Free card.");
    });

    test('Go to Jail on doubles (direct, card, Back 3 -> CC) ends turn and offers choice next turn', () => {
        // Community Chest Go to Jail after doubles
        let s = applyAction(makeState({ communityChestCards: [GO_TO_JAIL_CARD] }), 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 1] }).state;
        expect(findPlayer(s, 'alice')).toMatchObject({ inJail: true, position: 10, diceRolled: true });
        expect(() => applyAction(s, 'alice', { type: 'pay_jail_fine', payload: {} })).toThrow('Pay the fine or use a card before you roll.');
        s = applyAction(s, 'alice', { type: 'end_turn', payload: {} }).state;
        s = applyAction(s, 'bob', { type: 'roll_dice', payload: {} }, { dice: [1, 2] }).state;
        s = applyAction(s, 'bob', { type: 'end_turn', payload: {} }).state;
        expect(findPlayer(applyAction(s, 'alice', { type: 'pay_jail_fine', payload: {} }).state, 'alice')).toMatchObject({ inJail: false, cash: 1450 });

        // Chance Back 3 onto CC Go to Jail after doubles
        const back3 = applyAction(makeState({ players: [makePlayer('alice', 'Alice', { position: 30 }), makePlayer('bob', 'Bob')], chanceCards: [BACK_3_CARD], communityChestCards: [GO_TO_JAIL_CARD] }), 'alice', { type: 'roll_dice', payload: {} }, { dice: [3, 3] }).state;
        expect(findPlayer(back3, 'alice')).toMatchObject({ inJail: true, diceRolled: true });

        // Doubles wording in log: Go to Jail square vs normal doubles
        const gtj = applyAction(makeState({ players: [makePlayer('alice', 'Alice', { position: 26 }), makePlayer('bob', 'Bob')] }), 'alice', { type: 'roll_dice', payload: {} }, { dice: [2, 2] });
        expect(gtj.state.gameLog.some(e => e.message.includes('roll again'))).toBe(false);
        const normalDbl = applyAction(makeState(), 'alice', { type: 'roll_dice', payload: {} }, { dice: [3, 3] });
        expect(normalDbl.state.gameLog.some(e => e.message.includes('(doubles - roll again!)'))).toBe(true);
    });

    test('cash ledger tracks tax, rent, cards by turn and prunes older turns', () => {
        let state = makeState({ chanceCards: [{ id: 'ch-x', text: 'Bank pays you dividend of $50.', action: { type: 'collect', amount: 50 } }] });
        ownProperty(state, 'prop-1', 'alice', 'Alice');
        state = applyAction(state, 'alice', { type: 'roll_dice', payload: {} }, { dice: [1, 3] }).state; // Income Tax
        state = applyAction(state, 'alice', { type: 'end_turn', payload: {} }).state;
        state = applyAction(state, 'bob', { type: 'roll_dice', payload: {} }, { dice: [1, 2] }).state; // Baltic Ave
        state = applyAction(state, 'bob', { type: 'end_turn', payload: {} }).state;
        expect(state.turnStarts.alice).toEqual({ previous: 1, current: 3 });
        expect(state.cashLedger.find(e => e.kind === 'tax')).toMatchObject({ turn: 1, fromId: 'alice', note: 'Income Tax' });
        expect(state.cashLedger.find(e => e.kind === 'rent')).toMatchObject({ turn: 2, fromId: 'bob', toId: 'alice', amount: 4 });

        const cardState = applyAction(makeState({ chanceCards: [{ id: 'ch-x', text: 'Bank pays you dividend of $50.', action: { type: 'collect', amount: 50 } }] }), 'alice', { type: 'roll_dice', payload: {} }, { dice: [3, 4] }).state;
        expect(cardState.cashLedger.at(-1)).toMatchObject({ kind: 'card', toId: 'alice', amount: 50, note: 'Chance: Bank pays you dividend of $50.' });

        let pruneState = makeState();
        for (let t = 0; t < 6; t++) {
            const mover = t % 2 === 0 ? 'alice' : 'bob';
            findPlayer(pruneState, mover).position = 0;
            pruneState = applyAction(pruneState, mover, { type: 'roll_dice', payload: {} }, { dice: [1, 3] }).state;
            pruneState = applyAction(pruneState, mover, { type: 'end_turn', payload: {} }).state;
        }
        expect(pruneState.turnStarts.bob.previous).toBe(4);
        expect(Math.min(...pruneState.cashLedger.map(e => e.turn))).toBe(4);
    });

    test('host controls: spectator host, pause/resume blocking, and ending paused game', () => {
        const state = makeState();
        const spectatePaused = applyAction(state, 'watcher', { type: 'host_pause_game', payload: {} }, { hostId: 'watcher' });
        expect(spectatePaused.state).toMatchObject({ paused: true, pause: expect.objectContaining({ pausedByName: 'Host' }) });
        expect(() => applyAction(state, 'watcher', { type: 'roll_dice', payload: {} }, { hostId: 'watcher' })).toThrow("You're not in this game.");
        expect(() => applyAction(state, 'stranger', { type: 'host_pause_game', payload: {} }, { hostId: 'watcher' })).toThrow("You're not in this game.");

        state.players[0].diceRolled = true;
        const paused = applyAction(state, 'alice', { type: 'host_pause_game', payload: { reason: 'Break' } }, { hostId: 'alice' });
        expect(() => applyAction(paused.state, 'alice', { type: 'end_turn', payload: {} }, { hostId: 'alice' })).toThrow('The game is paused.');
        expect(() => applyAction(paused.state, 'bob', { type: 'host_resume_game', payload: {} }, { hostId: 'alice' })).toThrow('Only the host can do that.');
        const resumed = applyAction(paused.state, 'alice', { type: 'host_resume_game', payload: {} }, { hostId: 'alice' });
        expect(resumed.state).toMatchObject({ paused: false, pause: null });
        expect(resumed.state.pauseHistory[0].reason).toBe('Break');

        const ended = applyAction(paused.state, 'alice', { type: 'host_end_game', payload: {} }, { hostId: 'alice' });
        expect(ended.state).toMatchObject({ ended: true, paused: false, pause: null });
        expect(ended.state.pauseHistory[0].closeReason).toBe('game_ended');
    });

    test('property auctions: bid/pass settlement, no-sale, timeout, host cancel, guards, and doubles', () => {
        const auctionBase = () => makeState({ players: [makePlayer('alice', 'Alice', { position: 1, diceRolled: true }), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')], lastDiceRoll: [3, 4] });
        const start = (s = auctionBase()) => applyAction(s, 'alice', { type: 'start_auction', payload: {} });

        // Normal bid + pass settlement & blocking normal actions
        const started = start();
        expect(started.state.auction).toMatchObject({ status: 'open', propertyId: 'prop-0', currentBid: 0 });
        expect(() => applyAction(started.state, 'alice', { type: 'end_turn', payload: {} })).toThrow('Finish the auction first.');
        const bid = applyAction(started.state, 'bob', { type: 'place_bid', payload: { amount: 75 } });
        expect(() => applyAction(bid.state, 'bob', { type: 'pass_auction', payload: {} })).toThrow("You have the high bid, so you can't pass.");
        expect(() => applyAction(bid.state, 'carol', { type: 'place_bid', payload: { amount: 75 } })).toThrow('Bid higher than the current bid.');
        expect(() => applyAction(bid.state, 'carol', { type: 'place_bid', payload: { amount: 2000 } })).toThrow('Not enough cash');
        const sold = applyAction(applyAction(bid.state, 'alice', { type: 'pass_auction', payload: {} }).state, 'carol', { type: 'pass_auction', payload: {} });
        expect(sold.state.auction).toMatchObject({ status: 'sold', winnerId: 'bob' });
        expect(findPlayer(sold.state, 'bob').cash).toBe(1425);

        // Instant settle when everyone else already passed before first bid
        let s2 = applyAction(applyAction(start().state, 'alice', { type: 'pass_auction', payload: {} }).state, 'carol', { type: 'pass_auction', payload: {} }).state;
        s2 = applyAction(s2, 'bob', { type: 'place_bid', payload: { amount: 25 } }).state;
        expect(s2.auction.status).toBe('sold');
        expect(s2.properties.find(p => p.id === 'prop-0').ownerId).toBe('bob');

        // All pass -> no_sale; timeout with/without bid; host cancel vs non-host 403
        const noSale = applyAction(applyAction(applyAction(start().state, 'alice', { type: 'pass_auction', payload: {} }).state, 'bob', { type: 'pass_auction', payload: {} }).state, 'carol', { type: 'pass_auction', payload: {} });
        expect(noSale.state.auction.status).toBe('no_sale');

        const toNoBid = start().state;
        toNoBid.auction.expiresAt = '2000-01-01T00:00:00.000Z';
        expect(applyAction(toNoBid, 'alice', { type: 'end_turn', payload: {} }).state.auction).toMatchObject({ status: 'no_sale', closeReason: 'timeout' });

        const toWithBid = applyAction(start().state, 'bob', { type: 'place_bid', payload: { amount: 75 } }).state;
        toWithBid.auction.expiresAt = '2000-01-01T00:00:00.000Z';
        expect(applyAction(toWithBid, 'alice', { type: 'end_turn', payload: {} }).state.auction).toMatchObject({ status: 'sold', closeReason: 'timeout', winnerId: 'bob' });

        const cancelable = start().state;
        expect(() => applyAction(cancelable, 'bob', { type: 'host_cancel_auction', payload: {} }, { hostId: 'alice' })).toThrow('Only the host can do that.');
        expect(applyAction(cancelable, 'alice', { type: 'host_cancel_auction', payload: {} }, { hostId: 'alice' }).state.auction).toMatchObject({ status: 'canceled', cancelReason: 'host' });

        // Doubles allows buy or auction before rolling again; unrolled starting square cannot be bought/auctioned
        const unrolled = makeState({ players: [makePlayer('alice', 'Alice', { position: 1 }), makePlayer('bob', 'Bob')] });
        expect(() => applyAction(unrolled, 'alice', { type: 'buy_property', payload: {} })).toThrow('Roll the dice before buying a property.');
        expect(() => applyAction(unrolled, 'alice', { type: 'start_auction', payload: {} })).toThrow('Roll the dice before starting an auction.');
        const dblLand = applyAction(makeState({ players: [makePlayer('alice', 'Alice'), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')] }), 'alice', { type: 'roll_dice', payload: {} }, { dice: [3, 3] }).state;
        expect(listLegalActions(dblLand, 'alice').map(a => a.type)).toEqual(expect.arrayContaining(['buy_property', 'start_auction', 'roll_dice']));
        expect(applyAction(dblLand, 'alice', { type: 'buy_property', payload: {} }).state.properties.find(p => p.name === 'Oriental Avenue').ownerId).toBe('alice');
        expect(applyAction(dblLand, 'alice', { type: 'start_auction', payload: {} }).state.auction.propertyName).toBe('Oriental Avenue');
    });
});
