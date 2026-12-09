'use strict';

// Board rules, card effects, display mirrors (log-format, share-deals), money
// rounding, input helpers, and game action audit logging.

global.document = undefined;

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
    MONOPOLY_PROPERTIES,
    BOARD_SQUARES,
    HOUSE_COSTS,
    CHANCE_CARDS,
    COMMUNITY_CHEST_CARDS,
    calculateRent: calculateRentRule,
    shuffleDeck,
    findNearestType,
    applyCardEffect: applyCardEffectRule,
    applyAction,
    normalizeState,
    GameRuleError,
} = require('../../domain/gameRules');
const { hasCompleteColorGroup, getCompleteGroupProperties, boardGridCell } = require('../../../src/js/board.js');
const { normalizeEmail, isValidEmail, normalizeInviteCode } = require('../../helpers');
const { buildGameActionAuditRecord, logGameActionAudit } = require('../../services/audit');

const ROOT = path.join(__dirname, '../../..');

function makeProp(overrides = {}) {
    return {
        id: 'prop-0', name: 'Mediterranean Ave', color: 'Brown', price: 60,
        rent: [2, 10, 30, 90, 160, 250], ownerId: null, ownerName: null, houses: 0,
        ...overrides,
    };
}

function makeBoardState(properties = [], players = null) {
    return {
        currentPlayerIndex: 0,
        players: players || [
            { userId: 'p1', name: 'Alice', cash: 1500, position: 10, bankrupt: false, inJail: false, jailTurns: 0, doubleCount: 0, diceRolled: false, hasGetOutOfJailCard: false },
            { userId: 'p2', name: 'Bob',   cash: 1500, position: 5,  bankrupt: false, inJail: false, jailTurns: 0, doubleCount: 0, diceRolled: false, hasGetOutOfJailCard: false },
            { userId: 'p3', name: 'Carol', cash: 1500, position: 15, bankrupt: false, inJail: false, jailTurns: 0, doubleCount: 0, diceRolled: false, hasGetOutOfJailCard: false },
        ],
        properties,
        corporations: [],
        lastDiceRoll: null,
        lastCardDrawn: null,
        settings: { passGoAmount: 200, startingCash: 1500 },
    };
}

function runCard(card, state, playerIndex = 0) {
    const next = normalizeState(state);
    const events = [];
    applyCardEffectRule(next, next.players[playerIndex], card, events);
    return { state: next, message: events.at(-1)?.data?.effect || 'Card applied' };
}

describe('board rules and rent math', () => {
    test.each([
        ['single unimproved', [makeProp({ ownerId: 'p1' }), makeProp({ id: 'prop-1', ownerId: 'p2' })], 7, 2],
        ['monopoly doubles base rent', [makeProp({ ownerId: 'p1' }), makeProp({ id: 'prop-1', ownerId: 'p1' })], 7, 4],
        ['1 house', [makeProp({ ownerId: 'p1', houses: 1 })], 7, 10],
        ['2 houses', [makeProp({ ownerId: 'p1', houses: 2 })], 7, 30],
        ['3 houses', [makeProp({ ownerId: 'p1', houses: 3 })], 7, 90],
        ['4 houses', [makeProp({ ownerId: 'p1', houses: 4 })], 7, 160],
        ['hotel (5)', [makeProp({ ownerId: 'p1', houses: 5 })], 7, 250],
    ])('street rent: %s -> $%d', (_, props, dice, expected) => {
        expect(calculateRentRule(makeBoardState(props), props[0].id, dice)).toBe(expected);
    });

    test('railroads scale 25/50/100/200 and utilities scale 4x/10x dice', () => {
        const makeRR = (i, ownerId) => ({ id: `rr-${i}`, name: `RR ${i}`, color: 'Railroad', price: 200, rent: [25, 50, 100, 200], ownerId, ownerName: null, houses: 0 });
        for (const [count, expected] of [[1, 25], [2, 50], [3, 100], [4, 200]]) {
            const props = [0, 1, 2, 3].map(i => makeRR(i, i < count ? 'p1' : null));
            expect(calculateRentRule(makeBoardState(props), 'rr-0', 7)).toBe(expected);
        }
        const makeUtil = (i, ownerId) => ({ id: `u-${i}`, name: `Util ${i}`, color: 'Utility', price: 150, rent: [], ownerId, ownerName: null, houses: 0 });
        expect(calculateRentRule(makeBoardState([makeUtil(0, 'p1'), makeUtil(1, null)]), 'u-0', 7)).toBe(28);
        expect(calculateRentRule(makeBoardState([makeUtil(0, 'p1'), makeUtil(1, 'p1')]), 'u-0', 7)).toBe(70);
    });

    test('color group helpers and clockwise 40-square board layout', () => {
        expect(hasCompleteColorGroup('p1', makeBoardState([]))).toBe(false);
        const mixed = makeBoardState([
            makeProp({ id: 'b0', color: 'Brown', ownerId: 'p1' }),
            makeProp({ id: 'b1', color: 'Brown', ownerId: 'p2' }),
            makeProp({ id: 'o0', color: 'Orange', ownerId: 'p1' }),
            makeProp({ id: 'o1', color: 'Orange', ownerId: 'p1' }),
            makeProp({ id: 'o2', color: 'Orange', ownerId: 'p1' }),
            { id: 'rr1', color: 'Railroad', ownerId: 'p1', rent: [25, 50, 100, 200], houses: 0 },
            { id: 'rr2', color: 'Railroad', ownerId: 'p1', rent: [25, 50, 100, 200], houses: 0 },
        ]);
        expect(hasCompleteColorGroup('p1', mixed)).toBe(true);
        expect(getCompleteGroupProperties('p1', mixed).map(p => p.id).sort()).toEqual(['o0', 'o1', 'o2']);
        expect(hasCompleteColorGroup('p2', mixed)).toBe(false);
        expect(hasCompleteColorGroup('p1', makeBoardState([
            { id: 'rr1', color: 'Railroad', ownerId: 'p1', rent: [25, 50, 100, 200], houses: 0 },
            { id: 'rr2', color: 'Railroad', ownerId: 'p1', rent: [25, 50, 100, 200], houses: 0 },
        ]))).toBe(false);

        expect(boardGridCell(0)).toEqual({ row: 11, col: 11 });
        expect(boardGridCell(10)).toEqual({ row: 11, col: 1 });
        expect(boardGridCell(20)).toEqual({ row: 1, col: 1 });
        expect(boardGridCell(30)).toEqual({ row: 1, col: 11 });
        const seen = new Set();
        for (let pos = 0; pos < 40; pos++) {
            const a = boardGridCell(pos);
            const b = boardGridCell((pos + 1) % 40);
            seen.add(`${a.row},${a.col}`);
            expect(a.row === 1 || a.row === 11 || a.col === 1 || a.col === 11).toBe(true);
            expect(Math.abs(a.row - b.row) + Math.abs(a.col - b.col)).toBe(1);
        }
        expect(seen.size).toBe(40);
    });

    test('static board, decks, shuffle, and findNearestType invariants', () => {
        expect(BOARD_SQUARES).toHaveLength(40);
        BOARD_SQUARES.forEach((sq, i) => {
            expect(sq).toMatchObject({ position: i, name: expect.any(String), type: expect.any(String) });
        });
        expect([BOARD_SQUARES[0].type, BOARD_SQUARES[10].type, BOARD_SQUARES[30].type]).toEqual(['go', 'jail', 'go_to_jail']);
        for (const color of ['Brown', 'Light Blue', 'Pink', 'Orange', 'Red', 'Yellow', 'Green', 'Dark Blue']) {
            expect(typeof HOUSE_COSTS[color]).toBe('number');
        }
        expect(CHANCE_CARDS).toHaveLength(16);
        expect(COMMUNITY_CHEST_CARDS).toHaveLength(16);
        for (const card of [...CHANCE_CARDS, ...COMMUNITY_CHEST_CARDS]) {
            expect(card).toMatchObject({ id: expect.any(String), text: expect.any(String), action: { type: expect.any(String) } });
        }

        const deck = Array.from({ length: 16 }, (_, i) => i + 1);
        const copy = [...deck];
        const shuffled = shuffleDeck(deck);
        expect(deck).toEqual(copy);
        expect([...shuffled].sort((a, b) => a - b)).toEqual(deck);
        expect(Array.from({ length: 10 }, () => JSON.stringify(shuffleDeck(deck)) !== JSON.stringify(deck)).some(Boolean)).toBe(true);

        for (const [pos, type, expected] of [
            [0, 'railroad', 5], [6, 'railroad', 15], [16, 'railroad', 25], [26, 'railroad', 35], [36, 'railroad', 5],
            [0, 'utility', 12], [13, 'utility', 28], [29, 'utility', 12],
        ]) {
            expect(findNearestType(pos, type)).toBe(expected);
        }
    });

    test('applyCardEffect handles every card action type', () => {
        // advance_to (with & without GO), advance_nearest (with & without GO), back_3 (with & without wrap)
        const p = (pos, cash = 1000) => [{ userId: 'p1', name: 'Alice', cash, position: pos, bankrupt: false, inJail: false, jailTurns: 0, doubleCount: 0, diceRolled: false }];
        expect(runCard({ action: { type: 'advance_to', position: 5 } }, makeBoardState([], p(30))).state.players[0]).toMatchObject({ position: 5, cash: 1200 });
        expect(runCard({ action: { type: 'advance_to', position: 24 } }, makeBoardState([], p(3))).state.players[0]).toMatchObject({ position: 24, cash: 1000 });
        expect(runCard({ action: { type: 'advance_nearest', nearestType: 'railroad' } }, makeBoardState([], p(38))).state.players[0]).toMatchObject({ position: 5, cash: 1200 });
        expect(runCard({ action: { type: 'back_3' } }, makeBoardState([], p(14))).state.players[0].position).toBe(11);
        expect(runCard({ action: { type: 'back_3' } }, makeBoardState([], p(2))).state.players[0].position).toBe(39);
        expect(runCard({ action: { type: 'go_to_jail' } }, makeBoardState()).state.players[0]).toMatchObject({ position: 10, inJail: true });
        expect(runCard({ action: { type: 'get_out_of_jail' } }, makeBoardState()).state.players[0].hasGetOutOfJailCard).toBe(true);

        // Cash transfers, multi-player (skipping bankrupt), repairs
        const col = runCard({ action: { type: 'collect', amount: 150 } }, makeBoardState());
        expect(col.state.players.map(pl => pl.cash)).toEqual([1650, 1500, 1500]);
        expect(col.message.length).toBeGreaterThan(0);
        expect(runCard({ action: { type: 'pay', amount: 50 } }, makeBoardState()).state.players[0].cash).toBe(1450);
        expect(runCard({ action: { type: 'collect_from_each', amount: 50 } }, makeBoardState()).state.players.map(pl => pl.cash)).toEqual([1600, 1450, 1450]);
        expect(runCard({ action: { type: 'pay_to_each', amount: 50 } }, makeBoardState()).state.players.map(pl => pl.cash)).toEqual([1400, 1550, 1550]);

        const withBankrupt = makeBoardState();
        withBankrupt.players[1].bankrupt = true;
        expect(runCard({ action: { type: 'collect_from_each', amount: 50 } }, withBankrupt).state.players.map(pl => pl.cash)).toEqual([1550, 1500, 1450]);

        const repairProps = [makeProp({ id: 'p0', ownerId: 'p1', houses: 2 }), makeProp({ id: 'p1', ownerId: 'p1', houses: 5 })];
        expect(runCard({ action: { type: 'repairs', perHouse: 25, perHotel: 100 } }, makeBoardState(repairProps, p(0, 1500))).state.players[0].cash).toBe(1350);
        expect(runCard({ action: { type: 'repairs', perHouse: 25, perHotel: 100 } }, makeBoardState([makeProp({ id: 'p0', ownerId: 'p1', houses: 0 })], p(0, 1500))).state.players[0].cash).toBe(1500);
    });
});

describe('display mirrors, money rounding, helpers, and audit', () => {
    test('log-format.js formats money, company tickers, viewer "You", and hotseat names', () => {
        function loadLogFormat({ viewer = 'Alex', hotseat = false } = {}) {
            const sandbox = {};
            sandbox.window = sandbox;
            vm.createContext(sandbox);
            sandbox.formatMoney = require(path.join(ROOT, 'src/js/ui.js')).formatMoney;
            sandbox.escapeHtml = value => String(value);
            vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/js/game/share-deals.js'), 'utf8'), sandbox);
            vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/js/game/log-format.js'), 'utf8'), sandbox);
            vm.runInContext(`var currentPlayerData = ${JSON.stringify({ name: viewer })}; var isHotseatMode = ${hotseat};`, sandbox);
            return (type, data) => sandbox.formatLogEventHtml(type, data).replace(/<[^>]+>/g, '');
        }
        const text = loadLogFormat();
        expect(text('payment', { from: 'Kim', to: 'Sam', amount: 75 })).toBe('Kim paid $75 to Sam');
        expect(text('payment', { from: 'Kim', to: 'Sam', amount: 1250.5 })).toBe('Kim paid $1,250.50 to Sam');
        expect(text('debt_issued', { issuer: '[MBS]', actor: 'Kim', amount: 100, interestRate: 5, termTurns: 10 })).toBe('Kim borrowed $100 for MBS over 10 turns at 5% per turn');
        expect(text('debt_issued', { issuer: '[MBS]', actor: 'Alex', amount: 100, interestRate: 5, termTurns: 10 })).toBe('You borrowed $100 for MBS over 10 turns at 5% per turn');
        expect(text('bankruptcy', { player: 'Alex' })).toBe('You went bankrupt');
        expect(text('interest_accrual', { player: 'Alex', interestCharged: 5 })).toBe('You were charged $5 in interest');
        expect(text('trade_offer_expired', { proposer: 'Alex', recipient: 'Kim' })).toBe('Your trade offer to Kim expired');
        expect(text('trade_offer_proposed', { proposer: 'Sam', recipient: 'Alex' })).toBe('Sam proposed a trade with you');
        expect(text('trade_offer_accepted', { accepter: 'Kim', proposer: 'Alex' })).toBe('Kim accepted your trade offer');
        expect(text('payment', { from: 'Kim', to: 'Alex', amount: 5 })).toBe('Kim paid $5 to you');
        expect(text('payment', { from: 'Alexa', to: 'Sam', amount: 5 })).toBe('Alexa paid $5 to Sam');
        expect(loadLogFormat({ hotseat: true })('payment', { from: 'Alex', to: 'Sam', amount: 5 })).toBe('Alex paid $5 to Sam');
    });

    test('share-deals.js computes even trades and new-share issuance previews', () => {
        const sandbox = {};
        sandbox.window = sandbox;
        vm.createContext(sandbox);
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/js/game/share-deals.js'), 'utf8'), sandbox);
        const { ShareDeals } = sandbox;

        const gameState = {
            players: [{ userId: 'priya', name: 'Priya', properties: [] }, { userId: 'lee', name: 'Lee', properties: [{ id: 'p1', value: 2000 }] }],
            properties: [{ id: 'p1', name: 'Boardwalk', price: 2000 }],
            corporations: [{ id: 'mbs', ticker: 'MBS', totalShares: 12000, chairmanId: 'priya', shareholders: [{ userId: 'priya', shares: 9000 }, { userId: 'lee', shares: 3000 }] }],
        };
        const options = { netAssetValue: () => 10000, jailCardId: 'jail' };
        const terms = shares => ({ player1Id: 'lee', player2Id: 'priya', player1AssetIds: ['p1'], player1PropertiesToCorpId: 'mbs', player2Shares: shares ? [{ corpId: 'mbs', shares }] : [] });
        const row = (summary, label) => summary.rows.find(r => r.label === label)?.value;

        expect(ShareDeals.summarize(gameState, terms(1), 'lee', options).evenShares).toEqual({ ticker: 'MBS', shares: 1500, total: 12000 });
        expect(ShareDeals.summarize(gameState, terms(0), 'lee', options).evenShares?.shares).toBe(1500);
        expect(row(ShareDeals.summarize(gameState, terms(1500), 'lee', options), 'Your net worth')).toBe('No change');
        expect(row(ShareDeals.summarize(gameState, terms(1500), 'priya', options), 'Your net worth')).toBe('No change');

        const issue = (newShares, viewer, extra = {}) => ShareDeals.summarizeShareIssue(gameState, {
            player1Id: 'priya', player1CorpId: 'mbs', player2Id: 'lee', player2AssetIds: ['p1'], player1NewShares: newShares, ...extra,
        }, 'player1', viewer, options);
        expect(issue(0, 'lee').fairShares).toBe(2400);
        expect(row(issue(2400, 'lee'), 'Your net worth')).toBe('No change');
        expect(row(issue(2400, 'priya'), 'Your net worth')).toBe('No change');
        expect(issue(2400, 'lee').warnings).toEqual([]);
        const over = issue(3600, 'priya');
        expect(row(over, 'Your net worth')).toMatch(/^−/);
        expect(over.warnings.join(' ')).toMatch(/1,200 more than fair/);
        expect(issue(0, 'lee', { player1Cash: 500 }).fairShares).toBe(1800);
        expect(issue(10, 'lee', { player2CorpId: 'cdo' })).toBeNull();
    });

    test('money amounts round in whole cents and debt payoff never overcharges', () => {
        const base = () => {
            const s = normalizeState({
                currentPlayerIndex: 0,
                players: [
                    { userId: 'alice', name: 'Alice', cash: 1500, position: 0, bankrupt: false, inJail: false, jailTurns: 0, hasGetOutOfJailCard: false, doubleCount: 0, diceRolled: true, properties: [], corporations: [], debts: [] },
                    { userId: 'bob', name: 'Bob', cash: 1500, position: 0, bankrupt: false, inJail: false, jailTurns: 0, hasGetOutOfJailCard: false, doubleCount: 0, diceRolled: true, properties: [], corporations: [], debts: [] },
                ],
                properties: MONOPOLY_PROPERTIES.map((prop, i) => ({ ...prop, id: `prop-${i}`, ownerId: null, ownerName: null, houses: 0 })),
                corporations: [], marketOffers: [], gameLog: [], settings: { passGoAmount: 200, startingCash: 1500, interestRate: 5 },
                chanceCards: [], communityChestCards: [], lastDiceRoll: null, lastCardDrawn: null, ended: false,
            });
            Object.assign(s.properties.find(p => p.id === 'prop-26'), { ownerId: 'alice', ownerName: 'Alice' });
            return s;
        };
        const paid = applyAction(base(), 'alice', { type: 'manual_payment', payload: { fromPlayerId: 'alice', toPlayerId: 'bob', amount: 12.555 } }).state;
        expect(paid.players[0].cash).toBe(1487.44);
        expect(paid.players[1].cash).toBe(1512.56);
        expect(paid.gameLog.at(-1).message).toContain('$12.56');
        expect(() => applyAction(base(), 'alice', { type: 'manual_payment', payload: { fromPlayerId: 'alice', toPlayerId: 'bob', amount: 0.004 } })).toThrow(GameRuleError);

        let { state } = applyAction(base(), 'alice', { type: 'issue_debt', payload: { amount: 100 } });
        ({ state } = applyAction(state, 'alice', { type: 'pay_debt', payload: { debtId: state.players[0].debts[0].id, amount: 40 } }));
        expect(state.players[0].debts[0].principal).toBe(60);
        expect(state.players[0].cash).toBe(1560);
        ({ state } = applyAction(state, 'alice', { type: 'pay_debt', payload: { debtId: state.players[0].debts[0].id, amount: 150 } }));
        expect(state.players[0].debts).toHaveLength(0);
        expect(state.players[0].cash).toBe(1500);

        let { state: fp } = applyAction(base(), 'alice', { type: 'issue_debt', payload: { amount: 100 } });
        fp.players[0].debts[0].principal = 105.0000001;
        ({ state: fp } = applyAction(fp, 'alice', { type: 'pay_debt', payload: { debtId: fp.players[0].debts[0].id, amount: 105 } }));
        expect(fp.players[0].debts).toHaveLength(0);
    });

    test('input helpers and game action audit logging', () => {
        expect(normalizeEmail('  User@Example.COM  ')).toBe('user@example.com');
        expect(normalizeEmail(null)).toBe('');
        expect(normalizeEmail(12345)).toBe('');
        expect(isValidEmail('user@example.com')).toBe(true);
        expect(isValidEmail('missing-at')).toBe(false);
        expect(normalizeInviteCode(' ab12cd ')).toBe('AB12CD');
        expect(normalizeInviteCode(null)).toBe('');

        const record = buildGameActionAuditRecord({
            game: { id: 'game-1', room_id: 'room-1', state_version: 2 },
            updatedGame: { id: 'game-1', room_id: 'room-1', state_version: 3, game_state: JSON.stringify({ ended: false }) },
            actorUserId: 'user-1', actionId: 'action-1', actionType: 'end_turn', events: [{ type: 'turn_end' }],
        });
        expect(record).toMatchObject({ event: 'game_action', gameId: 'game-1', roomId: 'room-1', actorUserId: 'user-1', actionId: 'action-1', actionType: 'end_turn', oldVersion: 2, newVersion: 3, eventCount: 1, ended: false, createdAt: expect.any(String) });

        const spy = jest.spyOn(console, 'info').mockImplementation(() => {});
        logGameActionAudit(record, { actionAuditLogEnabled: false });
        expect(spy).not.toHaveBeenCalled();
        logGameActionAudit(record, { actionAuditLogEnabled: true });
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toContain('[game_action]');
        spy.mockRestore();
    });
});
