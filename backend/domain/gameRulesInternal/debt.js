// Player and corporation debt: borrowing capacity, issue, pay, refinance,
// autopay, and the per-turn loan payments (terms and schedule maths live in
// loans.js).

const { v4: uuidv4 } = require('uuid');
const loans = require('./loans');
const { HOUSE_COSTS } = require('./board');
const { makeEvent, log, roundCents, positiveNumber, GameRuleError, notEnoughCash, dollars } = require('./util');
const {
    calculateCorporationAssetValue,
    calculateCorporationShareValue,
    recordCashFlow,
} = require('./ledger');
const { controlsCorporation, hasMajorityShares } = require('./corporations');

// Lenders keep a 10% equity cushion across the whole portfolio: a borrower's
// loans may total at most 90% of the book value of what they own. For a player
// that is their properties (price plus buildings) and their shares at book value
// (corporation NAV per share); for a corporation, its properties. No property is
// pledged to a particular loan. Loans made before a rule change stand.
const MAX_LOAN_TO_VALUE = 0.9;

function propertyBookValue(prop) {
    return Number(prop.price || 0) + Number(prop.houses || 0) * (HOUSE_COSTS[prop.color] || 0);
}

function portfolioBookValue(state, borrower) {
    // A corporation's properties are valued as in its NAV.
    if (!borrower.userId) return calculateCorporationAssetValue(state, borrower);
    const propertyValue = state.properties
        .filter(prop => prop.ownerId === borrower.userId)
        .reduce((sum, prop) => sum + propertyBookValue(prop), 0);
    const shareValue = state.corporations.reduce((sum, corp) => {
        const holding = (corp.shareholders || []).find(s => s.userId === borrower.userId);
        return sum + Number(holding?.shares || 0) * calculateCorporationShareValue(state, corp);
    }, 0);
    return propertyValue + shareValue;
}

// What the borrower can still borrow; loans being refinanced don't count as owed.
function borrowingCapacity(state, borrower, exceptDebts = new Set()) {
    const bookValue = roundCents(portfolioBookValue(state, borrower));
    const owed = roundCents((borrower.debts || [])
        .filter(debt => !exceptDebts.has(debt))
        .reduce((sum, debt) => sum + Number(debt.principal || 0), 0));
    const limit = roundCents(bookValue * MAX_LOAN_TO_VALUE);
    return { bookValue, owed, limit, available: Math.max(0, roundCents(limit - owed)) };
}

function requireBorrowingCapacity(state, borrower, amount, exceptDebts) {
    const capacity = borrowingCapacity(state, borrower, exceptDebts);
    if (amount > capacity.available) {
        const who = borrower.userId ? 'You' : (borrower.ticker || 'It');
        const owns = borrower.userId ? 'you own' : 'it owns';
        const owes = capacity.owed > 0 ? `, less the ${dollars(capacity.owed)} already owed` : '';
        throw new GameRuleError(400, `${who} can borrow up to ${dollars(capacity.available)}: loans can total 90% of the ${dollars(capacity.bookValue)} ${owns}${owes}.`);
    }
}

const AUTOPAY_CHOICE_ERROR = "Choose autopay 'pay_down', 'interest_only' or 'off'.";
const AUTOPAY_LABELS = { pay_down: 'pay down loan', interest_only: 'interest only', off: 'off' };

// The borrower picks the term (5 to 30 turns, in steps of 5) and the autopay mode; the rate is
// the one the host set when the game started. Without a term (older clients,
// agents) a loan runs 10 turns; without a mode, autopay pays it down.
function loanTerms(state, payload) {
    const termTurns = payload.termTurns === undefined || payload.termTurns === null || payload.termTurns === ''
        ? loans.DEFAULT_LOAN_TERM
        : Number(payload.termTurns);
    if (!loans.isLoanTerm(termTurns)) {
        throw new GameRuleError(400, `Choose a loan term of ${loans.MIN_LOAN_TERM} to ${loans.MAX_LOAN_TERM} turns, in steps of ${loans.LOAN_TERM_STEP}.`);
    }
    const autopay = payload.autopay === undefined ? 'pay_down' : loans.parseAutopay(payload.autopay);
    if (!autopay) throw new GameRuleError(400, AUTOPAY_CHOICE_ERROR);
    return {
        termTurns,
        turnsRemaining: termTurns,
        interestRate: Number(state.settings.loanRate),
        autopay,
    };
}

function describeLoan(amount, terms) {
    return `$${amount.toFixed(2)} over ${terms.termTurns} turn${terms.termTurns === 1 ? '' : 's'} at ${terms.interestRate}%${terms.autopay === 'pay_down' ? '' : `, autopay ${AUTOPAY_LABELS[terms.autopay]}`}`;
}

function issueDebt(state, player, payload, events) {
    const amount = positiveNumber(payload.amount, 'amount');
    const terms = loanTerms(state, payload);
    const { interestRate, termTurns } = terms;
    const issuerType = payload.issuerType === 'corporation' ? 'corporation' : 'player';
    if (issuerType === 'corporation') {
        const corp = state.corporations.find(c => c.id === payload.corpId);
        if (!corp) throw new GameRuleError(404, "That company isn't in this game.");
        if (corp.insolvent) throw new GameRuleError(400, 'That company went bust.');
        if (!controlsCorporation(corp, player.userId)) {
            throw new GameRuleError(403, "Only the company's chairman can borrow for it.");
        }
        requireBorrowingCapacity(state, corp, amount);
        corp.debts.push({ id: `debt-${uuidv4()}`, principal: amount, ...terms, issueDate: new Date().toISOString(), issuerType: 'corporation' });
        corp.cash = Number(corp.cash || 0) + amount;
        recordCashFlow(state, null, corp.id, amount, { kind: 'loan', note: 'New loan' });
        events.push(makeEvent(player, 'debt_issued', { issuer: `[${corp.ticker}]`, actor: player.name, amount, interestRate, termTurns }));
        log(state, `${player.name} borrowed for ${corp.ticker}: ${describeLoan(amount, terms)}.`);
        return;
    }
    requireBorrowingCapacity(state, player, amount);
    player.debts.push({ id: `debt-${uuidv4()}`, principal: amount, ...terms, issueDate: new Date().toISOString(), issuerType: 'player' });
    player.cash += amount;
    recordCashFlow(state, null, player.userId, amount, { kind: 'loan', note: 'New loan' });
    events.push(makeEvent(player, 'debt_issued', { issuer: player.name, amount, interestRate, termTurns }));
    log(state, `${player.name} borrowed ${describeLoan(amount, terms)}.`);
}

// Replace one or more of a borrower's loans (the player's own, or those of a
// corporation they run: payload.corpId) with one new loan on a fresh term. A
// larger loan pays out the difference in cash and must fit the borrowing limit,
// with the replaced loans not counted as owed; a smaller one pays the balance
// down from cash.
function refinanceDebt(state, player, payload, events) {
    const amount = positiveNumber(payload.amount, 'amount');
    const terms = loanTerms(state, payload);
    const { interestRate, termTurns } = terms;
    const borrower = findBorrower(state, player, payload);
    const { account } = borrower;
    if (account.insolvent) throw new GameRuleError(400, 'That company went bust.');

    const selectedDebts = resolveSelectedDebts(account, payload);
    if (!selectedDebts.length) throw new GameRuleError(400, 'Pick at least one loan to refinance.');

    const payoffAmount = roundCents(selectedDebts.reduce((sum, debt) => {
        const principal = Number(debt.principal || 0);
        if (!Number.isFinite(principal) || principal <= 0) {
            throw new GameRuleError(400, 'Pick a loan with a balance.');
        }
        return sum + principal;
    }, 0));
    const netProceeds = roundCents(amount - payoffAmount);

    if (netProceeds > 0) {
        requireBorrowingCapacity(state, account, amount, new Set(selectedDebts));
    } else if (Number(account.cash || 0) < -netProceeds) {
        const has = `${borrower.corp ? `${borrower.name} has` : 'you have'} $${Number(account.cash || 0).toFixed(2)}`;
        throw new GameRuleError(400, `Paying the loans down to $${amount.toFixed(2)} takes $${(-netProceeds).toFixed(2)} in cash; ${has}.`);
    }

    const refinancedFrom = selectedDebts.map(debt => ({
        id: debt.id || null,
        principal: Number(debt.principal || 0),
        interestRate: Number(debt.interestRate || 0),
    }));
    const selectedDebtSet = new Set(selectedDebts);
    account.debts = account.debts.filter(debt => !selectedDebtSet.has(debt));
    account.debts.push({
        id: `debt-${uuidv4()}`,
        principal: amount,
        ...terms,
        issueDate: new Date().toISOString(),
        issuerType: borrower.corp ? 'corporation' : 'player',
        refinancedFrom,
    });
    account.cash = roundCents(Number(account.cash || 0) + netProceeds);
    recordCashFlow(state, null, borrower.cashFlowId, amount, { kind: 'loan', note: 'Refinanced loan' });
    recordCashFlow(state, borrower.cashFlowId, null, payoffAmount, { kind: 'loan_payment', note: 'Old loans paid off by the refinance' });
    events.push(makeEvent(player, 'debt_refinanced', {
        borrower: borrower.eventName,
        amount,
        payoffAmount,
        netProceeds,
        interestRate,
        termTurns,
        refinancedDebtCount: selectedDebts.length,
    }));
    const cashText = netProceeds >= 0
        ? `received $${netProceeds.toFixed(2)} net cash`
        : `paid $${(-netProceeds).toFixed(2)} down from cash`;
    log(state, `${borrower.corp ? `${player.name} refinanced ${borrower.name}'s` : `${player.name} refinanced`} ${selectedDebts.length} debt(s) into ${describeLoan(amount, terms)} and ${cashText}`);
}

function resolveSelectedDebts(account, payload) {
    const debts = account.debts || [];
    const refs = [];
    if (Array.isArray(payload.debtIds)) {
        payload.debtIds.forEach(id => refs.push({ id }));
    }
    if (Array.isArray(payload.debtIndexes)) {
        payload.debtIndexes.forEach(index => refs.push({ index }));
    }
    if (payload.debtId) refs.push({ id: payload.debtId });
    if (payload.debtIndex !== undefined) refs.push({ index: payload.debtIndex });

    const selected = [];
    const seenIndexes = new Set();
    refs.forEach(ref => {
        const debt = ref.id
            ? debts.find(item => item.id === ref.id)
            : debts[Number(ref.index)];
        if (!debt) throw new GameRuleError(404, "That loan isn't open any more.");
        const index = debts.indexOf(debt);
        if (seenIndexes.has(index)) return;
        seenIndexes.add(index);
        selected.push(debt);
    });
    return selected;
}

// The account a debt action is for: the player's own, or a corporation's that
// the player runs (payload.corpId).
function findBorrower(state, player, payload) {
    if (payload.corpId) {
        const corp = state.corporations.find(c => c.id === payload.corpId);
        if (!corp) throw new GameRuleError(404, "That company isn't in this game.");
        if (!controlsCorporation(corp, player.userId)) {
            throw new GameRuleError(403, "Only the company's chairman can manage its loans.");
        }
        return { account: corp, corp, cashFlowId: corp.id, name: corp.ticker, eventName: `[${corp.ticker}]` };
    }
    return { account: player, corp: null, cashFlowId: player.userId, name: player.name, eventName: player.name };
}

// A loan and the account that owes it.
function findBorrowerLoan(state, player, payload) {
    const borrower = findBorrower(state, player, payload);
    const debts = borrower.account.debts || [];
    const debt = debts.find(d => d.id === payload.debtId) || (borrower.corp ? null : debts[Number(payload.debtIndex)]);
    if (!debt) throw new GameRuleError(404, "That loan isn't open any more.");
    return { debt, ...borrower };
}

function payDebt(state, player, payload, events) {
    let amount = positiveNumber(payload.amount, 'amount');
    const { debt, account, cashFlowId, name, eventName } = findBorrowerLoan(state, player, payload);
    // Paying more than is owed only settles the debt; the rest stays in cash.
    amount = Math.min(amount, roundCents(debt.principal));
    if (Number(account.cash || 0) < amount) throw notEnoughCash(account.cash, amount);
    account.cash = roundCents(Number(account.cash || 0) - amount);
    debt.principal = roundCents(debt.principal - amount);
    const paidOff = debt.principal < 0.005;
    recordCashFlow(state, cashFlowId, null, amount, { kind: 'loan_payment', note: paidOff ? 'Paid off a loan' : 'Paid towards a loan' });
    if (paidOff) account.debts = account.debts.filter(d => d !== debt);
    events.push(makeEvent(player, 'debt_payment', { payer: eventName, amount, paidOff }));
    log(state, paidOff
        ? `${name} paid off a loan ($${amount.toFixed(2)}).`
        : `${name} paid $${amount.toFixed(2)} towards a loan.`);
}

function setDebtAutopay(state, player, payload, events) {
    const { debt, name, eventName } = findBorrowerLoan(state, player, payload);
    const autopay = loans.parseAutopay(payload.autopay);
    if (!autopay) throw new GameRuleError(400, AUTOPAY_CHOICE_ERROR);
    if (debt.autopay === autopay) return;
    debt.autopay = autopay;
    events.push(makeEvent(player, 'debt_autopay', { borrower: eventName, autopay }));
    log(state, `${name} set autopay to ${AUTOPAY_LABELS[autopay]} for a loan.`);
}

// A corporation's loans count down on its chairman's turns (or, with the chair
// vacant, its majority holder's), once per round.
function loanServicerId(corp) {
    if (corp.chairmanId) return corp.chairmanId;
    const majority = (corp.shareholders || []).find(holder => hasMajorityShares(corp, holder.userId));
    return majority ? majority.userId : null;
}

// End-of-turn loan servicing for one borrower (a player or a corporation): see
// loans.js. A loan that matures takes its whole balance from cash; when the cash
// isn't there the account goes negative and the caller's bankruptcy or
// insolvency check takes over. Returns the interest charged.
// Events name a corporation as [TICKER], like debt_issued does.
function serviceLoans(state, actor, account, cashFlowId, name, events, eventName = name) {
    let interestCharged = 0;
    let paid = 0;
    let unpaidInterest = 0;
    (account.debts || []).forEach(debt => {
        const result = loans.serviceLoan(debt, account.cash);
        interestCharged += result.interest;
        unpaidInterest += result.unpaidInterest;
        if (result.matured) {
            const repaid = Number(account.cash || 0) >= result.paid;
            events.push(makeEvent(actor, 'loan_matured', { borrower: eventName, amount: result.paid, repaid }));
            log(state, repaid
                ? `${name} repaid a loan in full at maturity ($${result.paid.toFixed(2)}).`
                : `${name} couldn't repay a $${result.paid.toFixed(2)} loan that came due.`);
        }
        account.cash = roundCents(Number(account.cash || 0) - result.paid);
        paid += result.paid;
    });
    account.debts = (account.debts || []).filter(debt => debt.turnsRemaining > 0 && debt.principal >= 0.005);
    interestCharged = roundCents(interestCharged);
    paid = roundCents(paid);
    unpaidInterest = roundCents(unpaidInterest);
    if (paid > 0) recordCashFlow(state, cashFlowId, null, paid, { kind: 'loan_payment', note: `Loan payments at turn end (interest $${interestCharged.toFixed(2)})` });
    if (interestCharged > 0 || paid > 0) {
        events.push(makeEvent(actor, 'interest_accrual', { player: eventName, interestCharged, paid, unpaidInterest }));
        const parts = [];
        parts.push(paid > 0
            ? `${name} paid $${paid.toFixed(2)} on loans (interest this turn: $${interestCharged.toFixed(2)})`
            : `${name} paid nothing on loans this turn`);
        if (unpaidInterest > 0) parts.push(`$${unpaidInterest.toFixed(2)} of unpaid interest was added to the balance`);
        log(state, `${parts.join('; ')}.`);
    }
    return interestCharged;
}

module.exports = {
    propertyBookValue,
    borrowingCapacity,
    issueDebt,
    refinanceDebt,
    payDebt,
    setDebtAutopay,
    loanServicerId,
    serviceLoans,
};
