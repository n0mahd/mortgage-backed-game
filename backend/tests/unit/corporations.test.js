'use strict';

// Corporations: rent policies & votes, payout vs reinvest, dividends, treasury
// spending, property offers, trading as/with new shares, adding properties/cash,
// and mergers.

const {
    MONOPOLY_PROPERTIES,
    applyAction,
    normalizeState,
    calculateNetWorth,
    calculateCorporationShareValue,
    tradeFairNewShares,
    mergerQuote,
    mergerTally,
    GameRuleError,
} = require('../../domain/gameRules');
const { listLegalActions } = require('../../domain/actionCatalog');

const MEDITERRANEAN = 'prop-0';
const BALTIC = 'prop-1';
const ORANGE = ['prop-10', 'prop-11', 'prop-12'];
const KENTUCKY = 'prop-13';
const ILLINOIS = 'prop-15';
const PARK_PLACE = 'prop-25';
const BOARDWALK = 'prop-26';
const MBS_ASSETS = ['prop-17', 'prop-18', 'prop-20', 'prop-9', 'prop-16']; // $1,200
const MERGER_MBS_PROPS = ['prop-21', 'prop-22', 'prop-23', 'prop-17', 'prop-13']; // $1,400
const RAILROADS = ['prop-9', 'prop-16', 'prop-24', 'prop-27']; // $800
const SHARES = 12000;

function makePlayer(userId, name) {
    return {
        userId, name, cash: 1500, position: 0, bankrupt: false, inJail: false, jailTurns: 0,
        hasGetOutOfJailCard: false, doubleCount: 0, diceRolled: false, properties: [], corporations: [], debts: [],
    };
}

function baseState(names = [['alice', 'Alice'], ['bob', 'Bob'], ['carol', 'Carol']]) {
    return normalizeState({
        currentPlayerIndex: 0,
        players: names.map(([id, name]) => makePlayer(id, name)),
        properties: MONOPOLY_PROPERTIES.map((prop, i) => ({ ...prop, id: `prop-${i}`, ownerId: null, ownerName: null, houses: 0 })),
        corporations: [], marketOffers: [], gameLog: [],
        settings: { passGoAmount: 200, startingCash: 1500, interestRate: 5, loanRate: 5 },
        chanceCards: [], communityChestCards: [], lastDiceRoll: null, lastCardDrawn: null, ended: false,
    });
}

function own(state, ids, ownerId, ownerName) {
    ids.forEach(id => Object.assign(state.properties.find(p => p.id === id), { ownerId, ownerName }));
    return state;
}

const act = (state, userId, type, payload = {}, options = {}) => applyAction(state, userId, { type, payload }, options).state;
const actEv = (state, userId, type, payload = {}, options = {}) => applyAction(state, userId, { type, payload }, options);
const corpOf = state => state.corporations[0];
const cashOf = (state, id) => state.players.find(p => p.userId === id).cash;
const sharesOf = (corp, id) => corp.shareholders.find(h => h.userId === id)?.shares || 0;

function refused(fn, message) {
    let error;
    try { fn(); } catch (err) { error = err; }
    expect(error).toBeInstanceOf(GameRuleError);
    if (message) expect(error.message).toMatch(message);
}

function mbsState({ holders = { alice: 500, bob: 300, carol: 200 }, cash = 0 } = {}) {
    let state = own(baseState(), [PARK_PLACE, BOARDWALK], 'alice', 'Alice');
    state = act(state, 'alice', 'create_ipo', { ticker: 'MBS', assetIds: [PARK_PLACE, BOARDWALK] });
    const corp = state.corporations[0];
    corp.shareholders = Object.entries(holders).map(([userId, perMille]) => ({
        userId, name: state.players.find(p => p.userId === userId).name, shares: perMille * (SHARES / 1000),
    }));
    corp.treasuryShares = corp.totalShares - corp.shareholders.reduce((sum, h) => sum + h.shares, 0);
    corp.cash = cash;
    return normalizeState(state);
}

function landOnBoardwalk(state, userId) {
    const next = normalizeState(state);
    next.currentPlayerIndex = next.players.findIndex(p => p.userId === userId);
    next.players.forEach(p => { p.diceRolled = false; });
    next.lastDiceRoll = null;
    next.players.find(p => p.userId === userId).position = 36;
    return applyAction(next, userId, { type: 'roll_dice', payload: {} }, { dice: [1, 2] });
}

describe('corporation rent policy, dividends, and treasury spending', () => {
    test('IPO defaults (12,000 shares, Reinvest) and chairman rent policy switching & roll lock', () => {
        const ipo = act(own(baseState(), [ILLINOIS], 'alice', 'Alice'), 'alice', 'create_ipo', { ticker: 'ILL', assetIds: [ILLINOIS] });
        expect(corpOf(ipo)).toMatchObject({ totalShares: 12000, rentPolicy: 'reinvest' });
        const legacy = mbsState();
        delete legacy.corporations[0].rentPolicy;
        Object.assign(corpOf(legacy), { rentPolicyLockedTurns: 3, rentPolicyLockSkipsTurnOf: 'alice' });
        expect(normalizeState(legacy).corporations[0].rentPolicy).toBe('reinvest');
        expect(normalizeState(legacy).corporations[0]).not.toHaveProperty('rentPolicyLockedTurns');

        // Switch, switch back (no cooldown), switch off-turn, non-runner blocked, locked after roll/doubles
        let s = mbsState();
        const cid = corpOf(s).id;
        refused(() => act(s, 'bob', 'set_rent_policy', { corpId: cid, policy: 'payout' }), /chairman or a majority holder/);
        const switched = actEv(s, 'alice', 'set_rent_policy', { corpId: cid, policy: 'payout' });
        expect(corpOf(switched.state).rentPolicy).toBe('payout');
        expect(switched.events.map(e => e.type)).toContain('rent_policy_changed');
        expect(corpOf(act(switched.state, 'alice', 'set_rent_policy', { corpId: cid, policy: 'reinvest' })).rentPolicy).toBe('reinvest');

        refused(() => act(act(s, 'alice', 'roll_dice', {}, { dice: [1, 2] }), 'alice', 'set_rent_policy', { corpId: cid, policy: 'payout' }), /locked once you roll/);
        refused(() => act(act(s, 'alice', 'roll_dice', {}, { dice: [2, 2] }), 'alice', 'set_rent_policy', { corpId: cid, policy: 'payout' }), /locked once you roll/);

        s.currentPlayerIndex = 1;
        const bobRolled = act(s, 'bob', 'roll_dice', {}, { dice: [1, 2] });
        expect(corpOf(act(bobRolled, 'alice', 'set_rent_policy', { corpId: cid, policy: 'payout' })).rentPolicy).toBe('payout');
    });

    test('rent policy unanimous vote: passes when all agree, 1 no rejects, outsider blocked, sole holder immediate', () => {
        const s0 = mbsState();
        let s = act(s0, 'alice', 'set_rent_policy', { corpId: corpOf(s0).id, policy: 'payout' });
        const cid = corpOf(s).id;
        s = act(s, 'bob', 'propose_rent_policy_change', { corpId: cid, policy: 'reinvest' });
        s = act(s, 'carol', 'vote_rent_policy_change', { corpId: cid, approve: true });
        expect(corpOf(s).rentPolicy).toBe('payout');
        const passed = actEv(s, 'alice', 'vote_rent_policy_change', { corpId: cid, approve: true });
        expect(corpOf(passed.state)).toMatchObject({ rentPolicy: 'reinvest', rentPolicyVote: null });
        expect(passed.events.find(e => e.type === 'rent_policy_changed').data.method).toBe('unanimous');

        let s2 = mbsState({ holders: { alice: 500, bob: 300 } });
        s2 = act(s2, 'alice', 'set_rent_policy', { corpId: corpOf(s2).id, policy: 'payout' });
        refused(() => act(s2, 'carol', 'propose_rent_policy_change', { corpId: corpOf(s2).id, policy: 'reinvest' }), /Only MBS shareholders/);
        s2 = act(s2, 'alice', 'propose_rent_policy_change', { corpId: corpOf(s2).id, policy: 'reinvest' });
        s2 = act(s2, 'bob', 'vote_rent_policy_change', { corpId: corpOf(s2).id, approve: false });
        expect(corpOf(s2)).toMatchObject({ rentPolicy: 'payout', rentPolicyVote: null });

        const sole0 = mbsState({ holders: { alice: 1000 } });
        let sole = act(sole0, 'alice', 'set_rent_policy', { corpId: corpOf(sole0).id, policy: 'payout' });
        sole = act(sole, 'alice', 'propose_rent_policy_change', { corpId: corpOf(sole).id, policy: 'reinvest' });
        expect(corpOf(sole).rentPolicy).toBe('reinvest');
    });

    test('corporation rent: Payout discounts holder & distributes (incl. late End Turn), Reinvest keeps in treasury, equal net worth', () => {
        const reinvest = landOnBoardwalk(mbsState(), 'bob').state;
        const payBase = mbsState();
        const payoutRes = landOnBoardwalk(act(payBase, 'alice', 'set_rent_policy', { corpId: corpOf(payBase).id, policy: 'payout' }), 'bob');
        expect(cashOf(reinvest, 'bob')).toBe(1400);
        expect(corpOf(reinvest).cash).toBe(100);
        expect([cashOf(payoutRes.state, 'bob'), cashOf(payoutRes.state, 'alice'), cashOf(payoutRes.state, 'carol'), corpOf(payoutRes.state).cash]).toEqual([1430, 1550, 1520, 0]);
        expect(payoutRes.events.find(e => e.type === 'forced_payment').data).toMatchObject({ amount: 70, fullRent: 100, ownPercent: 30 });
        const before = calculateNetWorth(mbsState(), 'bob');
        expect(calculateNetWorth(reinvest, 'bob') - before).toBeCloseTo(-70);
        expect(calculateNetWorth(payoutRes.state, 'bob') - before).toBeCloseTo(-70);

        // Non-holder with treasury slice
        let withTrsy = mbsState({ holders: { alice: 600, bob: 300 } });
        withTrsy = act(withTrsy, 'alice', 'set_rent_policy', { corpId: corpOf(withTrsy).id, policy: 'payout' });
        const carolLand = landOnBoardwalk(withTrsy, 'carol').state;
        expect([cashOf(carolLand, 'carol'), cashOf(carolLand, 'alice'), cashOf(carolLand, 'bob'), corpOf(carolLand).cash]).toEqual([1400, 1560, 1530, 10]);

        // Late payout settled at End Turn
        const late0 = mbsState();
        let late = act(late0, 'alice', 'set_rent_policy', { corpId: corpOf(late0).id, policy: 'payout' });
        late.players.find(p => p.userId === 'bob').cash = 30;
        late = landOnBoardwalk(late, 'bob').state;
        expect(late.bankruptcyClaims.bob.unpaidAmount).toBe(40);
        late.players.find(p => p.userId === 'bob').cash = 100;
        late = act(late, 'bob', 'end_turn');
        expect(cashOf(late, 'bob')).toBe(60);
        expect(cashOf(late, 'alice') + cashOf(late, 'carol') + corpOf(late).cash).toBeCloseTo(3070);
    });

    test('dividends split pro-rata and treasury buys properties & builds houses', () => {
        const divStart = mbsState({ holders: { alice: 600, bob: 300 }, cash: 1000 });
        const afterDiv = act(divStart, 'alice', 'pay_dividend', { corpId: corpOf(divStart).id, amount: 500 });
        expect([cashOf(afterDiv, 'alice'), cashOf(afterDiv, 'bob'), corpOf(afterDiv).cash]).toEqual([1800, 1650, 550]);
        const lowDiv = mbsState({ cash: 100 });
        refused(() => act(lowDiv, 'alice', 'pay_dividend', { corpId: corpOf(lowDiv).id, amount: 101 }), /MBS has \$100/);
        refused(() => act(lowDiv, 'bob', 'pay_dividend', { corpId: corpOf(lowDiv).id, amount: 10 }), /chairman/);

        // Buy landed property for corp
        const onIllinois = s => { const n = normalizeState(s); n.players[0].position = 21; return act(n, 'alice', 'roll_dice', {}, { dice: [1, 2] }); };
        const buyOk = onIllinois(mbsState({ cash: 300 }));
        const bought = act(buyOk, 'alice', 'buy_property', { corpId: corpOf(buyOk).id });
        expect(bought.properties.find(p => p.id === ILLINOIS).ownerId).toBe(corpOf(bought).id);
        expect(corpOf(bought).cash).toBe(60);
        const buyLow = onIllinois(mbsState({ cash: 200 }));
        refused(() => act(buyLow, 'alice', 'buy_property', { corpId: corpOf(buyLow).id }), /MBS has \$200/);

        // Build houses on whole corp group vs split group
        const buildOk = mbsState({ cash: 500 });
        const built = act(buildOk, 'alice', 'buy_houses', { corpId: corpOf(buildOk).id, selections: { [PARK_PLACE]: 1, [BOARDWALK]: 1 } });
        expect(built.properties.find(p => p.id === BOARDWALK).houses).toBe(1);
        expect(corpOf(built).cash).toBe(100);
        const split0 = mbsState({ cash: 500 });
        const split = own(split0, [ILLINOIS, KENTUCKY], corpOf(split0).id, '[MBS]');
        refused(() => act(split, 'alice', 'buy_houses', { corpId: corpOf(split).id, selections: { [ILLINOIS]: 1 } }), /whole Red group/);
    });
});

describe('property offers and trading as a corporation', () => {
    const offer = (s, u, p) => act(s, u, 'offer_property_to_corporation', { corpId: corpOf(s).id, ...p });
    const respond = (s, u, r, extra = {}) => act(s, u, 'respond_property_offer', { offerId: s.propertyOffers.find(o => o.status === 'pending').id, response: r, ...extra });
    const acceptTrade = (s, u) => act(s, u, 'accept_trade', { offerId: s.marketOffers.find(o => o.status === 'pending').id });

    test('property offers: book value zero-dilution, counteroffer, cash payout, majority takeover, guards', () => {
        // Book value -> exact zero-dilution shares
        let s = own(mbsState(), [ILLINOIS], 'bob', 'Bob');
        const a0 = calculateNetWorth(s, 'alice');
        const b0 = calculateNetWorth(s, 'bob');
        s = respond(offer(s, 'bob', { assetIds: [ILLINOIS] }), 'alice', 'accept');
        expect(corpOf(s).totalShares).toBe(15840);
        expect(sharesOf(corpOf(s), 'bob')).toBe(7440);
        expect(calculateNetWorth(s, 'alice')).toBeCloseTo(a0);
        expect(calculateNetWorth(s, 'bob')).toBeCloseTo(b0);

        // Counteroffer + turn-taking guards
        let s2 = offer(own(mbsState(), [ILLINOIS], 'bob', 'Bob'), 'bob', { assetIds: [ILLINOIS], price: 300 });
        refused(() => respond(s2, 'bob', 'accept'), /waiting for MBS's chairman/);
        s2 = respond(s2, 'alice', 'counter', { price: 270 });
        refused(() => respond(s2, 'alice', 'accept'), /waiting for Bob/);
        s2 = respond(s2, 'bob', 'accept');
        expect(sharesOf(corpOf(s2), 'bob')).toBe(3600 + 4320);

        // Cash payout + majority takeover
        let sCash = respond(offer(own(mbsState({ cash: 400 }), [ILLINOIS], 'carol', 'Carol'), 'carol', { assetIds: [ILLINOIS], price: 250, payWith: 'cash' }), 'alice', 'accept');
        expect([cashOf(sCash, 'carol'), corpOf(sCash).cash, corpOf(sCash).totalShares]).toEqual([1750, 150, 12000]);

        let sTake = own(mbsState({ holders: { alice: 600, bob: 400 } }), [ILLINOIS, KENTUCKY, MEDITERRANEAN, BALTIC], 'bob', 'Bob');
        sTake = respond(offer(sTake, 'bob', { assetIds: [ILLINOIS, KENTUCKY, MEDITERRANEAN, BALTIC] }), 'alice', 'accept');
        expect(corpOf(sTake).chairmanId).toBe('bob');

        // Refusals: runner own property, outsider, withdraw/decline, stale ownership
        refused(() => offer(own(mbsState(), [ILLINOIS], 'alice', 'Alice'), 'alice', { assetIds: [ILLINOIS], price: 999 }), /You run MBS/);
        const open = offer(own(mbsState(), [ILLINOIS], 'bob', 'Bob'), 'bob', { assetIds: [ILLINOIS] });
        refused(() => respond(open, 'carol', 'accept'), /Only Bob or MBS's chairman/);
        expect(respond(open, 'bob', 'decline').propertyOffers[0].status).toBe('canceled');
        expect(respond(open, 'alice', 'decline').propertyOffers[0].status).toBe('declined');
        own(open, [ILLINOIS], 'carol', 'Carol');
        refused(() => respond(open, 'alice', 'accept'), /no longer owns Illinois/);
    });

    test('trading as a company: buy/sell property, share buyback & treasury sale, no self-dealing, corp-to-corp', () => {
        // Buy property with treasury cash
        let s = own(mbsState({ cash: 500 }), [ILLINOIS], 'carol', 'Carol');
        s = acceptTrade(act(s, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(s).id, player2Id: 'carol', player1Cash: 300, player2AssetIds: [ILLINOIS] }), 'carol');
        expect([s.properties.find(p => p.id === ILLINOIS).ownerId, corpOf(s).cash, cashOf(s, 'carol')]).toEqual([corpOf(s).id, 200, 1800]);

        // Trade away property
        let sSell = mbsState();
        sSell = acceptTrade(act(sSell, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sSell).id, player2Id: 'carol', player1AssetIds: [PARK_PLACE], player2Cash: 350 }), 'carol');
        expect(sSell.properties.find(p => p.id === PARK_PLACE).ownerId).toBe('carol');
        expect(corpOf(sSell).cash).toBe(350);

        // Buyback to treasury & sell treasury shares
        let sBuyback = mbsState({ cash: 300 });
        sBuyback = acceptTrade(act(sBuyback, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sBuyback).id, player2Id: 'carol', player1Cash: 150, player2Shares: [{ corpId: corpOf(sBuyback).id, shares: 2400 }] }), 'carol');
        expect([sharesOf(corpOf(sBuyback), 'carol'), corpOf(sBuyback).treasuryShares, corpOf(sBuyback).cash]).toEqual([0, 2400, 150]);

        let sTrsy = mbsState({ holders: { alice: 500, bob: 300 } });
        sTrsy = acceptTrade(act(sTrsy, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sTrsy).id, player2Id: 'carol', player1Shares: [{ corpId: corpOf(sTrsy).id, shares: 1800 }], player2Cash: 120 }), 'carol');
        expect([sharesOf(corpOf(sTrsy), 'carol'), corpOf(sTrsy).treasuryShares, corpOf(sTrsy).cash]).toEqual([1800, 600, 120]);

        // No self-dealing & non-runner blocked
        const noSelf = own(mbsState({ holders: { alice: 600, bob: 300, carol: 100 }, cash: 500 }), [ILLINOIS], 'alice', 'Alice');
        refused(() => act(noSelf, 'alice', 'propose_trade', { player1Id: 'alice', player2Id: 'bob', player2CorpId: corpOf(noSelf).id, player1AssetIds: [ILLINOIS], player2Cash: 500 }), /Bob does not run MBS/);
        noSelf.corporations[0].chairmanId = 'bob';
        refused(() => act(noSelf, 'bob', 'propose_trade', { player1Id: 'bob', player1CorpId: corpOf(noSelf).id, player2Id: 'alice', player1Cash: 500, player2AssetIds: [ILLINOIS] }), /Alice runs MBS/);

        // Company to company
        let c2c = own(mbsState({ cash: 400 }), [ILLINOIS, KENTUCKY], 'carol', 'Carol');
        c2c.currentPlayerIndex = 2;
        c2c = act(c2c, 'carol', 'create_ipo', { ticker: 'CDO', assetIds: [ILLINOIS, KENTUCKY] });
        const [mbs, cdo] = c2c.corporations;
        c2c = acceptTrade(act(c2c, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: mbs.id, player2Id: 'carol', player2CorpId: cdo.id, player1Cash: 300, player2AssetIds: [KENTUCKY] }), 'carol');
        expect(c2c.properties.find(p => p.id === KENTUCKY).ownerId).toBe(mbs.id);
        expect(c2c.corporations.find(c => c.id === mbs.id).cash).toBe(100);
        expect(c2c.corporations.find(c => c.id === cdo.id).cash).toBe(300);
    });

    test('company issuing new shares in trade: fair math, cash offset, counteroffer, takeover, validation', () => {
        let s = own(mbsState({ holders: { alice: 600, bob: 400 } }), [ILLINOIS], 'carol', 'Carol');
        const terms = (newShares, extra = {}) => ({ player1Id: 'alice', player1CorpId: corpOf(s).id, player2Id: 'carol', player2AssetIds: [ILLINOIS], player1NewShares: newShares, ...extra });
        const fair = tradeFairNewShares(s, terms(0), 'player1');
        expect(fair).toBe(3840);
        const pps0 = calculateCorporationShareValue(s, corpOf(s));
        const a0 = calculateNetWorth(s, 'alice');
        const c0 = calculateNetWorth(s, 'carol');
        s = acceptTrade(act(s, 'alice', 'propose_trade', terms(fair)), 'carol');
        expect(corpOf(s).totalShares).toBe(SHARES + fair);
        expect(calculateCorporationShareValue(s, corpOf(s))).toBeCloseTo(pps0, 6);
        expect(calculateNetWorth(s, 'alice')).toBeCloseTo(a0, 2);
        expect(calculateNetWorth(s, 'carol')).toBeCloseTo(c0, 2);

        // Cash & treasury shares offset fair count
        const sOffset = own(mbsState({ holders: { alice: 500, bob: 300 }, cash: 250 }), [ILLINOIS], 'carol', 'Carol');
        expect(tradeFairNewShares(sOffset, { player1Id: 'alice', player1CorpId: corpOf(sOffset).id, player2Id: 'carol', player2AssetIds: [ILLINOIS], player1Cash: 40, player1Shares: [{ corpId: corpOf(sOffset).id, shares: 600 }] }, 'player1')).toBe(1800);

        // Counteroffer keeps new shares; property owner can ask; majority makes chairman
        let sAsk = own(mbsState(), [ILLINOIS], 'carol', 'Carol');
        sAsk = act(sAsk, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sAsk).id, player2Id: 'carol', player2AssetIds: [ILLINOIS], player1NewShares: 3000 });
        sAsk = act(sAsk, 'carol', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sAsk).id, player2Id: 'carol', player2AssetIds: [ILLINOIS], player1NewShares: 3840, counterOfferId: sAsk.marketOffers[0].id });
        expect(sAsk.marketOffers.find(o => o.status === 'pending').player1NewShares).toBe(3840);

        let sChair = own(mbsState({ holders: { alice: 1000 } }), [ILLINOIS, KENTUCKY], 'carol', 'Carol');
        sChair = acceptTrade(act(sChair, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sChair).id, player2Id: 'carol', player2AssetIds: [ILLINOIS, KENTUCKY], player1NewShares: 13000 }), 'carol');
        expect(corpOf(sChair).chairmanId).toBe('carol');

        // Refusals & $0 NAV
        const sVal = own(mbsState(), [ILLINOIS], 'carol', 'Carol');
        refused(() => act(sVal, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sVal).id, player2Id: 'carol', player1NewShares: 500 }), /only for cash or property/);
        refused(() => act(sVal, 'alice', 'propose_trade', { player1Id: 'alice', player2Id: 'carol', player2AssetIds: [ILLINOIS], player1NewShares: 500 }), /Only a company issues new shares/);
        refused(() => act(sVal, 'alice', 'propose_trade', { player1Id: 'alice', player1CorpId: corpOf(sVal).id, player2Id: 'carol', player2AssetIds: [ILLINOIS], player1NewShares: 2.5 }), /whole number above 0/);
        corpOf(sVal).debts = [{ id: 'd1', principal: 2000, balance: 2000, interestRate: 5, termTurns: 10, autopay: 'off' }];
        expect(tradeFairNewShares(sVal, { player1Id: 'alice', player1CorpId: corpOf(sVal).id, player2Id: 'carol', player2AssetIds: [ILLINOIS] }, 'player1')).toBeNull();
    });
});

describe('add_to_corporation and cash buy-in', () => {
    function mbs10({ totalShares = 10, aliceShares = 7 } = {}) {
        let state = own(baseState([['alice', 'Alice'], ['bob', 'Bob']]), [...MBS_ASSETS, ILLINOIS, KENTUCKY, MEDITERRANEAN], 'alice', 'Alice');
        state = act(state, 'alice', 'create_ipo', { ticker: 'MBS', totalShares: 10, assetIds: MBS_ASSETS });
        const corp = state.corporations[0];
        corp.totalShares = totalShares;
        corp.shareholders = [{ userId: 'alice', name: 'Alice', shares: aliceShares }];
        if (totalShares - aliceShares > 0) corp.shareholders.push({ userId: 'bob', name: 'Bob', shares: totalShares - aliceShares });
        return state;
    }
    const add = (s, u, p) => actEv(s, u, 'add_to_corporation', { corpId: corpOf(s).id, ...p });

    test('pricing, rounding, uncapped shares, IPO 12k cap, built groups, and permissions', () => {
        const s0 = mbs10();
        const bobBefore = calculateNetWorth(s0, 'bob');
        const exact = add(s0, 'alice', { assetIds: [ILLINOIS], issueShares: true });
        expect([corpOf(exact.state).totalShares, sharesOf(corpOf(exact.state), 'alice')]).toEqual([12, 9]);
        expect(calculateNetWorth(exact.state, 'bob')).toBeCloseTo(bobBefore);
        // Rounding: up (1.83->2), half-up (0.5->1), down (1.25->1), <0.5 refused for shares / ok as gift
        expect(corpOf(add(mbs10(), 'alice', { assetIds: [KENTUCKY], issueShares: true }).state).totalShares).toBe(12);
        expect(sharesOf(corpOf(add(mbs10(), 'alice', { assetIds: [MEDITERRANEAN], issueShares: true }).state), 'alice')).toBe(8);
        expect(corpOf(add(mbs10({ totalShares: 5, aliceShares: 3 }), 'alice', { assetIds: [ILLINOIS, MEDITERRANEAN], issueShares: true }).state).totalShares).toBe(6);
        refused(() => add(mbs10({ totalShares: 5, aliceShares: 3 }), 'alice', { assetIds: [MEDITERRANEAN], issueShares: true }), /less than half a MBS share/);
        expect(corpOf(add(mbs10({ totalShares: 5, aliceShares: 3 }), 'alice', { assetIds: [MEDITERRANEAN] }).state).totalShares).toBe(5);
        // Uncapped past 1M; IPO capped at 12,000
        expect(corpOf(add(mbs10({ totalShares: 999999, aliceShares: 900000 }), 'alice', { assetIds: [ILLINOIS], issueShares: true }).state).totalShares).toBe(1199999);
        refused(() => act(own(baseState(), [ILLINOIS], 'alice', 'Alice'), 'alice', 'create_ipo', { ticker: 'BIG', totalShares: 12001, assetIds: [ILLINOIS] }), /12,000 or fewer/);

        // Built group goes in whole; debt unpledged ok; unpaid bankruptcy claim blocked; off-turn & majority non-chairman ok
        let sBuilt = own(mbs10(), ORANGE, 'alice', 'Alice');
        sBuilt.properties.find(p => p.id === ORANGE[0]).houses = 2;
        refused(() => add(sBuilt, 'alice', { assetIds: [ORANGE[0]] }), /whole group/);
        sBuilt = add(sBuilt, 'alice', { assetIds: ORANGE, issueShares: true }).state;
        expect(corpOf(sBuilt).totalShares).toBe(16);
        expect(sBuilt.properties.find(p => p.id === ORANGE[0]).houses).toBe(2);

        const sClaim = mbs10();
        sClaim.bankruptcyClaims = { alice: { debtorId: 'alice', amountOwed: 500, paidAmount: 0, unpaidAmount: 500, creditorType: 'bank' } };
        refused(() => add(sClaim, 'alice', { assetIds: [ILLINOIS] }), /Pay what you owe first/);

        const sMaj = own(mbs10({ totalShares: 10, aliceShares: 4 }), ['prop-21'], 'bob', 'Bob');
        sMaj.currentPlayerIndex = 1;
        const afterMaj = add(sMaj, 'bob', { assetIds: ['prop-21'], issueShares: true }).state;
        expect([sharesOf(corpOf(afterMaj), 'bob'), corpOf(afterMaj).chairmanId]).toEqual([9, 'alice']);

        // Refusals & legal actions
        refused(() => add(own(mbs10(), ['prop-21'], 'bob', 'Bob'), 'bob', { assetIds: ['prop-21'] }), /don't run MBS/);
        refused(() => add(mbs10(), 'alice', { assetIds: [] }), /Choose a property/);
        const sBroke = mbs10();
        sBroke.corporations[0].debts.push({ id: 'dx', principal: 1500, interestRate: 5 });
        refused(() => add(sBroke, 'alice', { assetIds: [ILLINOIS], issueShares: true }), /can't be priced/);
        expect(listLegalActions(mbs10(), 'alice').find(a => a.type === 'add_to_corporation')).toBeDefined();
        expect(listLegalActions(own(mbs10(), ['prop-21'], 'bob', 'Bob'), 'bob').some(a => a.type === 'add_to_corporation')).toBe(false);
    });

    test('paying cash into a corporation: buy-in shares vs gift, off-turn, and guards', () => {
        const pay = (s, u, p) => actEv(s, u, 'manual_payment', { fromPlayerId: u, toCorpId: corpOf(s).id, ...p });
        const after = pay(mbs10(), 'alice', { amount: 240, issueShares: true }).state;
        expect([cashOf(after, 'alice'), corpOf(after).cash, corpOf(after).totalShares, sharesOf(corpOf(after), 'alice')]).toEqual([1260, 240, 12, 9]);

        // Sole owner uncapped; gift raises other holders; anyone can gift, only runner issues shares; off-turn ok
        expect(corpOf(pay(mbs10({ totalShares: 12000, aliceShares: 12000 }), 'alice', { amount: 120, issueShares: true }).state).totalShares).toBe(13200);
        const sGift = mbs10();
        const bob0 = calculateNetWorth(sGift, 'bob');
        expect(calculateNetWorth(pay(sGift, 'alice', { amount: 100 }).state, 'bob')).toBeCloseTo(bob0 + 30);
        expect(cashOf(pay(mbs10(), 'bob', { amount: 50 }).state, 'bob')).toBe(1450);
        refused(() => pay(mbs10(), 'bob', { amount: 240, issueShares: true }), /don't run MBS/);

        const offTurn = mbs10();
        offTurn.currentPlayerIndex = 1;
        expect(corpOf(pay(offTurn, 'alice', { amount: 240, issueShares: true }).state).totalShares).toBe(12);
        refused(() => pay(mbs10(), 'alice', { amount: 999999 }), /Not enough cash/);
        refused(() => pay(mbs10(), 'alice', { amount: 10, issueShares: true }), /less than half/);
        expect(listLegalActions(mbs10(), 'bob').find(a => a.type === 'manual_payment').examples).toEqual(expect.arrayContaining([expect.objectContaining({ toCorpId: expect.any(String) })]));
    });
});

describe('mergers', () => {
    function mergerState({ rrxHolders } = {}) {
        const state = baseState([['sam', 'Sam'], ['priya', 'Priya'], ['lee', 'Lee']]);
        own(state, MERGER_MBS_PROPS, 'corp-mbs', '[MBS]');
        own(state, RAILROADS, 'corp-rrx', '[RRX]');
        const mk = (id, ticker, chair, holders, cash, debts = [], assets = []) => ({
            id, ticker, name: `${ticker} Corporation`, founderId: chair[0], founderName: chair[1], chairmanId: chair[0], chairmanName: chair[1],
            totalShares: holders.reduce((s, h) => s + h.shares, 0), shareholders: holders, treasuryShares: 0, availableShares: 0, cash, debts, assets, chairmanVotes: [], rentPolicy: 'reinvest',
        });
        state.corporations = [
            mk('corp-mbs', 'MBS', ['sam', 'Sam'], [{ userId: 'sam', name: 'Sam', shares: 12000 }], 800, [], MERGER_MBS_PROPS.map(id => ({ id, name: id, value: 0 }))),
            mk('corp-rrx', 'RRX', ['priya', 'Priya'], rrxHolders || [{ userId: 'priya', name: 'Priya', shares: 7200 }, { userId: 'lee', name: 'Lee', shares: 3600 }, { userId: 'sam', name: 'Sam', shares: 1200 }], 150, [{ id: 'loan-1', principal: 150, interestRate: 5, termTurns: 10, turnsRemaining: 10 }], RAILROADS.map(id => ({ id, name: id, value: 0 }))),
        ];
        return normalizeState(state);
    }
    const byId = (s, id) => s.corporations.find(c => c.id === id);
    const propose = (s, p = {}, actor = 'sam') => act(s, actor, 'propose_merger', { acquirerId: 'corp-mbs', targetId: 'corp-rrx', cash: 300, stakePercent: 20, ...p });
    const vote = (s, actor, approve) => act(s, actor, 'vote_merger', { mergerId: s.mergerProposals.find(m => m.status === 'open').id, approve });

    test('merger quote pricing, fair stake with treasury shares, and exact treasury share purchase', () => {
        const s = mergerState();
        const q = mergerQuote(s, byId(s, 'corp-mbs'), byId(s, 'corp-rrx'), 300, 20);
        expect(q).toMatchObject({ acquirerValue: 2200, targetValue: 800, newShares: 3000, mergedValue: 2700, offerValue: 840 });
        expect(q.fairStakePercent).toBeCloseTo(18.52, 2);
        expect(mergerQuote(s, byId(s, 'corp-mbs'), byId(s, 'corp-rrx'), 0, 0).fairStakePercent).toBeCloseTo(26.67, 2);
        expect(mergerQuote(s, byId(s, 'corp-mbs'), byId(s, 'corp-rrx'), 800, 0).fairStakePercent).toBe(0);

        // Target holding treasury shares: fair stake keeps owners whole
        const trsy = mergerState({ rrxHolders: [{ userId: 'priya', name: 'Priya', shares: 7200 }, { userId: 'lee', name: 'Lee', shares: 3600 }] });
        Object.assign(byId(trsy, 'corp-rrx'), { totalShares: 12000, treasuryShares: 1200 });
        const st = normalizeState(trsy);
        const qt = mergerQuote(st, byId(st, 'corp-mbs'), byId(st, 'corp-rrx'), 300, 0);
        expect(qt.ownersValue).toBe(720);
        const p0 = calculateNetWorth(st, 'priya');
        const l0 = calculateNetWorth(st, 'lee');
        const closed = vote(propose(st, { stakePercent: Math.round(qt.fairStakePercent * 100) / 100 }), 'priya', true);
        expect(Math.abs(calculateNetWorth(closed, 'priya') - p0)).toBeLessThan(0.1);
        expect(Math.abs(calculateNetWorth(closed, 'lee') - l0)).toBeLessThan(0.1);

        // Exact value per share on treasury buy ($300 / 12000 = $0.025)
        const exact = mergerState();
        exact.properties.forEach(p => { if (p.ownerId === 'corp-mbs') { p.ownerId = null; p.ownerName = null; } });
        Object.assign(byId(exact, 'corp-mbs'), { assets: [], cash: 300, shareholders: [{ userId: 'sam', name: 'Sam', shares: 6000 }], treasuryShares: 6000 });
        exact.currentPlayerIndex = 1;
        const bought = act(normalizeState(exact), 'priya', 'buy_shares', { corpId: 'corp-mbs', shares: 6000 });
        expect([cashOf(bought, 'priya'), byId(bought, 'corp-mbs').cash]).toEqual([1350, 450]);
    });

    test('proposing, tallying, voting, auto-close, expiry, withdrawal, cancellation, tickers, and post-merge lock', () => {
        const s0 = mergerState();
        expect(() => propose(s0, {}, 'priya')).toThrow(/chairman or a majority holder/);
        expect(() => propose(s0, { cash: 951 })).toThrow(/not enough/);
        expect(() => propose(s0, { stakePercent: 96 })).toThrow(/0% to 95%/);
        expect(() => propose(s0, { targetId: 'corp-mbs' })).toThrow(/itself/);

        const worth0 = Object.fromEntries(['sam', 'priya', 'lee'].map(id => [id, calculateNetWorth(s0, id)]));
        let open = propose(s0);
        expect(() => propose(open)).toThrow(/already in a merger vote/);
        expect(mergerTally(open, open.mergerProposals[0])).toMatchObject({ votingShares: 12000, yesShares: 1200, neededShares: 6001 });
        expect(() => vote(open, 'sam', false)).toThrow(/already count as yes/);

        open = vote(open, 'lee', true);
        expect(open.mergerProposals[0].status).toBe('open');
        const passed = vote(open, 'priya', true);
        expect(passed.mergerProposals[0].status).toBe('passed');
        const mbs = byId(passed, 'corp-mbs');
        const rrx = byId(passed, 'corp-rrx');
        expect([mbs.totalShares, mbs.cash, sharesOf(mbs, 'sam'), sharesOf(mbs, 'priya'), sharesOf(mbs, 'lee')]).toEqual([15000, 650, 12300, 1800, 900]);
        expect(mbs.debts.map(d => d.id)).toContain('loan-1');
        expect(rrx).toMatchObject({ status: 'merged', totalShares: 0, cash: 0, chairmanId: null });
        expect(['sam', 'priya', 'lee'].map(id => Math.round((calculateNetWorth(passed, id) - worth0[id]) * 100) / 100)).toEqual([-36, 24, 12]);

        // Merged company refuses payments/trades and survives JSON reload
        const reloaded = normalizeState(JSON.parse(JSON.stringify(passed)));
        expect(byId(reloaded, 'corp-rrx')).toMatchObject({ status: 'merged', chairmanId: null });
        expect(() => act(reloaded, 'lee', 'manual_payment', { toCorpId: 'corp-rrx', amount: 10 })).toThrow(/merged into MBS/);

        // Reject, auto-close on >50% / 100%, 50% tie needs 1 more, withdraw, expire, cancel if broke, ticker rename
        expect(vote(vote(propose(s0), 'lee', false), 'priya', false).mergerProposals[0].status).toBe('rejected');
        expect(propose(mergerState({ rrxHolders: [{ userId: 'sam', name: 'Sam', shares: 10200 }, { userId: 'priya', name: 'Priya', shares: 1800 }] })).mergerProposals[0].status).toBe('passed');
        expect(propose(mergerState({ rrxHolders: [{ userId: 'sam', name: 'Sam', shares: 12000 }] }), { cash: 0, stakePercent: 0 }).mergerProposals[0].status).toBe('passed');
        expect(vote(propose(mergerState({ rrxHolders: [{ userId: 'sam', name: 'Sam', shares: 6000 }, { userId: 'priya', name: 'Priya', shares: 6000 }] })), 'priya', false).mergerProposals[0].status).toBe('rejected');

        const w = propose(s0);
        const withdrawn = act(w, 'sam', 'withdraw_merger', { mergerId: w.mergerProposals[0].id });
        expect(withdrawn.mergerProposals[0].status).toBe('withdrawn');

        let exp = propose(s0);
        for (const id of ['sam', 'priya', 'lee']) { exp.players.find(p => p.userId === id).diceRolled = true; exp = act(exp, id, 'end_turn'); }
        expect(exp.mergerProposals[0].status).toBe('expired');

        const cantPay = propose(s0);
        byId(cantPay, 'corp-mbs').cash = 100;
        expect(vote(cantPay, 'priya', true).mergerProposals[0]).toMatchObject({ status: 'canceled', closeReason: 'cannot_complete' });

        expect(byId(vote(propose(s0, { ticker: 'mrx' }), 'priya', true), 'corp-mbs').ticker).toBe('MRX');
        expect(byId(vote(propose(s0, { ticker: 'RRX' }), 'priya', true), 'corp-mbs').ticker).toBe('RRX');
        const withThird = mergerState();
        withThird.corporations.push({ ...byId(withThird, 'corp-rrx'), id: 'corp-xyz', ticker: 'XYZ', shareholders: [], totalShares: 0 });
        expect(() => propose(normalizeState(withThird), { ticker: 'XYZ' })).toThrow(/already taken/);
    });
});
