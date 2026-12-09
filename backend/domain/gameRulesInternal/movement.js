// A turn on the board: dice, jail, moving, landing, rent, cards, buying
// property and houses.

const { shareholderRentDue } = require('./corporateFinance');
const {
    BOARD_SQUARES,
    HOUSE_COSTS,
    JAIL_FINE_AMOUNT,
    CHANCE_CARDS,
    COMMUNITY_CHEST_CARDS,
    shuffleDeck,
    findNearestType,
    randomDie,
} = require('./board');
const { hasMovedThisTurn, makeEvent, log, roundCents, dollars, GameRuleError, notEnoughCash } = require('./util');
const { calculateRentForLanding, recordCashFlow, ownsCompleteGroup } = require('./ledger');
const {
    runCorporation,
    requireTreasuryCash,
    distributeCorporationRent,
    buyPropertyForCorporation,
    sharesFor,
} = require('./corporations');
const { payCreditorAvailableCash, getBankruptcyClaim, settleBankruptcyClaim } = require('./bankruptcy');

function rollDice(state, player, events, options) {
    if (player.diceRolled) throw new GameRuleError(400, "You've already rolled.");
    payClaimBeforeRolling(state, player, events);
    state.lastCardDrawn = null;
    const [die1, die2] = Array.isArray(options.dice) ? options.dice : [randomDie(), randomDie()];
    const total = die1 + die2;
    const isDoubles = die1 === die2;
    const wasInJail = player.inJail;
    state.lastDiceRoll = [die1, die2];

    if (!wasInJail && isDoubles) {
        player.doubleCount += 1;
        if (player.doubleCount >= 3) {
            sendToJail(player);
            log(state, `${player.name} rolled doubles 3 times - sent to Jail!`);
            events.push(makeEvent(player, 'dice_roll', { player: player.name, die1, die2, total, isDoubles, sentToJail: true }));
            return;
        }
    } else if (!wasInJail) {
        player.doubleCount = 0;
    }

    if (wasInJail) {
        if (isDoubles) {
            releaseFromJail(player);
            log(state, `${player.name} rolled doubles and left Jail.`);
        } else {
            player.jailTurns += 1;
            if (player.jailTurns >= 3) {
                player.cash -= JAIL_FINE_AMOUNT;
                recordCashFlow(state, player.userId, null, JAIL_FINE_AMOUNT, { kind: 'jail', note: 'Bail after a third turn in Jail' });
                releaseFromJail(player);
                events.push(makeEvent(player, 'forced_payment', { from: player.name, to: 'the Bank', amount: JAIL_FINE_AMOUNT, reason: 'Jail bail' }));
                log(state, `${player.name} paid $${JAIL_FINE_AMOUNT} bail after their third Jail turn.`);
            } else {
                player.diceRolled = true;
                log(state, `${player.name} is in Jail (turn ${player.jailTurns}/3). Rolled ${die1}+${die2}.`);
                events.push(makeEvent(player, 'dice_roll', { player: player.name, die1, die2, total, isDoubles, inJail: true }));
                return;
            }
        }
    }

    movePlayer(state, player, total, events);
    if (!isDoubles || wasInJail) player.diceRolled = true;
    if (wasInJail) player.doubleCount = 0;
    const square = BOARD_SQUARES[player.position];
    const rollLine = `${player.name} rolled ${die1}+${die2}=${total} - moved to ${square.name}`;
    log(state, rollLine);
    const rollEntry = state.gameLog[state.gameLog.length - 1];
    events.push(makeEvent(player, 'dice_roll', { player: player.name, die1, die2, total, isDoubles, square: square.name, jailReleased: wasInJail }));
    processLanding(state, player, square, total, events);
    // Doubles roll again, unless the landing (Go to Jail, a card) sent them to Jail.
    if (isDoubles && !wasInJail && !player.inJail) rollEntry.message = `${rollLine} (doubles - roll again!)`;
}

// Rent still owed from this turn's earlier roll (doubles) is paid before rolling again.
// Short of cash, the player raises it first or ends the turn (endTurn allows that).
function payClaimBeforeRolling(state, player, events) {
    const claim = getBankruptcyClaim(state, player.userId);
    if (!claim) return;
    const unpaid = Number(claim.unpaidAmount || 0);
    const short = roundCents(unpaid - Number(player.cash || 0));
    if (short > 0) {
        throw new GameRuleError(400, `Pay the ${dollars(unpaid)} you owe ${claim.creditorName} before rolling again: raise ${dollars(short)} more, or end your turn and go bankrupt.`);
    }
    if (settleBankruptcyClaim(state, player, events)) {
        throw new GameRuleError(400, `${claim.creditorName} is out of the game, so you can't pay what you owe them. End your turn.`);
    }
}

function payJailFine(state, player, events) {
    requireJailExitChoice(player);
    state.lastDiceRoll = null;
    player.cash -= JAIL_FINE_AMOUNT;
    recordCashFlow(state, player.userId, null, JAIL_FINE_AMOUNT, { kind: 'jail', note: 'Paid to leave Jail' });
    releaseFromJail(player);
    events.push(makeEvent(player, 'jail_fine_paid', { player: player.name, amount: JAIL_FINE_AMOUNT }));
    log(state, `${player.name} paid $${JAIL_FINE_AMOUNT} to leave Jail.`);
}

function useGetOutOfJailCard(state, player, events) {
    requireJailExitChoice(player);
    if (!player.hasGetOutOfJailCard) throw new GameRuleError(400, "You don't have a Get Out of Jail Free card.");
    state.lastDiceRoll = null;
    player.hasGetOutOfJailCard = false;
    releaseFromJail(player);
    events.push(makeEvent(player, 'jail_card_used', { player: player.name }));
    log(state, `${player.name} used a Get Out of Jail Free card.`);
}

function requireJailExitChoice(player) {
    if (!player.inJail) throw new GameRuleError(400, "You're not in Jail.");
    if (player.diceRolled) throw new GameRuleError(400, 'Pay the fine or use a card before you roll.');
}

function movePlayer(state, player, spaces, events) {
    const oldPos = player.position || 0;
    const newPos = (oldPos + spaces) % 40;
    if (newPos < oldPos) {
        const amount = state.settings.passGoAmount ?? 200;
        player.cash += amount;
        recordCashFlow(state, null, player.userId, amount, { kind: 'pass_go', note: 'Passed GO' });
        events.push(makeEvent(player, 'pass_go', { player: player.name, amount }));
        log(state, `${player.name} passed GO - collected $${amount}!`);
    }
    player.position = newPos;
}

function processLanding(state, player, square, diceTotal, events, options = {}) {
    if (!square) return;
    if (['property', 'railroad', 'utility'].includes(square.type)) {
        const prop = state.properties.find(p => p.id === square.propertyId);
        if (!prop || !prop.ownerId || prop.ownerId === player.userId) return;
        const owner = state.players.find(p => p.userId === prop.ownerId);
        const corporationOwner = owner ? null : state.corporations.find(corp => corp.id === prop.ownerId);
        if (!owner && !corporationOwner) return;
        if (owner && owner.bankrupt) return;
        if (corporationOwner && corporationOwner.insolvent) return;
        const fullRent = calculateRentForLanding(state, prop.id, diceTotal, options);
        if (owner) {
            payCreditorAvailableCash(state, player, { type: 'player', id: owner.userId, name: owner.name, entity: owner },
                fullRent, `Rent for ${square.name}`, events, { propertyId: prop.id, propertyName: prop.name });
            return;
        }
        payCorporationRent(state, player, corporationOwner, prop, `Rent for ${square.name}`, fullRent, events);
        return;
    }
    if (square.type === 'tax') {
        player.cash -= square.taxAmount;
        recordCashFlow(state, player.userId, null, square.taxAmount, { kind: 'tax', note: square.name });
        events.push(makeEvent(player, 'tax_payment', { from: player.name, to: 'the Bank', amount: square.taxAmount, reason: square.name }));
        log(state, `${player.name} paid $${square.taxAmount} to the Bank for ${square.name}`);
        return;
    }
    if (square.type === 'chance') drawCard(state, player, 'chance', events);
    if (square.type === 'community_chest') drawCard(state, player, 'community_chest', events);
    if (square.type === 'go_to_jail') {
        sendToJail(player);
        log(state, `${player.name} landed on Go to Jail!`);
    }
}

// "Advance to GO. Collect $200." names the Pass GO amount this game pays.
function cardWithHouseRules(state, card) {
    if (card.action?.type !== 'advance_to' || card.action.position !== 0) return card;
    return { ...card, text: card.text.replace('$200', `$${Number(state.settings.passGoAmount ?? 200)}`) };
}

function drawCard(state, player, deckType, events) {
    const key = deckType === 'chance' ? 'chanceCards' : 'communityChestCards';
    const source = deckType === 'chance' ? CHANCE_CARDS : COMMUNITY_CHEST_CARDS;
    if (!state[key] || state[key].length === 0) state[key] = shuffleDeck(source);
    const card = cardWithHouseRules(state, state[key].shift());
    const before = snapshotCardState(state, player);
    applyCardEffect(state, player, card, events, deckType);
    const effect = summarizeCardEffect(before, state, player);
    state.lastCardDrawn = {
        id: card.id,
        deckType,
        playerId: player.userId,
        playerName: player.name,
        card: card.text,
        effect,
        drawnAt: new Date().toISOString(),
    };
    events.push(makeEvent(player, 'card_draw', { player: player.name, deckType, card: card.text, effect }));
}

function applyCardEffect(state, player, card, events, deckType) {
    const action = card.action;
    const deckName = deckType === 'chance' ? 'Chance' : deckType === 'community_chest' ? 'Community Chest' : 'Card';
    const cardFlow = { kind: 'card', note: `${deckName}: ${card.text}` };
    const cardPassGo = { kind: 'pass_go', note: `Passed GO (${deckName} card)` };
    switch (action.type) {
        case 'advance_to': {
            const old = player.position;
            player.position = action.position;
            if (action.position < old || (action.position === 0 && old !== 0)) {
                player.cash += state.settings.passGoAmount ?? 200;
                recordCashFlow(state, null, player.userId, state.settings.passGoAmount ?? 200, cardPassGo);
            }
            processLanding(state, player, BOARD_SQUARES[player.position], state.lastDiceRoll ? state.lastDiceRoll[0] + state.lastDiceRoll[1] : 0, events);
            break;
        }
        case 'advance_nearest': {
            const nearest = findNearestType(player.position, action.nearestType);
            if (nearest < player.position) {
                player.cash += state.settings.passGoAmount ?? 200;
                recordCashFlow(state, null, player.userId, state.settings.passGoAmount ?? 200, cardPassGo);
            }
            player.position = nearest;
            processLanding(state, player, BOARD_SQUARES[player.position], state.lastDiceRoll ? state.lastDiceRoll[0] + state.lastDiceRoll[1] : 0, events, {
                rentMultiplier: action.rentMultiplier || 1,
                utilityMultiplier: action.utilityMultiplier || (action.nearestType === 'utility' ? 10 : null),
            });
            break;
        }
        case 'go_to_jail':
            sendToJail(player);
            break;
        case 'back_3':
            player.position = (player.position - 3 + 40) % 40;
            processLanding(state, player, BOARD_SQUARES[player.position], state.lastDiceRoll ? state.lastDiceRoll[0] + state.lastDiceRoll[1] : 0, events);
            break;
        case 'collect':
            player.cash += action.amount;
            recordCashFlow(state, null, player.userId, action.amount, cardFlow);
            break;
        case 'pay':
            player.cash -= action.amount;
            recordCashFlow(state, player.userId, null, action.amount, cardFlow);
            break;
        case 'collect_from_each':
            state.players.forEach(other => {
                if (other.userId !== player.userId && !other.bankrupt) {
                    other.cash -= action.amount;
                    player.cash += action.amount;
                    recordCashFlow(state, other.userId, player.userId, action.amount, cardFlow);
                }
            });
            break;
        case 'pay_to_each':
            state.players.forEach(other => {
                if (other.userId !== player.userId && !other.bankrupt) {
                    other.cash += action.amount;
                    player.cash -= action.amount;
                    recordCashFlow(state, player.userId, other.userId, action.amount, cardFlow);
                }
            });
            break;
        case 'get_out_of_jail':
            player.hasGetOutOfJailCard = true;
            break;
        case 'repairs': {
            let houses = 0;
            let hotels = 0;
            state.properties.forEach(prop => {
                if (prop.ownerId === player.userId) {
                    if (prop.houses === 5) hotels += 1;
                    else houses += prop.houses || 0;
                }
            });
            const repairCost = action.perHouse * houses + action.perHotel * hotels;
            player.cash -= repairCost;
            if (repairCost > 0) recordCashFlow(state, player.userId, null, repairCost, cardFlow);
            break;
        }
    }
    log(state, `${player.name} drew card: ${card.text}`);
}

function snapshotCardState(state, player) {
    return {
        player: {
            cash: Number(player.cash || 0),
            position: Number(player.position || 0),
            inJail: !!player.inJail,
            hasGetOutOfJailCard: !!player.hasGetOutOfJailCard,
        },
        others: state.players
            .filter(other => other.userId !== player.userId)
            .map(other => ({ userId: other.userId, cash: Number(other.cash || 0) })),
    };
}

function summarizeCardEffect(before, state, player) {
    const parts = [];
    const cashDelta = Number(player.cash || 0) - before.player.cash;
    if (cashDelta > 0) parts.push(`collected $${cashDelta.toFixed(2)}`);
    if (cashDelta < 0) parts.push(`paid $${Math.abs(cashDelta).toFixed(2)}`);
    if (Number(player.position || 0) !== before.player.position) {
        const square = BOARD_SQUARES[player.position || 0];
        parts.push(`moved to ${square ? square.name : `position ${player.position}`}`);
    }
    if (!before.player.inJail && player.inJail) parts.push('went to Jail');
    if (!before.player.hasGetOutOfJailCard && player.hasGetOutOfJailCard) parts.push('received a Get Out of Jail Free card');

    const otherDeltas = state.players
        .filter(other => other.userId !== player.userId)
        .map(other => {
            const previous = before.others.find(item => item.userId === other.userId);
            return previous ? Number(other.cash || 0) - previous.cash : 0;
        })
        .filter(delta => delta !== 0);
    if (otherDeltas.length > 0) parts.push('affected other players');
    return parts.length ? parts.join('; ') : 'no immediate cash or position change';
}

function buyProperty(state, player, payload, events) {
    if (!hasMovedThisTurn(state, player)) throw new GameRuleError(400, 'Roll the dice before buying a property.');
    const square = BOARD_SQUARES[player.position || 0];
    if (!square || !square.propertyId) throw new GameRuleError(400, "You're not on a property square.");
    const prop = state.properties.find(p => p.id === square.propertyId);
    if (!prop || prop.ownerId) throw new GameRuleError(400, 'That property is no longer for sale.');
    if (payload.corpId) {
        buyPropertyForCorporation(state, player, runCorporation(state, player, payload.corpId), prop, events);
        return;
    }
    if (player.cash < prop.price) throw notEnoughCash(player.cash, prop.price);
    prop.ownerId = player.userId;
    prop.ownerName = player.name;
    player.cash -= prop.price;
    recordCashFlow(state, player.userId, null, prop.price, { kind: 'purchase', note: `Bought ${prop.name}` });
    events.push(makeEvent(player, 'property_purchase', { buyer: player.name, property: prop.name, price: prop.price }));
    log(state, `${player.name} purchased ${prop.name} for $${prop.price.toFixed(2)}`);
}

// Builds on complete colour groups. With payload.corpId the runner builds on
// groups the corporation owns whole, paying from its treasury.
function buyHouses(state, player, payload, events) {
    const selections = payload.selections || {};
    const corp = payload.corpId ? runCorporation(state, player, payload.corpId) : null;
    const ownerId = corp ? corp.id : player.userId;
    let totalCost = 0;
    const changes = [];
    for (const [propId, deltaRaw] of Object.entries(selections)) {
        const delta = Number(deltaRaw);
        if (!Number.isInteger(delta) || delta <= 0) continue;
        const prop = state.properties.find(p => p.id === propId);
        if (!prop || prop.ownerId !== ownerId) throw new GameRuleError(400, corp ? `${corp.ticker} doesn't own that property.` : 'You can only build on properties you own.');
        if (!ownsCompleteGroup(state, ownerId, prop.color)) throw new GameRuleError(400, corp ? `${corp.ticker} must own the whole ${prop.color} set.` : 'Own the complete color set before building.');
        if (!HOUSE_COSTS[prop.color]) throw new GameRuleError(400, 'You can only build on streets.');
        if ((prop.houses || 0) + delta > 5) throw new GameRuleError(400, 'A street holds at most 4 houses and a hotel.');
        totalCost += delta * HOUSE_COSTS[prop.color];
        changes.push({ prop, delta });
    }
    if (changes.length === 0) throw new GameRuleError(400, 'Pick at least one house or hotel to build.');
    const housesFlow = { kind: 'houses', note: `Built on ${changes.map(({ prop, delta }) => `${prop.name} (+${delta})`).join(', ')}` };
    if (corp) {
        requireTreasuryCash(corp, totalCost);
        corp.cash = roundCents(Number(corp.cash || 0) - totalCost);
        recordCashFlow(state, corp.id, null, totalCost, housesFlow);
    } else {
        if (player.cash < totalCost) throw notEnoughCash(player.cash, totalCost);
        player.cash -= totalCost;
        recordCashFlow(state, player.userId, null, totalCost, housesFlow);
    }
    changes.forEach(({ prop, delta }) => { prop.houses = (prop.houses || 0) + delta; });
    const builder = corp ? `[${corp.ticker}]` : player.name;
    events.push(makeEvent(player, 'house_purchase', { player: builder, actor: player.name, cost: totalCost }));
    log(state, corp
        ? `${player.name} built houses/hotels for ${corp.ticker} for $${totalCost} from its treasury`
        : `${player.name} bought houses/hotels for $${totalCost}`);
}

// Rent on a corporation's property goes into its treasury. In Payout mode a
// shareholder pays only the part of the rent they don't own, and what the
// treasury receives goes straight on to the other shareholders.
function payCorporationRent(state, player, corp, prop, reason, fullRent, events) {
    const payout = corp.rentPolicy === 'payout';
    const ownShares = payout ? sharesFor(corp, player.userId) : 0;
    const due = payout ? shareholderRentDue(fullRent, ownShares, corp.totalShares) : fullRent;
    const extra = { propertyId: prop.id, propertyName: prop.name };
    if (due < fullRent) {
        extra.fullRent = fullRent;
        extra.ownPercent = Math.round((ownShares / Number(corp.totalShares || 1)) * 1000) / 10;
    }
    if (due <= 0) {
        log(state, `${player.name} owns all of ${corp.ticker}, so pays no rent on ${prop.name}`);
        return;
    }
    const paid = payCreditorAvailableCash(state, player, { type: 'corporation', id: corp.id, name: `[${corp.ticker}]`, entity: corp },
        due, reason, events, extra);
    distributeCorporationRent(state, corp, paid, player, events, prop.name);
}

// Going to Jail by any route ends the turn: no doubles re-roll and no Jail
// choice until the player's next turn.
function sendToJail(player) {
    player.position = 10;
    player.inJail = true;
    player.jailTurns = 0;
    player.doubleCount = 0;
    player.diceRolled = true;
}

function releaseFromJail(player) {
    player.inJail = false;
    player.jailTurns = 0;
    player.doubleCount = 0;
}

module.exports = {
    rollDice,
    payJailFine,
    useGetOutOfJailCard,
    applyCardEffect,
    buyProperty,
    buyHouses,
};
