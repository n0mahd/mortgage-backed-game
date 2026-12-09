'use strict';

// Whoever runs an LLC can put more of their own properties into it. With other
// shareholders, the runner can take whole new shares priced at the current
// value per share (rounded to the nearest share, with no cap on the share
// count); otherwise the property is a gift that raises every share's value. The
// same goes for cash paid into the corporation (manual_payment with toCorpId).

const {
    MONOPOLY_PROPERTIES,
    applyAction,
    normalizeState,
    calculateNetWorth,
    GameRuleError,
} = require('../../domain/gameRules');

// Atlantic, Ventnor, Marvin Gardens, Reading and Pennsylvania Railroads: $1,200.
const MBS_ASSETS = ['prop-17', 'prop-18', 'prop-20', 'prop-9', 'prop-16'];
const ILLINOIS = 'prop-15'; // $240
const KENTUCKY = 'prop-13'; // $220
const MEDITERRANEAN = 'prop-0'; // $60
const ORANGE = ['prop-10', 'prop-11', 'prop-12'];

function makeState() {
    return normalizeState({
        currentPlayerIndex: 0,
        players: [player('alice', 'Alice'), player('bob', 'Bob')],
        properties: MONOPOLY_PROPERTIES.map((prop, index) => ({ ...prop, id: `prop-${index}`, ownerId: null, ownerName: null, houses: 0 })),
        corporations: [],
        marketOffers: [],
        gameLog: [],
        settings: { passGoAmount: 200, startingCash: 1500, interestRate: 5 },
        chanceCards: [],
        communityChestCards: [],
        lastDiceRoll: null,
        lastCardDrawn: null,
        ended: false,
    });
}

function player(userId, name) {
    return {
        userId, name, cash: 1500, position: 0, bankrupt: false, inJail: false, jailTurns: 0,
        hasGetOutOfJailCard: false, doubleCount: 0, diceRolled: false, properties: [], corporations: [], debts: [],
    };
}

function own(state, ids, ownerId, ownerName) {
    ids.forEach(id => {
        const prop = state.properties.find(p => p.id === id);
        prop.ownerId = ownerId;
        prop.ownerName = ownerName;
    });
    return state;
}

// Alice founds MBS ($1,200, 10 shares) and holds `aliceShares`; Bob holds the rest.
function mbsState({ totalShares = 10, aliceShares = 7 } = {}) {
    let state = own(makeState(), [...MBS_ASSETS, ILLINOIS, KENTUCKY, MEDITERRANEAN], 'alice', 'Alice');
    state = applyAction(state, 'alice', {
        type: 'create_ipo',
        payload: { ticker: 'MBS', totalShares: 10, assetIds: MBS_ASSETS },
    }).state;
    const corp = state.corporations[0];
    corp.totalShares = totalShares;
    const bobShares = totalShares - aliceShares;
    corp.shareholders = [{ userId: 'alice', name: 'Alice', shares: aliceShares }];
    if (bobShares > 0) corp.shareholders.push({ userId: 'bob', name: 'Bob', shares: bobShares });
    return state;
}

function add(state, actorId, payload) {
    return applyAction(state, actorId, {
        type: 'add_to_corporation',
        payload: { corpId: state.corporations[0].id, ...payload },
    });
}

function sharesOf(corp, userId) {
    return corp.shareholders.find(holder => holder.userId === userId)?.shares || 0;
}

function expectRefused(fn, message) {
    let error = null;
    try { fn(); } catch (err) { error = err; }
    expect(error).toBeInstanceOf(GameRuleError);
    expect(error.message).toMatch(message);
}

describe('adding properties to an existing corporation', () => {
    test('new shares are priced at the current value per share, so the other holders keep their value', () => {
        const state = mbsState();
        const bobBefore = calculateNetWorth(state, 'bob');
        const { state: after, events } = add(state, 'alice', { assetIds: [ILLINOIS], issueShares: true });
        const corp = after.corporations[0];
        // $240 at $120 a share is 2 shares.
        expect(corp.totalShares).toBe(12);
        expect(sharesOf(corp, 'alice')).toBe(9);
        expect(sharesOf(corp, 'bob')).toBe(3);
        expect(after.properties.find(p => p.id === ILLINOIS).ownerId).toBe(corp.id);
        expect(corp.assets.map(a => a.id)).toContain(ILLINOIS);
        expect(calculateNetWorth(after, 'bob')).toBeCloseTo(bobBefore);
        expect(events.map(e => e.type)).toContain('corporation_assets_added');
        expect(after.gameLog.map(entry => entry.message).join('\n')).toMatch(/Alice put Illinois Avenue into MBS and received 2 new shares \(MBS now has 12\)/);
    });

    test('new shares round up to the nearest whole share', () => {
        // $220 at $120 a share is 1.83, so 2 shares.
        const { state } = add(mbsState(), 'alice', { assetIds: [KENTUCKY], issueShares: true });
        expect(state.corporations[0].totalShares).toBe(12);
        expect(sharesOf(state.corporations[0], 'alice')).toBe(9);
    });

    test('new shares round down to the nearest whole share', () => {
        // 5 shares, so $240 a share.
        const { state } = add(mbsState({ totalShares: 5, aliceShares: 3 }), 'alice', { assetIds: [ILLINOIS, MEDITERRANEAN], issueShares: true });
        // $300 at $240 a share is 1.25, so 1 share.
        expect(state.corporations[0].totalShares).toBe(6);
        expect(sharesOf(state.corporations[0], 'alice')).toBe(4);
    });

    test('exactly half a share rounds up', () => {
        // Mediterranean ($60) at $120 a share is 0.5, so 1 share.
        const { state } = add(mbsState(), 'alice', { assetIds: [MEDITERRANEAN], issueShares: true });
        expect(sharesOf(state.corporations[0], 'alice')).toBe(8);
    });

    test('a property worth less than half a share gets no shares, but can still go in as a gift', () => {
        // 5 shares at $240: Mediterranean ($60) is a quarter of a share.
        const state = mbsState({ totalShares: 5, aliceShares: 3 });
        expectRefused(() => add(state, 'alice', { assetIds: [MEDITERRANEAN], issueShares: true }), /less than half a MBS share/);
        const bobBefore = calculateNetWorth(state, 'bob');
        const { state: after } = add(state, 'alice', { assetIds: [MEDITERRANEAN] });
        expect(after.corporations[0].totalShares).toBe(5);
        // Bob's 2 of 5 shares gain two fifths of $60.
        expect(calculateNetWorth(after, 'bob') - bobBefore).toBeCloseTo(24);
    });

    test('there is no 12-share cap: a contribution gets every share it is worth', () => {
        // 11 shares at ~$109: Illinois ($240) is worth 2.2, so 2 new shares.
        const { state } = add(mbsState({ totalShares: 11, aliceShares: 8 }), 'alice', { assetIds: [ILLINOIS], issueShares: true });
        expect(state.corporations[0].totalShares).toBe(13);
        expect(sharesOf(state.corporations[0], 'alice')).toBe(10);
    });

    test('there is no share cap: a corporation past 1,000,000 shares still issues new ones', () => {
        const { state } = add(mbsState({ totalShares: 999999, aliceShares: 900000 }), 'alice', { assetIds: [ILLINOIS], issueShares: true });
        expect(state.corporations[0].totalShares).toBe(1199999);
        expect(sharesOf(state.corporations[0], 'alice')).toBe(1100000);
        const { state: again } = add(state, 'alice', { assetIds: [KENTUCKY], issueShares: true });
        expect(again.corporations[0].totalShares).toBeGreaterThan(1199999);
    });

    test('an IPO can issue up to 12,000 shares', () => {
        const state = own(makeState(), [ILLINOIS, KENTUCKY], 'alice', 'Alice');
        const ipo = (shares, id) => applyAction(state, 'alice', { type: 'create_ipo', payload: { ticker: 'BIG', totalShares: shares, assetIds: [id] } });
        expect(ipo(12000, ILLINOIS).state.corporations[0].totalShares).toBe(12000);
        expectRefused(() => ipo(12001, KENTUCKY), /12,000 or fewer/);
    });

    test('a sole owner can take new shares, or just move the property in', () => {
        const state = mbsState({ totalShares: 10, aliceShares: 10 });
        const aliceBefore = calculateNetWorth(state, 'alice');
        const { state: withShares } = add(state, 'alice', { assetIds: [ILLINOIS], issueShares: true });
        expect(withShares.corporations[0].totalShares).toBe(12);
        expect(sharesOf(withShares.corporations[0], 'alice')).toBe(12);
        expect(calculateNetWorth(withShares, 'alice')).toBeCloseTo(aliceBefore);
        const { state: gift } = add(state, 'alice', { assetIds: [ILLINOIS] });
        expect(gift.corporations[0].totalShares).toBe(10);
        expect(calculateNetWorth(gift, 'alice')).toBeCloseTo(aliceBefore);
    });

    test('shares cannot be priced when the corporation is worth $0 or less', () => {
        const state = mbsState();
        state.corporations[0].debts.push({ id: 'debt-x', principal: 1500, interestRate: 5 });
        expectRefused(() => add(state, 'alice', { assetIds: [ILLINOIS], issueShares: true }), /can't be priced/);
    });

    test('only the player who runs the corporation can add to it', () => {
        const state = own(mbsState(), ['prop-21'], 'bob', 'Bob');
        state.currentPlayerIndex = 1;
        expectRefused(() => add(state, 'bob', { assetIds: ['prop-21'] }), /don't run MBS/);
    });

    test("also on another player's turn", () => {
        const state = mbsState();
        state.currentPlayerIndex = 1;
        const next = add(state, 'alice', { assetIds: [ILLINOIS] }).state;
        expect(next.properties.find(p => p.id === ILLINOIS).ownerId).toBe(next.corporations[0].id);
    });

    test('only properties you own', () => {
        const state = own(mbsState(), ['prop-21'], 'bob', 'Bob');
        expectRefused(() => add(state, 'alice', { assetIds: ['prop-21'] }), /you own/);
        expectRefused(() => add(state, 'alice', { assetIds: [] }), /Choose a property/);
    });

    test('an insolvent corporation cannot take property', () => {
        const state = mbsState();
        state.corporations[0].insolvent = true;
        expectRefused(() => add(state, 'alice', { assetIds: [ILLINOIS] }), /went bust/);
    });

    test('loans pledge nothing, so a borrower can still put any property in', () => {
        let state = mbsState();
        state = applyAction(state, 'alice', { type: 'issue_debt', payload: { amount: 100 } }).state;
        expect(() => add(state, 'alice', { assetIds: [ILLINOIS] })).not.toThrow();
    });

    test('a built colour group goes in whole, buildings and all', () => {
        let state = own(mbsState(), ORANGE, 'alice', 'Alice');
        state.properties.find(p => p.id === ORANGE[0]).houses = 2;
        expectRefused(() => add(state, 'alice', { assetIds: [ORANGE[0]] }), /whole group/);
        state = add(state, 'alice', { assetIds: ORANGE, issueShares: true }).state;
        const corp = state.corporations[0];
        ORANGE.forEach(id => expect(state.properties.find(p => p.id === id).ownerId).toBe(corp.id));
        expect(state.properties.find(p => p.id === ORANGE[0]).houses).toBe(2);
        // $560 of land plus 2 houses at $100 is $760; at $120 a share that is 6.33, so 6.
        expect(corp.totalShares).toBe(16);
    });

    test('a player owing an unpaid claim cannot shelter property in a corporation', () => {
        const state = mbsState();
        state.bankruptcyClaims = { alice: { debtorId: 'alice', amountOwed: 500, paidAmount: 0, unpaidAmount: 500, creditorType: 'bank' } };
        expectRefused(() => add(state, 'alice', { assetIds: [ILLINOIS] }), /Pay what you owe first/);
    });

    test('a majority holder who is not chairman can add, and gains no automatic chair change', () => {
        const state = mbsState({ totalShares: 10, aliceShares: 4 });
        // Bob holds 6 of 10 but Alice is still chairman.
        state.currentPlayerIndex = 1;
        own(state, ['prop-21'], 'bob', 'Bob');
        const { state: after } = add(state, 'bob', { assetIds: ['prop-21'], issueShares: true });
        const corp = after.corporations[0];
        // $300 at $120 a share is 2.5, so 3 shares.
        expect(sharesOf(corp, 'bob')).toBe(9);
        expect(corp.chairmanId).toBe('alice');
    });
});

describe('agents see add_to_corporation in their legal actions', () => {
    const { listLegalActions } = require('../../domain/actionCatalog');

    test('the runner, on their turn, with a property to add', () => {
        const action = listLegalActions(mbsState(), 'alice').find(item => item.type === 'add_to_corporation');
        expect(action).toBeDefined();
        expect(action.examples).toEqual(expect.arrayContaining([expect.objectContaining({ issueShares: true })]));
    });

    test('not for a player who does not run the corporation', () => {
        const state = own(mbsState(), ['prop-21'], 'bob', 'Bob');
        state.currentPlayerIndex = 1;
        expect(listLegalActions(state, 'bob').some(item => item.type === 'add_to_corporation')).toBe(false);
    });
});

describe('paying cash into a corporation', () => {
    const { listLegalActions } = require('../../domain/actionCatalog');
    const pay = (state, actorId, payload) => applyAction(state, actorId, {
        type: 'manual_payment',
        payload: { fromPlayerId: actorId, toCorpId: state.corporations[0].id, ...payload },
    });
    const cashOf = (state, userId) => state.players.find(p => p.userId === userId).cash;

    test('the runner can take new shares at the current value per share', () => {
        // MBS: $1,200 over 10 shares, so $240 buys 2.
        const state = mbsState();
        const { state: after } = pay(state, 'alice', { amount: 240, issueShares: true });
        const corp = after.corporations[0];
        expect(cashOf(after, 'alice')).toBe(cashOf(state, 'alice') - 240);
        expect(corp.cash).toBe(Number(state.corporations[0].cash || 0) + 240);
        expect(corp.totalShares).toBe(12);
        expect(sharesOf(corp, 'alice')).toBe(9);
        expect(sharesOf(corp, 'bob')).toBe(3);
        expect(after.gameLog.at(-1).message).toContain('for 2 new shares');
    });

    test('a sole owner gets shares for cash too, with no cap on the count', () => {
        const { state } = pay(mbsState({ totalShares: 12000, aliceShares: 12000 }), 'alice', { amount: 120, issueShares: true });
        expect(state.corporations[0].totalShares).toBe(13200);
        expect(sharesOf(state.corporations[0], 'alice')).toBe(13200);
    });

    test('without issueShares it is a gift that raises every share', () => {
        const state = mbsState();
        const bobBefore = calculateNetWorth(state, 'bob');
        const { state: after } = pay(state, 'alice', { amount: 100 });
        expect(after.corporations[0].totalShares).toBe(10);
        expect(calculateNetWorth(after, 'bob')).toBeCloseTo(bobBefore + 30);
    });

    test('anyone can give a company cash, at any time, but only the runner can issue shares', () => {
        const state = mbsState();
        const { state: after } = pay(state, 'bob', { amount: 50 });
        expect(cashOf(after, 'bob')).toBe(1450);
        expect(after.corporations[0].totalShares).toBe(10);
        expectRefused(() => pay(state, 'bob', { amount: 240, issueShares: true }), /don't run MBS/);
    });

    test('the runner can buy in off their turn', () => {
        const state = mbsState();
        state.currentPlayerIndex = 1;
        expect(pay(state, 'alice', { amount: 240, issueShares: true }).state.corporations[0].totalShares).toBe(12);
    });

    test('refused without the cash, for an insolvent company, or when shares cannot be priced', () => {
        const state = mbsState();
        expectRefused(() => pay(state, 'alice', { amount: 999999 }), /Not\ enough\ cash/);
        expectRefused(() => pay(state, 'alice', { amount: 10, issueShares: true }), /less than half/);
        const broke = mbsState();
        broke.corporations[0].debts.push({ id: 'debt-x', principal: 1500, interestRate: 5 });
        expectRefused(() => pay(broke, 'alice', { amount: 240, issueShares: true }), /can't be priced/);
        const insolvent = mbsState();
        insolvent.corporations[0].insolvent = true;
        expectRefused(() => pay(insolvent, 'alice', { amount: 10 }), /went bust/);
    });

    test('is listed as a legal action for a company', () => {
        const action = listLegalActions(mbsState(), 'bob').find(item => item.type === 'manual_payment');
        expect(action.examples).toEqual(expect.arrayContaining([expect.objectContaining({ toCorpId: expect.any(String) })]));
    });
});
