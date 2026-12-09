'use strict';

// Debt rules (terms, host loan rate, autopay modes, portfolio limits, refinance,
// corporate borrowing), house rule changes, and open-market off-turn rules.

const {
    MONOPOLY_PROPERTIES,
    BOARD_SQUARES,
    applyAction,
    createInitialGame,
    normalizeState,
    houseRules,
    GameRuleError,
} = require('../../domain/gameRules');

const MEDITERRANEAN = 'prop-0';
const BALTIC = 'prop-1';
const PARK_PLACE = 'prop-25'; // $350
const BOARDWALK = 'prop-26';  // $400

function makePlayer(userId, name, cash = 1500, overrides = {}) {
    return {
        userId, name, cash, position: 0, bankrupt: false, inJail: false, jailTurns: 0,
        hasGetOutOfJailCard: false, doubleCount: 0, diceRolled: true, properties: [], corporations: [], debts: [],
        ...overrides,
    };
}

function makeState({ players, cash = 1500, loanRate = 4, current = 0, ownDarkBlues = true } = {}) {
    const state = normalizeState({
        currentPlayerIndex: current,
        players: players || [makePlayer('alice', 'Alice', cash), makePlayer('bob', 'Bob', 1500)],
        properties: MONOPOLY_PROPERTIES.map((prop, i) => ({ ...prop, id: `prop-${i}`, ownerId: null, ownerName: null, houses: 0 })),
        corporations: [], marketOffers: [], gameLog: [],
        settings: { passGoAmount: 200, startingCash: 1500, loanRate },
        chanceCards: [], communityChestCards: [], lastDiceRoll: null, lastCardDrawn: null, ended: false,
    });
    if (ownDarkBlues) {
        [BOARDWALK, PARK_PLACE].forEach(id => Object.assign(state.properties.find(p => p.id === id), { ownerId: 'alice', ownerName: 'Alice' }));
    }
    return normalizeState(state);
}

const run = (s, actor, type, payload = {}, options = {}) => applyAction(s, actor, { type, payload }, options);
const act = (s, actor, type, payload = {}, options = {}) => run(s, actor, type, payload, options).state;
const byId = (s, id) => s.players.find(p => p.userId === id);

function refused(fn, message) {
    let error;
    try { fn(); } catch (err) { error = err; }
    expect(error).toBeInstanceOf(GameRuleError);
    if (message) expect(error.message).toMatch(message);
}

function round(state) {
    let s = act(state, 'alice', 'end_turn');
    s.players[1].diceRolled = true;
    s = act(s, 'bob', 'end_turn');
    s.players[0].diceRolled = true;
    return s;
}

describe('loan terms, autopay, and host rate', () => {
    test('term picker (5..30 step 5, default 10), payload rate ignored, host loanRate validation', () => {
        const borrow = (p, s = makeState()) => byId(act(s, 'alice', 'issue_debt', { amount: 300, ...p }), 'alice').debts[0];
        const short = borrow({ termTurns: 5, interestRate: 0 });
        const long = borrow({ termTurns: 25 });
        expect(short).toMatchObject({ termTurns: 5, turnsRemaining: 5, interestRate: 4, autopay: 'pay_down' });
        expect(long.nextPayment).toBeLessThan(short.nextPayment);
        expect(borrow({}).termTurns).toBe(10);
        expect(borrow({ termTurns: 30 }).termTurns).toBe(30);
        for (const termTurns of [0, 1, 4, 7, 2.5, 31, 35]) refused(() => borrow({ termTurns }), /5 to 30 turns, in steps of 5/);

        const members = [{ user_id: 'alice', player_name: 'Alice' }, { user_id: 'bob', player_name: 'Bob' }];
        expect(createInitialGame(members, { loanRate: 3.5 }).settings.loanRate).toBe(3.5);
        expect(createInitialGame(members, { loanRate: '' }).settings.loanRate).toBe(5);
        refused(() => createInitialGame(members, { loanRate: 30 }), /between 0% and 25%/);
        refused(() => createInitialGame(members, { loanRate: -1 }), /between 0% and 25%/);

        const legacy = makeState();
        delete legacy.settings.loanRate;
        legacy.settings.loanRates = { 5: 4, 10: 7, 15: 6 };
        const norm = normalizeState(legacy);
        expect(norm.settings.loanRate).toBe(7);
        expect(norm.settings.loanRates).toBeUndefined();
    });

    test('autopay modes: pay_down amortizes, interest_only balloons, off compounds, 0% splits evenly', () => {
        const totalCost = termTurns => {
            let s = act(makeState(), 'alice', 'issue_debt', { amount: 300, termTurns });
            const c0 = byId(s, 'alice').cash;
            for (let t = 0; t < termTurns; t++) s = round(s);
            expect(byId(s, 'alice').debts).toHaveLength(0);
            return Math.round((c0 - byId(s, 'alice').cash) * 100) / 100;
        };
        const five = totalCost(5);
        expect(five).toBeCloseTo(336.93, 2);
        expect(totalCost(15)).toBeGreaterThan(five);

        // interest_only
        let io = act(makeState(), 'alice', 'issue_debt', { amount: 300, termTurns: 5, autopay: 'interest_only' });
        const ioCash = byId(io, 'alice').cash;
        for (let t = 0; t < 4; t++) io = round(io);
        expect(byId(io, 'alice').debts[0]).toMatchObject({ principal: 300, nextPayment: 312 });
        io = round(io);
        expect(byId(io, 'alice').debts).toHaveLength(0);
        expect(byId(io, 'alice').cash).toBe(ioCash - 48 - 312);

        // off compounds & raises future installment; maturity collects all or bankrupts
        let off = act(makeState(), 'alice', 'issue_debt', { amount: 300, termTurns: 5, autopay: 'off' });
        const inst0 = byId(off, 'alice').debts[0].installment;
        off = round(off);
        expect(byId(off, 'alice').debts[0].installment).toBeGreaterThan(inst0);
        for (let t = 0; t < 4; t++) off = round(off);
        expect(byId(off, 'alice').debts).toHaveLength(0);
        expect(byId(off, 'alice').cash).toBeCloseTo(1800 - 300 * 1.04 ** 5, 2);

        // 0% loan equal parts
        let zero = act(makeState({ loanRate: 0 }), 'alice', 'issue_debt', { amount: 300, termTurns: 5 });
        expect(byId(zero, 'alice').debts[0].nextPayment).toBe(60);
        expect(byId(round(zero), 'alice').debts[0].principal).toBe(240);
    });

    test('autopay controls, cash-safety, rent priority, maturity bankruptcy, pay_debt, and corp loans', () => {
        // set_debt_autopay off-turn & legacy boolean & guards
        let s = act(makeState(), 'alice', 'issue_debt', { amount: 300, termTurns: 10 });
        const debtId = byId(s, 'alice').debts[0].id;
        s.currentPlayerIndex = 1;
        s = act(s, 'alice', 'set_debt_autopay', { debtId, autopay: 'interest_only' });
        expect(byId(s, 'alice').debts[0]).toMatchObject({ autopay: 'interest_only', nextPayment: 12 });
        s = act(s, 'alice', 'set_debt_autopay', { debtId, autopay: true });
        expect(byId(s, 'alice').debts[0].autopay).toBe('pay_down');
        refused(() => act(s, 'alice', 'set_debt_autopay', { debtId, autopay: 'sometimes' }), /Pay down loan/);
        refused(() => act(s, 'bob', 'set_debt_autopay', { debtId, autopay: 'off' }), /isn't open/);

        // Never takes > cash before maturity; rent claim paid before autopay
        let low = act(makeState({ cash: 0 }), 'alice', 'issue_debt', { amount: 300, termTurns: 10 });
        low.players[0].cash = 10;
        low = round(low);
        expect(byId(low, 'alice')).toMatchObject({ cash: 0, bankrupt: false });
        expect(byId(low, 'alice').debts[0].principal).toBeCloseTo(300 * 1.04 - 10, 2);

        let rentFirst = act(makeState({ cash: 0 }), 'alice', 'issue_debt', { amount: 300, termTurns: 10 });
        rentFirst.players[0].cash = 100;
        rentFirst.bankruptcyClaims = { alice: { debtorId: 'alice', debtorName: 'Alice', creditorId: 'bob', creditorName: 'Bob', creditorType: 'player', reason: 'Rent', amountOwed: 80, paidAmount: 0, unpaidAmount: 80, createdAt: new Date().toISOString() } };
        rentFirst = act(rentFirst, 'alice', 'end_turn');
        expect(byId(rentFirst, 'alice')).toMatchObject({ bankrupt: false, cash: 0 });
        expect(byId(rentFirst, 'bob').cash).toBe(1580);

        // Maturity bankruptcy
        let broke = act(makeState({ cash: 0 }), 'alice', 'issue_debt', { amount: 300, termTurns: 5, autopay: 'off' });
        for (let t = 0; t < 4; t++) broke = round(broke);
        broke.players[0].cash = 50;
        broke = act(broke, 'alice', 'end_turn');
        expect(byId(broke, 'alice').bankrupt).toBe(true);
        expect(broke.properties.find(p => p.id === BOARDWALK).ownerId).toBeNull();

        // pay_debt partial/full + legacy debt normalization
        let rep = act(makeState(), 'alice', 'issue_debt', { amount: 300, termTurns: 10 });
        const rid = byId(rep, 'alice').debts[0].id;
        rep = act(rep, 'alice', 'pay_debt', { debtId: rid, amount: 100 });
        expect(byId(rep, 'alice').debts[0]).toMatchObject({ principal: 200, turnsRemaining: 10 });
        expect(byId(act(rep, 'alice', 'pay_debt', { debtId: rid, amount: 200 }), 'alice').debts).toHaveLength(0);

        const leg = makeState();
        leg.players[0].debts.push({ id: 'old', principal: 100, interestRate: 5 }, { id: 'old-off', principal: 100, interestRate: 5, termTurns: 15, turnsRemaining: 3, autopay: false }, { id: 'odd', principal: 100, interestRate: 5, termTurns: 3, turnsRemaining: 2 });
        expect(byId(normalizeState(leg), 'alice').debts.map(d => [d.termTurns, d.autopay])).toEqual([[10, 'pay_down'], [15, 'off'], [3, 'pay_down']]);
    });
});

describe('loan limits and refinancing', () => {
    test('90% portfolio limit includes properties, buildings, shares; zero-asset refused', () => {
        const s = makeState({ loanRate: 5 });
        s.currentPlayerIndex = 1;
        refused(() => act(s, 'bob', 'issue_debt', { amount: 100 }), /up to \$0:/);

        // $750 Dark Blues -> $675 max
        const maxed = act(makeState({ loanRate: 5 }), 'alice', 'issue_debt', { amount: 675 });
        expect(byId(maxed, 'alice').cash).toBe(2175);
        expect(byId(maxed, 'alice').debts[0].collateral).toBeUndefined();
        refused(() => act(makeState({ loanRate: 5 }), 'alice', 'issue_debt', { amount: 675.01 }), /up to \$675:/);

        // Existing loans subtract; buildings & corp shares add to book value
        const partial = act(makeState({ loanRate: 5 }), 'alice', 'issue_debt', { amount: 500 });
        expect(byId(partial, 'alice').borrowing).toEqual({ bookValue: 750, owed: 500, limit: 675, available: 175 });
        refused(() => act(partial, 'alice', 'issue_debt', { amount: 176 }), /up to \$175:/);

        const built = makeState({ loanRate: 5 });
        built.properties.find(p => p.id === BOARDWALK).houses = 2; // +$400 -> $1150 * 0.9 = $1035
        expect(() => act(built, 'alice', 'issue_debt', { amount: 1035 })).not.toThrow();

        let ipo = act(makeState({ loanRate: 5 }), 'alice', 'create_ipo', { ticker: 'ALC', totalShares: 10, assetIds: [BOARDWALK] });
        ipo.corporations[0].cash = 100;
        expect(byId(normalizeState(ipo), 'alice').borrowing.bookValue).toBe(850);
    });

    test('refinancing replaces loans (personal & corporate), allows pay-down even over limit, and enforces chairman', () => {
        // Personal refinance up to limit & pay-down over limit
        const s = act(makeState({ loanRate: 5 }), 'alice', 'issue_debt', { amount: 600 });
        const did = byId(s, 'alice').debts[0].id;
        expect(byId(act(s, 'alice', 'refinance_debt', { debtIds: [did], amount: 675 }), 'alice').debts[0].principal).toBe(675);
        refused(() => act(s, 'alice', 'refinance_debt', { debtIds: [did], amount: 676 }), /up to \$675:/);

        Object.assign(s.properties.find(p => p.id === PARK_PLACE), { ownerId: null, ownerName: null });
        const cash0 = byId(s, 'alice').cash;
        const paidDown = run(s, 'alice', 'refinance_debt', { debtIds: [did], amount: 250, termTurns: 15 });
        expect(byId(paidDown.state, 'alice').cash).toBe(cash0 - 350);
        expect(paidDown.events.find(e => e.type === 'debt_refinanced').data.netProceeds).toBe(-350);
        expect(byId(act(s, 'alice', 'refinance_debt', { debtIds: [did], amount: 600, termTurns: 5 }), 'alice').cash).toBe(cash0);
        s.players[0].cash = 100;
        refused(() => act(s, 'alice', 'refinance_debt', { debtIds: [did], amount: 250 }), /takes \$350 in cash/);

        // Corporate limit, countdown on chairman turn, refinance & non-chairman 403
        let cState = act(makeState({ loanRate: 4 }), 'alice', 'create_ipo', { ticker: 'ALC', totalShares: 10, assetIds: [BOARDWALK] });
        const cid = cState.corporations[0].id;
        refused(() => act(cState, 'alice', 'issue_debt', { amount: 361, issuerType: 'corporation', corpId: cid }), /up to \$360:/);
        cState = act(cState, 'alice', 'issue_debt', { amount: 100, issuerType: 'corporation', corpId: cid, termTurns: 5 });
        cState = act(cState, 'alice', 'issue_debt', { amount: 200, issuerType: 'corporation', corpId: cid, termTurns: 5 });
        const cIds = cState.corporations[0].debts.map(d => d.id);
        const down = act(cState, 'alice', 'refinance_debt', { corpId: cid, debtIds: cIds, amount: 120 });
        expect(down.corporations[0].cash).toBe(120);
        expect(down.corporations[0].debts[0]).toMatchObject({ principal: 120, issuerType: 'corporation' });
        const up = act(cState, 'alice', 'refinance_debt', { corpId: cid, debtIds: [cIds[0]], amount: 160 });
        expect(up.corporations[0].cash).toBe(360);
        refused(() => act(cState, 'bob', 'refinance_debt', { corpId: cid, debtIds: cIds, amount: 300 }), /company's chairman/);

        // Corp loan counts down on chairman's turn and repays from treasury
        let cTurn = act(cState, 'alice', 'set_debt_autopay', { corpId: cid, debtId: cIds[0], autopay: 'off' });
        cTurn = round(cTurn);
        expect(cTurn.corporations[0].debts[0].turnsRemaining).toBe(4);
    });
});

describe('house rule proposals and open market', () => {
    const threePlayers = (current = 0) => makeState({ players: [makePlayer('alice', 'Alice'), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol')], loanRate: 5, current });
    const propose = (s, u, rule, value) => act(s, u, 'propose_rule_change', { rule, value });
    const vote = (s, u, approve) => act(s, u, 'vote_rule_change', { approve });
    const endTurn = s => { const u = s.players[s.currentPlayerIndex].userId; const n = act(s, u, 'end_turn'); n.players[n.currentPlayerIndex].diceRolled = true; return n; };

    test('unanimous rule vote lifecycle: pass, full-round lock, reject cooldown, withdraw, expiry, bankrupt voter/proposer', () => {
        let s = propose(threePlayers(), 'alice', 'passGoAmount', 300);
        s = vote(s, 'bob', true);
        const passed = run(s, 'carol', 'vote_rule_change', { approve: true });
        expect(passed.state.settings.passGoAmount).toBe(300);
        expect(passed.state.ruleProposal).toBeNull();
        expect(houseRules(passed.state).find(r => r.rule === 'passGoAmount')).toMatchObject({ value: 300, changedByVote: true, locked: true });
        // Same rule locked for full round; other rule allowed
        refused(() => propose(passed.state, 'carol', 'passGoAmount', 400), /full round/);
        expect(propose(passed.state, 'carol', 'loanRate', 6).ruleProposal.rule).toBe('loanRate');
        expect(propose(endTurn(endTurn(endTurn(passed.state))), 'carol', 'passGoAmount', 400).ruleProposal.value).toBe(400);

        // One no rejects & proposer waits until next turn
        let rej = vote(vote(propose(threePlayers(1), 'alice', 'passGoAmount', 300), 'bob', true), 'carol', false);
        expect(rej.ruleProposal).toBeNull();
        refused(() => propose(rej, 'alice', 'passGoAmount', 250), /next turn/);
        expect(propose(endTurn(endTurn(rej)), 'alice', 'passGoAmount', 250).ruleProposal.value).toBe(250);

        // Withdraw, stale proposalId, expiry on proposer's turn
        const open = propose(threePlayers(), 'alice', 'passGoAmount', 300);
        refused(() => vote(open, 'alice', false), /Withdraw/);
        refused(() => act(open, 'bob', 'withdraw_rule_change'), /Only the player who proposed/);
        refused(() => act(open, 'bob', 'vote_rule_change', { approve: true, proposalId: 'rule-old' }), /already closed/);
        expect(act(open, 'alice', 'withdraw_rule_change').ruleProposal).toBeNull();

        const offExp = run(propose(threePlayers(2), 'alice', 'passGoAmount', 300), 'carol', 'end_turn');
        expect(offExp.state.ruleProposal).toBeNull();
        expect(offExp.events.map(e => e.type)).toContain('rule_change_expired');

        // Bankrupt voter passes; bankrupt proposer drops
        const bpVoter = makeState({ players: [makePlayer('alice', 'Alice'), makePlayer('bob', 'Bob'), makePlayer('carol', 'Carol', -10)], current: 2 });
        expect(act(vote(propose(bpVoter, 'alice', 'passGoAmount', 300), 'bob', true), 'carol', 'end_turn').settings.passGoAmount).toBe(300);
        expect(act(propose(bpVoter, 'carol', 'passGoAmount', 300), 'carol', 'end_turn').ruleProposal).toBeNull();
    });

    test('rule validation, Pass GO ($0/$300) & Advance to GO card, loanRate only on new loans, auction/end-game interactions', () => {
        const s = threePlayers();
        for (const [rule, val, re] of [
            ['passGoAmount', 1050, /\$0 to \$1,000/], ['passGoAmount', 225, /steps of \$50/], ['passGoAmount', -50, /\$0 to/],
            ['loanRate', 4.25, /steps of 0.5%/], ['loanRate', 26, /0% to 25%/], ['passGoAmount', 200, /already \$200/], ['startingCash', 2000, /Choose a rule/],
        ]) refused(() => propose(s, 'alice', rule, val), re);

        // Pass GO ($0 & $300) and Advance to GO card text
        for (const amount of [300, 0]) {
            let g = vote(vote(propose(threePlayers(), 'alice', 'passGoAmount', amount), 'bob', true), 'carol', true);
            g.players[0].diceRolled = false;
            g.players[0].position = 38;
            const c0 = byId(g, 'alice').cash;
            g = run(g, 'alice', 'roll_dice', {}, { dice: [1, 2] }).state;
            expect(byId(g, 'alice').cash).toBe(c0 + amount);
        }
        let cardG = vote(vote(propose(threePlayers(), 'alice', 'passGoAmount', 300), 'bob', true), 'carol', true);
        cardG.players[0].diceRolled = false;
        cardG.players[0].position = 4;
        cardG.chanceCards = [{ id: 'ch-1', text: 'Advance to GO. Collect $200.', action: { type: 'advance_to', position: 0 } }];
        cardG = run(cardG, 'alice', 'roll_dice', {}, { dice: [1, 2] }).state;
        expect(cardG.lastCardDrawn.card).toBe('Advance to GO. Collect $300.');

        // New loanRate leaves old loans untouched; vote allowed during auction; host_end_game closes vote; initial Pass GO settings
        let lr = act(threePlayers(), 'alice', 'issue_debt', { amount: 100, termTurns: 10 });
        lr = vote(vote(propose(lr, 'bob', 'loanRate', 2.5), 'alice', true), 'carol', true);
        lr = act(lr, 'alice', 'issue_debt', { amount: 100, termTurns: 10 });
        expect(byId(lr, 'alice').debts.map(d => d.interestRate)).toEqual([5, 2.5]);

        const auc = propose(threePlayers(), 'bob', 'passGoAmount', 300);
        auc.auction = { status: 'open', propertyId: 'prop-1', propertyName: 'Baltic', currentBid: 0, startedById: 'alice', participantIds: ['alice', 'bob', 'carol'], passedPlayerIds: [], expiresAt: new Date(Date.now() + 60000).toISOString() };
        expect(vote(normalizeState(auc), 'alice', true).ruleProposal.supporterIds).toContain('alice');
        expect(run(propose(threePlayers(), 'alice', 'passGoAmount', 300), 'alice', 'host_end_game', {}, { hostId: 'alice' }).state.ruleProposal).toBeNull();

        const members = [{ user_id: 'a', player_name: 'A' }, { user_id: 'b', player_name: 'B' }];
        expect(createInitialGame(members, { passGoAmount: 0 }).settings.passGoAmount).toBe(0);
        refused(() => createInitialGame(members, { passGoAmount: 210 }), /Pass GO must be/);
    });

    test('open market: off-turn build/IPO/shares/debt work, while movement/buy/auction/end_turn wait for turn and auctions lock everything', () => {
        let s = makeState({ players: [makePlayer('alice', 'Alice', 1500, { diceRolled: false }), makePlayer('bob', 'Bob', 1500, { diceRolled: false }), makePlayer('carol', 'Carol', 1500, { diceRolled: false })], loanRate: 5, current: 1 });
        [MEDITERRANEAN, BALTIC].forEach(id => Object.assign(s.properties.find(p => p.id === id), { ownerId: 'alice', ownerName: 'Alice' }));
        s = run(s, 'bob', 'roll_dice', {}, { dice: [1, 2] }).state;

        // Off-turn actions succeed
        s = act(s, 'alice', 'buy_houses', { selections: { [MEDITERRANEAN]: 1, [BALTIC]: 1 } });
        expect(s.properties.find(p => p.id === MEDITERRANEAN).houses).toBe(1);
        s = act(s, 'alice', 'create_ipo', { ticker: 'MBS', assetIds: [PARK_PLACE, BOARDWALK] });
        const cid = s.corporations[0].id;
        s.corporations[0].treasuryShares = 1200;
        s.corporations[0].shareholders[0].shares -= 1200;
        s = act(s, 'carol', 'buy_shares', { corpId: cid, shares: 120 });
        s = act(s, 'alice', 'issue_debt', { amount: 200 });
        const did = byId(s, 'alice').debts[0].id;
        s = act(s, 'alice', 'pay_debt', { debtId: did, amount: 50 });

        // Turn-bound actions refused off-turn
        for (const t of ['roll_dice', 'buy_property', 'start_auction', 'end_turn', 'pay_jail_fine']) {
            refused(() => act(s, 'alice', t), /'s turn/);
        }
        // Open auction locks off-turn actions
        const sq = BOARD_SQUARES.findIndex(x => x.propertyId && !s.properties.find(p => p.id === x.propertyId).ownerId);
        s.players[1].diceRolled = false;
        s.lastDiceRoll = null;
        s.players[1].position = (sq - 3 + 40) % 40;
        s = run(s, 'bob', 'roll_dice', {}, { dice: [1, 2] }).state;
        s = act(s, 'bob', 'start_auction');
        refused(() => act(s, 'alice', 'issue_debt', { amount: 100 }), /Finish the auction/);
    });
});
