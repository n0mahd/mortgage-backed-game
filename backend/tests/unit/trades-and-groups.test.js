'use strict';

// Trade consent, counteroffers, expiry, Get Out of Jail Free card trades,
// share trades, property-into-LLC trades, majority chairman gains, and
// built-group locks.

const {
    MONOPOLY_PROPERTIES,
    JAIL_CARD_ASSET_ID,
    applyAction,
    normalizeState,
    GameRuleError,
} = require('../../domain/gameRules');

const BROWN = ['prop-0', 'prop-1'];
const ORANGE = ['prop-10', 'prop-11', 'prop-12'];

function makePlayer(userId, name, overrides = {}) {
    return {
        userId, name, cash: 1500, position: 0, bankrupt: false, inJail: false, jailTurns: 0,
        hasGetOutOfJailCard: false, doubleCount: 0, diceRolled: false, properties: [], corporations: [], debts: [],
        ...overrides,
    };
}

function makeState({ alice = {}, bob = {}, extraPlayers = [] } = {}) {
    const state = normalizeState({
        currentPlayerIndex: 0,
        players: [makePlayer('alice', 'Alice', alice), makePlayer('bob', 'Bob', bob), ...extraPlayers],
        properties: MONOPOLY_PROPERTIES.map((prop, i) => ({ ...prop, id: `prop-${i}`, ownerId: null, ownerName: null, houses: 0 })),
        corporations: [], marketOffers: [], gameLog: [],
        settings: { passGoAmount: 200, startingCash: 1500, interestRate: 5 },
        chanceCards: [], communityChestCards: [], lastDiceRoll: null, lastCardDrawn: null, ended: false,
    });
    own(state, ['prop-1'], 'bob', 'Bob');
    return state;
}

function own(state, ids, ownerId, ownerName, houses = 0) {
    ids.forEach(id => Object.assign(state.properties.find(p => p.id === id), { ownerId, ownerName, houses }));
    return state;
}

const actEv = (s, u, type, payload = {}, options = {}) => applyAction(s, u, { type, payload }, options);
const act = (s, u, type, payload = {}, options = {}) => actEv(s, u, type, payload, options).state;
const byId = (s, id) => s.players.find(p => p.userId === id);
const propose = (s, u, payload) => actEv(s, u, 'propose_trade', { player1Id: 'alice', player2Id: 'bob', player1Cash: 0, player2Cash: 0, player1AssetIds: [], player2AssetIds: [], ...payload });

function refused(fn, message) {
    let error;
    try { fn(); } catch (err) { error = err; }
    expect(error).toBeInstanceOf(GameRuleError);
    if (message) expect(error.message).toMatch(message);
}

describe('trade consent, expiry, and counteroffers', () => {
    test('propose/accept/decline/host-cancel lifecycle never moves assets without consent', () => {
        const proposed = propose(makeState(), 'alice', { player1Cash: 100, player2AssetIds: ['prop-1'] });
        const offer = proposed.state.marketOffers[0];
        expect(offer).toMatchObject({ status: 'pending', proposedById: 'alice', recipientId: 'bob' });
        expect(byId(proposed.state, 'alice').cash).toBe(1500);
        expect(proposed.state.properties.find(p => p.id === 'prop-1').ownerId).toBe('bob');

        // Proposer cannot accept own offer; recipient acceptance executes
        refused(() => act(proposed.state, 'alice', 'accept_trade', { offerId: offer.id }));
        const accepted = actEv(proposed.state, 'bob', 'accept_trade', { offerId: offer.id });
        expect([byId(accepted.state, 'alice').cash, byId(accepted.state, 'bob').cash, accepted.state.properties.find(p => p.id === 'prop-1').ownerId]).toEqual([1400, 1600, 'alice']);

        // Decline & host cancel vs non-host 403
        expect(act(proposed.state, 'bob', 'cancel_trade', { offerId: offer.id }).marketOffers[0].status).toBe('declined');
        refused(() => act(proposed.state, 'bob', 'host_cancel_trade_offer', { offerId: offer.id }, { hostId: 'alice' }), /Only the host/);
        expect(act(proposed.state, 'alice', 'host_cancel_trade_offer', { offerId: offer.id }, { hostId: 'alice' }).marketOffers[0]).toMatchObject({ status: 'canceled', cancelReason: 'host' });
    });

    test('expired offers clear cleanly; bankrupt players and stale ownership are refused', () => {
        const expAccept = propose(makeState(), 'alice', { player1Cash: 100, player2AssetIds: ['prop-1'] }).state;
        expAccept.marketOffers[0].expiresAt = '2000-01-01T00:00:00.000Z';
        const res = actEv(expAccept, 'bob', 'accept_trade', { offerId: expAccept.marketOffers[0].id });
        expect(res.state.marketOffers[0]).toMatchObject({ status: 'expired', cancelReason: 'timeout' });
        expect(res.state.properties.find(p => p.id === 'prop-1').ownerId).toBe('bob');

        const expTurn = propose(makeState(), 'alice', { player1Cash: 100, player2AssetIds: ['prop-1'] }).state;
        expTurn.players[0].diceRolled = true;
        expTurn.marketOffers[0].expiresAt = '2000-01-01T00:00:00.000Z';
        expect(act(expTurn, 'alice', 'end_turn').marketOffers[0].status).toBe('expired');

        // Bankrupt proposer/recipient & stale property ownership
        const bp = makeState({ alice: { bankrupt: true } });
        refused(() => propose(bp, 'alice', { player1Cash: 100, player2AssetIds: ['prop-1'] }), /out of the game/);
        const stale = propose(makeState(), 'alice', { player1Cash: 100, player2AssetIds: ['prop-1'] }).state;
        own(stale, ['prop-1'], 'alice', 'Alice');
        refused(() => act(stale, 'bob', 'accept_trade', { offerId: stale.marketOffers[0].id }), /only trade property you own/);
        const bpRecip = propose(makeState(), 'alice', { player1Cash: 100, player2AssetIds: ['prop-1'] }).state;
        bpRecip.players[1].bankrupt = true;
        refused(() => act(bpRecip, 'bob', 'accept_trade', { offerId: bpRecip.marketOffers[0].id }), /out of the game/);
    });

    test('counteroffers close original, restrict to recipient & same two players, and refuse closed/expired offers', () => {
        const s0 = makeState({ extraPlayers: [makePlayer('carol', 'Carol')] });
        const proposed = propose(s0, 'alice', { player1Cash: 100, player2AssetIds: ['prop-1'] }).state;
        const oid = proposed.marketOffers[0].id;
        refused(() => propose(proposed, 'alice', { player1Id: 'bob', player2Id: 'alice', player1AssetIds: ['prop-1'], player2Cash: 150, counterOfferId: oid }), /Only the player an offer was made to/);
        refused(() => propose(proposed, 'bob', { player1Id: 'bob', player2Id: 'carol', player1AssetIds: ['prop-1'], player2Cash: 150, counterOfferId: oid }), /same two players/);

        const countered = propose(proposed, 'bob', { player1Id: 'bob', player2Id: 'alice', player1AssetIds: ['prop-1'], player2Cash: 150, counterOfferId: oid }).state;
        const [orig, reply] = countered.marketOffers;
        expect(orig).toMatchObject({ status: 'countered', counteredByOfferId: reply.id });
        expect(reply).toMatchObject({ status: 'pending', proposedById: 'bob', recipientId: 'alice', counterToOfferId: oid });
        refused(() => act(countered, 'bob', 'accept_trade', { offerId: oid }), /has closed/);
        const done = act(countered, 'alice', 'accept_trade', { offerId: reply.id });
        expect([byId(done, 'alice').cash, done.properties.find(p => p.id === 'prop-1').ownerId]).toEqual([1350, 'alice']);

        const declined = act(proposed, 'bob', 'cancel_trade', { offerId: oid });
        refused(() => propose(declined, 'bob', { player1Id: 'bob', player2Id: 'alice', player1AssetIds: ['prop-1'], player2Cash: 150, counterOfferId: oid }), /has closed/);
        proposed.marketOffers[0].expiresAt = '2000-01-01T00:00:00.000Z';
        refused(() => propose(proposed, 'bob', { player1Id: 'bob', player2Id: 'alice', player1AssetIds: ['prop-1'], player2Cash: 150, counterOfferId: oid }), /has expired/);
    });

    test('trading Get Out of Jail Free cards: sell, bundle, use, and ownership/duplicate guards', () => {
        const s = makeState({ alice: { hasGetOutOfJailCard: true }, bob: { position: 10, inJail: true } });
        const offered = propose(s, 'bob', { player1AssetIds: [JAIL_CARD_ASSET_ID], player2Cash: 40 }).state;
        expect(byId(offered, 'alice').hasGetOutOfJailCard).toBe(true);
        let after = act(offered, 'alice', 'accept_trade', { offerId: offered.marketOffers[0].id });
        expect([byId(after, 'alice').hasGetOutOfJailCard, byId(after, 'bob').hasGetOutOfJailCard, byId(after, 'alice').cash]).toEqual([false, true, 1540]);
        after = act(act(after, 'alice', 'roll_dice', {}, { dice: [1, 2] }), 'alice', 'end_turn');
        expect(byId(act(after, 'bob', 'use_get_out_of_jail_card'), 'bob')).toMatchObject({ inJail: false, hasGetOutOfJailCard: false });

        // Bundle with property
        const bundle = own(makeState({ alice: { hasGetOutOfJailCard: true } }), ['prop-0'], 'alice', 'Alice');
        const bProp = propose(bundle, 'alice', { player1AssetIds: ['prop-0', JAIL_CARD_ASSET_ID], player2Cash: 200 }).state;
        const bAcc = act(bProp, 'bob', 'accept_trade', { offerId: bProp.marketOffers[0].id });
        expect(bAcc.properties.find(p => p.id === 'prop-0').ownerId).toBe('bob');
        expect(byId(bAcc, 'bob').hasGetOutOfJailCard).toBe(true);

        // Guards: no card, used before accept, buyer already holds one
        refused(() => propose(makeState(), 'alice', { player1AssetIds: [JAIL_CARD_ASSET_ID], player2Cash: 50 }), /no Get Out of Jail Free card/);
        refused(() => propose(makeState({ alice: { hasGetOutOfJailCard: true }, bob: { hasGetOutOfJailCard: true } }), 'alice', { player1AssetIds: [JAIL_CARD_ASSET_ID], player2Cash: 50 }), /already holds/);
        const staleCard = propose(makeState({ alice: { hasGetOutOfJailCard: true, position: 10, inJail: true } }), 'alice', { player1AssetIds: [JAIL_CARD_ASSET_ID], player2Cash: 50 }).state;
        const usedFirst = act(staleCard, 'alice', 'use_get_out_of_jail_card');
        refused(() => act(usedFirst, 'bob', 'accept_trade', { offerId: staleCard.marketOffers[0].id }), /no Get Out of Jail Free card/);
    });
});

describe('LLC share trades, property-into-LLC, majority chair, and built-group locks', () => {
    function withLlc(totalShares = 10) {
        const s = own(makeState(), ['prop-3'], 'alice', 'Alice');
        const after = act(s, 'alice', 'create_ipo', { ticker: 'ALC', totalShares, assetIds: ['prop-3'] });
        return { state: after, corp: after.corporations[0] };
    }
    const sharesOf = (s, cid, uid) => s.corporations.find(c => c.id === cid).shareholders.find(h => h.userId === uid)?.shares || 0;

    test('share trades, gifts, onward trades, majority chair gain, and stale/insolvent guards', () => {
        const { state, corp } = withLlc(10);
        // Trade shares + gift + onward trade
        const p1 = propose(state, 'alice', { player1Shares: [{ corpId: corp.id, shares: 4 }], player2Cash: 150 }).state;
        let s = act(p1, 'bob', 'accept_trade', { offerId: p1.marketOffers[0].id });
        expect([sharesOf(s, corp.id, 'alice'), sharesOf(s, corp.id, 'bob'), s.corporations[0].chairmanId]).toEqual([6, 4, 'alice']);

        // 50% is not majority; 60% makes Bob chairman; appointed chairman is kept on further buys
        const sell = (st, n) => {
            const cid = st.corporations[0].id;
            const p = propose(st, 'bob', { player1Id: 'bob', player2Id: 'alice', player1Cash: 10 * n, player2Shares: [{ corpId: cid, shares: n }] }).state;
            return actEv(p, 'alice', 'accept_trade', { offerId: p.marketOffers.find(o => o.status === 'pending').id });
        };
        expect(sell(withLlc(10).state, 5).state.corporations[0].chairmanId).toBe('alice');
        const maj = sell(withLlc(10).state, 6);
        expect(maj.state.corporations[0].chairmanId).toBe('bob');
        expect(maj.events.some(e => e.type === 'chairman_changed' && e.data.method === 'majority-gained')).toBe(true);
        let kept = act(maj.state, 'bob', 'change_chairman', { corpId: maj.state.corporations[0].id, candidateUserId: 'alice' });
        kept = sell(kept, 1).state;
        expect(kept.corporations[0].chairmanId).toBe('alice');

        // Over-share, insolvent, and stale share guards
        refused(() => propose(state, 'alice', { player1Shares: [{ corpId: corp.id, shares: 11 }] }));
        const stale = propose(state, 'alice', { player1Shares: [{ corpId: corp.id, shares: 10 }] }).state;
        stale.corporations[0].shareholders[0].shares = 5;
        stale.corporations[0].treasuryShares = 5;
        refused(() => act(stale, 'bob', 'accept_trade', { offerId: stale.marketOffers[0].id }), /doesn't have/);
        state.corporations[0].insolvent = true;
        refused(() => propose(state, 'alice', { player1Shares: [{ corpId: corp.id, shares: 1 }] }), /went bust/);
    });

    test('trading property into an LLC for shares and runner/solvent guards', () => {
        const { state, corp } = withLlc(12);
        const p = propose(state, 'bob', { player2AssetIds: ['prop-1'], player2PropertiesToCorpId: corp.id, player1Shares: [{ corpId: corp.id, shares: 3 }] }).state;
        const after = act(p, 'alice', 'accept_trade', { offerId: p.marketOffers[0].id });
        expect(after.properties.find(pr => pr.id === 'prop-1')).toMatchObject({ ownerId: corp.id, ownerName: '[ALC]' });
        expect([sharesOf(after, corp.id, 'bob'), sharesOf(after, corp.id, 'alice')]).toEqual([3, 9]);

        // Only receiver's LLC; requires property; solvent; fails if receiver loses control before accept
        own(state, ['prop-5'], 'alice', 'Alice');
        refused(() => propose(state, 'alice', { player1AssetIds: ['prop-5'], player1PropertiesToCorpId: corp.id, player2Cash: 10 }), /Bob does not run ALC/);
        refused(() => propose(state, 'bob', { player2Cash: 10, player2PropertiesToCorpId: corp.id }), /property/);
        const lostControl = propose(state, 'bob', { player2AssetIds: ['prop-1'], player2PropertiesToCorpId: corp.id, player1Shares: [{ corpId: corp.id, shares: 3 }] }).state;
        Object.assign(lostControl.corporations[0], { chairmanId: 'bob', chairmanName: 'Bob', shareholders: [{ userId: 'alice', name: 'Alice', shares: 6 }, { userId: 'bob', name: 'Bob', shares: 6 }] });
        refused(() => act(lostControl, 'alice', 'accept_trade', { offerId: lostControl.marketOffers[0].id }), /Alice does not run ALC/);
    });

    test('built colour groups cannot be split by trade or partial IPO, but whole-group IPO keeps houses and trades shares', () => {
        const builtOrange = (houses = 1) => {
            const s = own(makeState(), ORANGE, 'alice', 'Alice');
            s.properties.find(p => p.id === ORANGE[0]).houses = houses;
            return s;
        };
        // Built street, unbuilt sibling, counterparty request, built-after-offer, removed legacy `trade`, trade into LLC
        refused(() => propose(builtOrange(), 'alice', { player1AssetIds: [ORANGE[0]], player2Cash: 300 }), /buildings/);
        refused(() => propose(builtOrange(), 'alice', { player1AssetIds: [ORANGE[1]], player2Cash: 300 }), /buildings/);
        refused(() => propose(builtOrange(), 'bob', { player1AssetIds: [ORANGE[2]], player2Cash: 300 }), /buildings/);
        refused(() => act(builtOrange(), 'alice', 'trade', { player1Id: 'alice', player2Id: 'bob', player2Cash: 300 }), /isn't available/);

        const preBuilt = own(makeState(), ORANGE, 'alice', 'Alice');
        const offerBefore = propose(preBuilt, 'bob', { player1AssetIds: [ORANGE[0]], player2Cash: 300 }).state;
        offerBefore.properties.find(p => p.id === ORANGE[1]).houses = 2;
        refused(() => act(offerBefore, 'alice', 'accept_trade', { offerId: offerBefore.marketOffers[0].id }), /buildings/);

        let sLlc = own(builtOrange(), ['prop-3'], 'bob', 'Bob');
        sLlc.currentPlayerIndex = 1;
        sLlc = act(sLlc, 'bob', 'create_ipo', { ticker: 'BOB', totalShares: 10, assetIds: ['prop-3'] });
        refused(() => propose(sLlc, 'alice', { player1AssetIds: [ORANGE[0]], player1PropertiesToCorpId: sLlc.corporations[0].id, player2Shares: [{ corpId: sLlc.corporations[0].id, shares: 3 }] }), /buildings/);

        // Unbuilt groups & other groups remain tradeable
        const unbuilt = own(makeState(), ORANGE, 'alice', 'Alice');
        const uOffer = propose(unbuilt, 'alice', { player1AssetIds: [ORANGE[0]], player2Cash: 300 }).state;
        expect(act(uOffer, 'bob', 'accept_trade', { offerId: uOffer.marketOffers[0].id }).properties.find(p => p.id === ORANGE[0]).ownerId).toBe('bob');
        expect(propose(own(builtOrange(), BROWN, 'alice', 'Alice'), 'alice', { player1AssetIds: [BROWN[0]], player2Cash: 100 }).state.marketOffers).toHaveLength(1);

        // Partial built IPO refused; whole built IPO preserves houses and allows share trades
        refused(() => act(builtOrange(), 'alice', 'create_ipo', { ticker: 'ORNG', totalShares: 10, assetIds: [ORANGE[0]] }), /whole/);
        const ipo = act(builtOrange(3), 'alice', 'create_ipo', { ticker: 'ORNG', totalShares: 10, assetIds: ORANGE });
        expect(ipo.properties.find(p => p.id === ORANGE[0]).houses).toBe(3);
        const sOffer = propose(ipo, 'alice', { player1Shares: [{ corpId: ipo.corporations[0].id, shares: 6 }], player2Cash: 400 }).state;
        expect(sharesOf(act(sOffer, 'bob', 'accept_trade', { offerId: sOffer.marketOffers[0].id }), ipo.corporations[0].id, 'bob')).toBe(6);
    });
});
