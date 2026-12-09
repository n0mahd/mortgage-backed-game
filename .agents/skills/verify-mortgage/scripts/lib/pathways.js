'use strict';

// The map of everything that can happen in a game, and how much of it a run
// actually reached. Pathways are detected from the authoritative game_events
// rows (plus a few harness-observed UI paths), and card and board data come
// from the public rules module, so the map follows the engine as it changes.
// Each pathway says how to reach it: `hint` for agents and the bot, `stage` for
// a staged setup that makes it reachable within a short game.

const path = require('path');
const runs = require('./runs');

const rules = require(path.join(runs.APP_ROOT, 'backend', 'domain', 'gameRules.js'));

const propByName = new Map(rules.MONOPOLY_PROPERTIES.map((p, i) => [p.name, { ...p, id: `prop-${i}` }]));
const kindOf = p => (p.color === 'Railroad' ? 'railroad' : p.color === 'Utility' ? 'utility' : 'street');

// ev(type, predicate) matches game_events rows; ui(id) matches harness marks.
const ev = (type, test = () => true) => ({ type, test });
// act(type, predicate) matches what a player submitted (game_actions rows), applied or not.
const act = (type, test = () => true) => ({ type, test, source: 'actions' });

const PATHWAYS = [
    // ----- turn and board -----
    { id: 'roll.plain', group: 'Turn', label: 'Roll without doubles', match: ev('dice_roll', d => !d.isDoubles && !d.inJail) },
    { id: 'roll.doubles-again', group: 'Turn', label: 'Roll doubles and roll again', match: ev('dice_roll', d => d.isDoubles && !d.inJail && !d.sentToJail && !d.jailReleased), hint: 'Roll doubles, then press Roll Dice again.' },
    { id: 'roll.three-doubles', group: 'Turn', label: 'Third doubles in a row sends you to Jail', match: ev('dice_roll', d => d.sentToJail), stage: 'three-doubles' },
    { id: 'board.pass-go', group: 'Turn', label: 'Pass or land on GO and collect', match: ev('pass_go') },
    { id: 'board.go-to-jail', group: 'Turn', label: 'Land on Go to Jail', match: ev('dice_roll', d => d.square === 'Go to Jail'), stage: 'land-go-to-jail' },
    { id: 'board.free-parking', group: 'Turn', label: 'Land on Free Parking', match: ev('dice_roll', d => d.square === 'Free Parking') },
    { id: 'board.just-visiting', group: 'Turn', label: 'Land on Jail / Just Visiting', match: ev('dice_roll', d => /Just Visiting/.test(d.square || '')), stage: 'land-just-visiting' },
    { id: 'tax.income', group: 'Turn', label: 'Pay Income Tax', match: ev('tax_payment', d => /Income/.test(d.reason)) },
    { id: 'tax.luxury', group: 'Turn', label: 'Pay Luxury Tax', match: ev('tax_payment', d => /Luxury/.test(d.reason)) },
    { id: 'turn.end', group: 'Turn', label: 'End a turn', match: ev('turn_end') },

    // ----- jail -----
    { id: 'jail.pay-fine', group: 'Jail', label: 'Pay the $50 fine to leave Jail', match: ev('jail_fine_paid'), hint: 'In Jail, before rolling: Pay $50.', stage: 'in-jail' },
    { id: 'jail.use-card', group: 'Jail', label: 'Use a Get Out of Jail Free card', match: ev('jail_card_used'), hint: 'In Jail with a card: Use Card.', stage: 'in-jail-with-card' },
    { id: 'jail.doubles-out', group: 'Jail', label: 'Roll doubles to leave Jail', match: ev('dice_roll', d => d.jailReleased), stage: 'in-jail' },
    { id: 'jail.stay', group: 'Jail', label: 'Fail to roll doubles in Jail', match: ev('dice_roll', d => d.inJail), hint: 'In Jail: Roll Doubles.', stage: 'in-jail' },
    { id: 'jail.forced-bail', group: 'Jail', label: 'Forced $50 bail after the third Jail turn', match: ev('forced_payment', d => d.reason === 'Jail bail'), stage: 'jail-third-turn' },

    // ----- property and auctions -----
    { id: 'buy.street', group: 'Property', label: 'Buy a street', match: ev('property_purchase', d => kindOf(propByName.get(d.property) || {}) === 'street') },
    { id: 'buy.railroad', group: 'Property', label: 'Buy a railroad', match: ev('property_purchase', d => kindOf(propByName.get(d.property) || {}) === 'railroad') },
    { id: 'buy.utility', group: 'Property', label: 'Buy a utility', match: ev('property_purchase', d => kindOf(propByName.get(d.property) || {}) === 'utility') },
    { id: 'auction.start', group: 'Property', label: 'Decline to buy and start an auction', match: ev('property_auction_started'), hint: 'Auction, in the dock.' },
    { id: 'auction.bid', group: 'Property', label: 'Bid in an auction', match: ev('property_auction_bid') },
    { id: 'auction.pass', group: 'Property', label: 'Pass in an auction', match: ev('property_auction_passed') },
    { id: 'auction.won', group: 'Property', label: 'Win an auction', match: ev('property_auction_won') },
    { id: 'auction.no-sale', group: 'Property', label: 'Everyone passes: no sale', match: ev('property_auction_no_sale'), hint: 'Start an auction and have every player pass without bidding.' },
    { id: 'auction.host-cancel', group: 'Property', label: 'Host cancels an auction', match: ev('property_auction_canceled'), hint: 'Host: Cancel Auction while one is open.' },
    { id: 'auction.timeout', group: 'Property', label: 'Auction resolved by idle timeout', match: ev('property_auction_won', d => d.reason === 'timeout' || d.resolution === 'timeout'), stage: 'auction-timeout' },

    // ----- rent -----
    { id: 'rent.street', group: 'Rent', label: 'Pay rent on a plain street', match: ev('forced_payment', d => rentKind(d) === 'street') },
    { id: 'rent.monopoly', group: 'Rent', label: 'Pay double rent on a full colour group', match: ev('forced_payment', d => rentKind(d) === 'monopoly'), stage: 'monopoly' },
    { id: 'rent.houses', group: 'Rent', label: 'Pay rent on a street with houses', match: ev('forced_payment', d => rentKind(d) === 'houses'), stage: 'houses-built' },
    { id: 'rent.hotel', group: 'Rent', label: 'Pay rent on a hotel', match: ev('forced_payment', d => rentKind(d) === 'hotel'), stage: 'hotel-built' },
    { id: 'rent.railroad', group: 'Rent', label: 'Pay railroad rent', match: ev('forced_payment', d => rentKind(d) === 'railroad') },
    { id: 'rent.utility', group: 'Rent', label: 'Pay utility rent', match: ev('forced_payment', d => rentKind(d) === 'utility') },
    { id: 'rent.unpaid', group: 'Rent', label: 'Owe more rent than you have (bankruptcy claim)', match: ev('forced_payment', d => Number(d.unpaidAmount) > 0), stage: 'near-bankrupt' },

    // ----- houses -----
    { id: 'houses.buy', group: 'Houses', label: 'Buy houses on a full colour group', match: ev('house_purchase'), stage: 'monopoly' },
    { id: 'houses.hotel', group: 'Houses', label: 'Build a hotel (5th improvement)', state: s => s.properties.some(p => Number(p.houses) === 5), stage: 'houses-built' },
    { id: 'houses.repairs-card', group: 'Houses', label: 'Pay a repairs card with buildings', match: ev('card_draw', d => /repairs/i.test(d.card) && !/\$0(\.00)?\b/.test(String(d.effect))), stage: 'houses-built' },

    // ----- debt -----
    { id: 'debt.issue', group: 'Debt', label: 'Issue personal debt', match: ev('debt_issued', d => !String(d.issuer).startsWith('[')), hint: 'Borrow → Issue New Debt.' },
    { id: 'debt.issue-corporate', group: 'Debt', label: 'Issue debt as a corporation', match: ev('debt_issued', d => String(d.issuer).startsWith('[')), hint: 'Borrow → Issuer: <your corporation>. Needs a corporation you chair.' },
    { id: 'debt.term-short', group: 'Debt', label: 'Borrow on a 5-turn term', match: ev('debt_issued', d => Number(d.termTurns) === 5), hint: 'Borrow → Take a new loan → Term: 5 turns.' },
    { id: 'debt.term-long', group: 'Debt', label: 'Borrow on a 15-turn term', match: ev('debt_issued', d => Number(d.termTurns) === 15), hint: 'Borrow → Take a new loan → Term: 15 turns.' },
    { id: 'debt.pay', group: 'Debt', label: 'Pay part of a loan', match: ev('debt_payment', d => !d.paidOff), hint: 'Borrow → Your loans → Pay an amount.' },
    { id: 'debt.payoff', group: 'Debt', label: 'Pay a loan off early', match: ev('debt_payment', d => d.paidOff), hint: 'Borrow → Your loans → Pay off.' },
    { id: 'debt.autopay-off', group: 'Debt', label: 'Turn autopay off for a loan', match: ev('debt_autopay', d => d.autopay === 'off'), hint: 'Borrow → Your loans → Autopay each turn: Off (works off-turn too).' },
    { id: 'debt.autopay-interest-only', group: 'Debt', label: 'Switch a loan to interest-only autopay', match: ev('debt_autopay', d => d.autopay === 'interest_only'), hint: 'Borrow → Your loans → Autopay each turn: Interest only (works off-turn too).' },
    { id: 'debt.refinance', group: 'Debt', label: 'Refinance debt', match: ev('debt_refinanced'), hint: 'Borrow → Refinance loans: pick loans, a term and a new amount above the payoff.' },
    { id: 'debt.interest', group: 'Debt', label: 'Loan payment at end of turn', match: ev('interest_accrual', d => Number(d.interestCharged) > 0) },
    { id: 'debt.unpaid-interest', group: 'Debt', label: 'Unpaid interest added to a loan (autopay off)', match: ev('interest_accrual', d => Number(d.unpaidInterest) > 0), hint: 'Turn autopay off, then end your turn.' },
    { id: 'debt.matured-repaid', group: 'Debt', label: 'Repay a loan in full at maturity', match: ev('loan_matured', d => d.repaid), stage: 'loan-due' },
    { id: 'debt.matured-default', group: 'Debt', label: "Go bankrupt on a loan you can't repay at maturity", match: ev('loan_matured', d => !d.repaid && !String(d.borrower).startsWith('[')), stage: 'loan-default' },
    { id: 'debt.corporate-interest', group: 'Debt', label: 'Corporation charged interest', match: ev('interest_accrual', d => String(d.player).startsWith('[') && Number(d.interestCharged) > 0) },

    { id: 'debt.term-max', group: 'Debt', label: 'Borrow on the longest term (30 turns)', match: ev('debt_issued', d => Number(d.termTurns) === 30), hint: 'Borrow → Take a new loan → Term: 30 turns.' },
    { id: 'debt.corp-borrow-shortcut', group: 'Debt', label: 'Open Debt modal via Borrow for company shortcut', ui: true, hint: 'Corporations → your company → Borrow for <ticker>.' },
    { id: 'debt.corp-pay', group: 'Debt', label: 'Pay part of a corporate loan', match: ev('debt_payment', d => String(d.payer).startsWith('[') && !d.paidOff), stage: 'corp-debt-lifecycle', hint: 'Borrow → Your loans → Pay an amount on a corporate loan.' },
    { id: 'debt.corp-payoff', group: 'Debt', label: 'Pay off a corporate loan early', match: ev('debt_payment', d => String(d.payer).startsWith('[') && !!d.paidOff), stage: 'corp-debt-lifecycle', hint: 'Borrow → Your loans → Pay off on a corporate loan.' },
    { id: 'debt.corp-autopay', group: 'Debt', label: 'Change autopay on a corporate loan', match: ev('debt_autopay', d => String(d.borrower).startsWith('[')), stage: 'corp-debt-lifecycle', hint: 'Borrow → Your loans → change Autopay on a corporate loan.' },
    { id: 'debt.corp-refinance', group: 'Debt', label: 'Refinance a corporate loan', match: ev('debt_refinanced', d => String(d.borrower).startsWith('[')), stage: 'corp-debt-lifecycle', hint: 'Borrow → Refinance on a corporate loan.' },
    { id: 'debt.refinance-paydown', group: 'Debt', label: 'Refinance a loan paying balance down from cash', match: ev('debt_refinanced', d => Number(d.netProceeds) < 0), stage: 'corp-debt-lifecycle', hint: 'Borrow → Refinance with a new loan smaller than the payoff.' },
    { id: 'debt.corp-matured-repaid', group: 'Debt', label: 'Corporation repays a loan in full at maturity', match: ev('loan_matured', d => String(d.borrower).startsWith('[') && !!d.repaid), stage: 'corp-loan-due' },

    // ----- house rules and rule votes (Market › Rule proposals) -----
    { id: 'rules.host-set', group: 'House rules', label: 'Host sets Pass GO and the loan rate in the waiting room', ui: true },
    { id: 'rules.propose-pass-go', group: 'House rules', label: 'Propose a new Pass GO amount', match: ev('rule_change_proposed', d => d.rule === 'passGoAmount'), hint: 'Market › Rule proposals → Propose a change → Pass GO.' },
    { id: 'rules.propose-loan-rate', group: 'House rules', label: 'Propose a new loan rate', match: ev('rule_change_proposed', d => d.rule === 'loanRate'), hint: 'Market › Rule proposals → Propose a change → Loan interest rate.' },
    { id: 'rules.agree', group: 'House rules', label: 'Agree to a rule change', match: ev('rule_change_supported'), hint: 'Market › Rule proposals → ✓ Yes on an open vote.' },
    { id: 'rules.passed-pass-go', group: 'House rules', label: 'Pass GO changed by a unanimous vote', match: ev('rule_change_passed', d => d.rule === 'passGoAmount') },
    { id: 'rules.passed-loan-rate', group: 'House rules', label: 'Loan rate changed by a unanimous vote', match: ev('rule_change_passed', d => d.rule === 'loanRate') },
    { id: 'rules.rejected', group: 'House rules', label: 'One No ends a rule vote', match: ev('rule_change_rejected'), hint: 'Market › Rule proposals → ✕ No on an open vote.' },
    { id: 'rules.withdrawn', group: 'House rules', label: 'Proposer withdraws their rule proposal', match: ev('rule_change_withdrawn', d => !d.reason), hint: 'Market › Rule proposals → Withdraw proposal on your own open vote.' },
    { id: 'rules.expired', group: 'House rules', label: "Rule vote expires when the proposer's turn comes round", match: ev('rule_change_expired'), hint: 'Propose a change and leave it unanswered until your next turn.' },
    { id: 'rules.passed-on-bankruptcy', group: 'House rules', label: 'A voter goes bankrupt and everyone left had agreed: the change passes', seq: events => bankruptcyThen(events, 'rule_change_passed'), stage: 'rule-vote-bankrupt-voter' },
    { id: 'rules.dropped-bankrupt', group: 'House rules', label: "A proposer goes bankrupt: their vote is dropped", match: ev('rule_change_withdrawn', d => d.reason === 'bankrupt'), stage: 'rule-vote-bankrupt-proposer' },
    { id: 'rules.pass-go-new-amount', group: 'House rules', label: 'Collect a Pass GO amount other than $200', match: ev('pass_go', d => Number(d.amount) !== 200) },
    { id: 'rules.loan-at-voted-rate', group: 'House rules', label: 'Take a loan at a rate set by a vote', state: s => (s.ruleChanges || []).some(c => c.rule === 'loanRate') && allDebts(s).some(d => (s.ruleChanges || []).some(c => c.rule === 'loanRate' && Number(c.to) === Number(d.interestRate))), hint: 'After a loan-rate vote passes, Borrow → Take a new loan.' },
    { id: 'rules.old-loan-keeps-rate', group: 'House rules', label: 'A loan taken before a rate vote keeps its old rate', state: s => (s.ruleChanges || []).some(c => c.rule === 'loanRate') && allBorrowers(s).some(b => new Set((b.debts || []).map(d => Number(d.interestRate))).size > 1), hint: 'Hold a loan, pass a loan-rate vote, then borrow again.' },
    { id: 'rules.vote-badge', group: 'House rules', label: 'See the vote badge on Market and open the vote', ui: true },
    { id: 'rules.vote-off-turn', group: 'House rules', label: 'Vote on a rule change off your turn', ui: true },
    { id: 'rules.vote-during-auction', group: 'House rules', label: 'Vote on a rule change while an auction is open', ui: true },
    { id: 'rules.review-marks', group: 'House rules', label: 'Review shows a mark per player (yes, not yet, bankrupt)', ui: true },
    { id: 'rules.edit-before-send', group: 'House rules', label: 'Edit a rule proposal from the Review step before sending', ui: true, hint: 'Market › Rule proposals → Review → Edit → Review → Send.' },
    { id: 'refuse.rule-out-of-range', group: 'Refusals', label: 'Try to propose a rule value out of range or off the step', match: act('propose_rule_change', (d, s) => s.refused && /must be/i.test(s.error || '')), uiAlso: true, hint: 'Rule proposals: type 1050 or 225 for Pass GO (Review should stay disabled).' },
    { id: 'refuse.rule-locked', group: 'Refusals', label: 'Try to propose again too soon (rule just changed, or your proposal was rejected)', match: act('propose_rule_change', (d, s) => s.refused && /full round|next turn/i.test(s.error || '')), uiAlso: true, hint: 'Right after a vote passes or your proposal is rejected, open Propose a change.' },
    { id: 'refuse.rule-one-at-a-time', group: 'Refusals', label: 'No second proposal while a vote is open', match: act('propose_rule_change', (d, s) => s.refused && /already open/i.test(s.error || '')), uiAlso: true, hint: 'While a vote is open, the pane offers no Propose a change.' },

    // ----- corporations -----
    { id: 'corp.ipo', group: 'Corporations', label: 'Create an IPO', match: ev('ipo_created'), hint: 'Create IPO: ticker, shares, price, at least one property.' },
    { id: 'corp.add-property', group: 'Corporations', label: 'Add properties to a corporation you run', match: ev('corporation_assets_added'), hint: 'Corporations → Add properties to <ticker> (chairman or majority holder, your turn).' },
    { id: 'corp.buy-shares', group: 'Corporations', label: 'Buy treasury shares', match: ev('share_purchase'), hint: 'Corporations → Buy treasury shares (only after a bankruptcy returned shares to a corporation).' },
    { id: 'corp.share-offer', group: 'Corporations', label: 'Offer to buy or sell shares in a trade', match: act('propose_trade', d => (d.player1Shares || []).length || (d.player2Shares || []).length), hint: 'Market: enter a number of shares on either side of a trade.' },
    { id: 'corp.majority-gained', group: 'Corporations', label: 'Gain a majority and become chairman automatically', match: ev('chairman_changed', d => d.method === 'majority-gained'), hint: 'Buy more than half of a corporation\'s shares by trade offers.' },
    { id: 'corp.chairman-majority', group: 'Corporations', label: 'Majority holder changes the chairman', match: ev('chairman_changed', d => d.method === 'majority'), hint: 'Corporations: as majority shareholder, change chairman.' },
    { id: 'corp.vote-propose', group: 'Corporations', label: 'Propose a chairman vote', match: ev('chairman_vote_proposed'), hint: 'Corporations: as a shareholder, Propose a chairman.' },
    { id: 'corp.vote-support', group: 'Corporations', label: 'Support a chairman vote', match: ev('chairman_vote_supported'), hint: 'Corporations: Support an open vote.' },
    { id: 'corp.vote-passes', group: 'Corporations', label: 'Chairman elected by vote', match: ev('chairman_changed', d => d.method === 'vote'), hint: 'A shareholder proposes themselves and holders with more than half the shares support it.', stage: 'corporation-with-shareholders' },
    { id: 'corp.chairman-after-bankruptcy', group: 'Corporations', label: 'Chairman replaced or vacated after bankruptcy', match: [ev('chairman_changed', d => d.method === 'bankruptcy'), ev('chairman_vacated')], stage: 'near-bankrupt' },
    { id: 'corp.insolvent', group: 'Corporations', label: 'A corporation becomes insolvent', match: ev('corporation_insolvent'), stage: 'insolvent-corporation' },

    // ----- the chairman's desk: rent policy, dividends, spending the treasury, property offers -----
    { id: 'desk.rent-policy-set', group: 'Corporation desk', label: 'Chairman switches the rent policy before rolling', match: ev('rent_policy_changed', d => d.method === 'chairman'), hint: 'Corporations → your company → Switch to Payout/Reinvest, at the start of your turn before you roll.', stage: 'corporation-with-shareholders' },
    { id: 'desk.rent-vote-propose', group: 'Corporation desk', label: 'Ask every shareholder to switch the rent policy', match: ev('rent_policy_vote_proposed'), hint: 'Corporations → a company you hold shares in → Ask every shareholder to switch (for shareholders who do not run it; the runner just switches it).', stage: 'corporation-shareholder-vote' },
    { id: 'desk.rent-vote-support', group: 'Corporation desk', label: 'Agree to a rent policy switch', match: ev('rent_policy_vote_supported'), hint: 'Corporations → an open rent policy vote → Agree.', stage: 'corporation-shareholder-vote' },
    { id: 'desk.rent-vote-reject', group: 'Corporation desk', label: 'Reject a rent policy switch', match: ev('rent_policy_vote_rejected'), hint: 'Corporations → an open rent policy vote → Reject.', stage: 'corporation-shareholder-vote' },
    { id: 'desk.rent-vote-passes', group: 'Corporation desk', label: 'Rent policy switched because every shareholder agreed', match: ev('rent_policy_changed', d => d.method === 'unanimous'), hint: 'Every shareholder agrees to an open rent policy vote.', stage: 'corporation-shareholder-vote' },
    { id: 'desk.rent-distributed', group: 'Corporation desk', label: 'Payout company passes rent on to its shareholders', match: ev('rent_distributed'), hint: 'Land on a property of a company in Payout mode that has other shareholders.', stage: 'payout-corporation' },
    { id: 'desk.payout-discount', group: 'Corporation desk', label: 'Shareholder pays only the part of the rent they do not own', match: ev('forced_payment', d => Number(d.fullRent) > Number(d.amountOwed)), hint: 'Hold shares in a Payout company and land on one of its properties.', stage: 'payout-corporation' },
    { id: 'desk.rent-to-treasury', group: 'Corporation desk', label: 'Rent paid into a company treasury (Reinvest)', match: ev('forced_payment', d => /^Rent for /.test(d.reason || '') && String(d.to).startsWith('[') && !d.fullRent), hint: 'Land on a property a company owns.', stage: 'reinvest-corporation' },
    { id: 'desk.dividend', group: 'Corporation desk', label: 'Chairman pays a dividend', match: ev('dividend_paid'), hint: 'Corporations → your company → Pay dividend (your turn, treasury cash).', stage: 'corporation-with-shareholders' },
    { id: 'desk.buy-for-corp', group: 'Corporation desk', label: 'Buy a property for a company from its treasury', match: ev('property_purchase', d => String(d.buyer).startsWith('[')), hint: 'Chairman lands on an unowned property → Action → Who\'s buying? <ticker>.', stage: 'corporation-buys' },
    { id: 'desk.build-for-corp', group: 'Corporation desk', label: 'Build houses for a company from its treasury', match: ev('house_purchase', d => String(d.player).startsWith('[')), hint: 'Corporations → your company → Build houses for <ticker> (it must own a whole colour group).', stage: 'corporation-group' },
    { id: 'desk.trade-as-corp', group: 'Corporation desk', label: 'Propose a trade as the company', match: act('propose_trade', d => d.player1CorpId || d.player2CorpId), hint: 'Corporations → your company → Trade as <ticker>, or pick the company in a Market Player dropdown.', stage: 'corporation-with-shareholders' },
    { id: 'desk.property-for-shares-trade', group: 'Corporation desk', label: 'Trade a property into a company for the chairman\'s shares', match: act('propose_trade', d => d.player1PropertiesToCorpId || d.player2PropertiesToCorpId), hint: 'Corporations → another player\'s company → Or trade it for the chairman\'s own shares: tick a property, Into <ticker>, ask for shares.', stage: 'offer-to-corporation' },
    { id: 'desk.offer-made', group: 'Corporation desk', label: 'Offer a property to a company', match: ev('property_offer_made'), hint: 'Corporations → a company you don\'t run → Offer a property to <ticker>.', stage: 'offer-to-corporation' },
    { id: 'desk.offer-accepted-shares', group: 'Corporation desk', label: 'Company takes an offered property for new shares', match: ev('property_offer_accepted', d => d.payWith !== 'cash'), hint: 'Offer paid with new shares; the chairman taps Accept.', stage: 'offer-to-corporation' },
    { id: 'desk.offer-accepted-cash', group: 'Corporation desk', label: 'Company buys an offered property with treasury cash', match: ev('property_offer_accepted', d => d.payWith === 'cash'), hint: 'Offer paid with treasury cash; the chairman taps Accept.', stage: 'offer-to-corporation' },
    { id: 'desk.offer-countered', group: 'Corporation desk', label: 'Counter a property offer with another price', match: ev('property_offer_countered'), hint: 'Chairman: Counter on a property offer (Corporations → Property offers).', stage: 'offer-to-corporation' },
    { id: 'desk.offer-declined', group: 'Corporation desk', label: 'Chairman declines a property offer', match: ev('property_offer_closed', d => d.status === 'declined'), hint: 'Chairman: Decline on a property offer.', stage: 'offer-to-corporation' },
    { id: 'desk.offer-withdrawn', group: 'Corporation desk', label: 'Offerer withdraws a property offer', match: ev('property_offer_closed', d => d.status === 'canceled' && !d.reason), hint: 'Offerer: Withdraw on your own property offer.', stage: 'offer-to-corporation' },
    { id: 'desk.offer-expired', group: 'Corporation desk', label: 'Property offer expires (10 min)', match: ev('property_offer_closed', d => d.reason === 'timeout'), stage: 'property-offer-expiry' },
    { id: 'desk.add-cash-shares', group: 'Corporation desk', label: 'Add cash to a company for new shares', match: ev('payment', d => Number(d.newShares) > 0), stage: 'corporation-with-shareholders', hint: 'Corporations → your company → Add cash (Take new shares).' },
    { id: 'desk.add-cash-gift', group: 'Corporation desk', label: 'Gift cash into a company treasury (no new shares)', match: ev('payment', d => Number(d.totalShares) > 0 && Number(d.newShares || 0) === 0), stage: 'corporation-with-shareholders', hint: 'Corporations → your company → Add cash (Gift).' },
    { id: 'desk.add-cash-market', group: 'Corporation desk', label: 'Add cash to your company via Market › Send money', ui: true, hint: 'Market › Send money → pick your company.' },
    { id: 'desk.trade-new-shares', group: 'Corporation desk', label: 'Trade as a company paying with newly issued shares', match: act('propose_trade', d => Number(d.player1NewShares || 0) > 0 || Number(d.player2NewShares || 0) > 0), stage: 'corporation-with-shareholders', hint: 'Market › Trade as your company → enter New shares for a player\'s property.' },

    // ----- mergers -----
    { id: 'merger.propose', group: 'Mergers', label: 'Propose merging one corporation into another', match: ev('merger_proposed'), stage: 'two-corporations', hint: 'Market › Trade → pick your company and another company → Merge → Set up the merger.' },
    { id: 'merger.vote-yes', group: 'Mergers', label: 'Target shareholder votes yes on a merger', match: ev('merger_vote', d => d.approve === true), stage: 'two-corporations', hint: 'Market › Trade proposals → Vote yes on an open merger.' },
    { id: 'merger.vote-no', group: 'Mergers', label: 'Target shareholder votes no on a merger', match: ev('merger_vote', d => d.approve === false), stage: 'two-corporations', hint: 'Market › Trade proposals → Vote no on an open merger.' },
    { id: 'merger.completed', group: 'Mergers', label: 'Merger completes and combines both corporations', match: ev('merger_completed'), stage: 'two-corporations' },
    { id: 'merger.renamed', group: 'Mergers', label: 'Merged corporation takes a new or target ticker', match: ev('merger_completed', d => !!d.ticker), stage: 'two-corporations', hint: 'Merge sheet → Ticker: Use target or New ticker.' },
    { id: 'merger.rejected', group: 'Mergers', label: 'Target shareholders vote down a merger', match: ev('merger_closed', d => d.status === 'rejected'), stage: 'two-corporations' },
    { id: 'merger.withdrawn', group: 'Mergers', label: 'Proposer withdraws an open merger', match: ev('merger_closed', d => d.status === 'withdrawn'), stage: 'two-corporations', hint: 'Market › Trade proposals → Withdraw on your open merger.' },
    { id: 'merger.expired', group: 'Mergers', label: "Merger vote expires when proposer's turn comes round", match: ev('merger_closed', d => d.status === 'expired'), stage: 'two-corporations' },
    { id: 'merger.buyer-passes-alone', group: 'Mergers', label: 'Buyer owning >50% of target passes merger at once', seq: events => mergerPassedWithoutVote(events), stage: 'merger-buyer-majority' },
    { id: 'merger.flow-diagram', group: 'Mergers', label: 'Inspect "See where the value goes" merger flow diagram', ui: true, hint: 'Merge sheet → See where the value goes.' },

    // ----- market -----
    { id: 'trade.propose', group: 'Market', label: 'Propose a trade', match: ev('trade_offer_proposed') },
    { id: 'trade.accept', group: 'Market', label: 'Accept a trade', match: ev('trade_offer_accepted') },
    { id: 'trade.decline', group: 'Market', label: 'Decline a trade', match: ev('trade_offer_canceled', d => d.status === 'declined') },
    { id: 'trade.withdraw', group: 'Market', label: 'Withdraw your own offer', match: ev('trade_offer_canceled', d => d.status === 'canceled' && !d.reason), hint: 'Market → Pending Trade Offers → Cancel on your own offer.' },
    { id: 'trade.host-cancel', group: 'Market', label: 'Host cancels someone else\'s offer', match: ev('trade_offer_canceled', d => d.reason === 'host'), hint: 'Host: Host Cancel on an offer between two other players.' },
    { id: 'trade.expire', group: 'Market', label: 'Offer expires (10 min)', match: ev('trade_offer_expired'), stage: 'trade-expiry' },
    { id: 'trade.property-swap', group: 'Market', label: 'Trade property for property', match: ev('trade_offer_accepted', d => d.player1Assets > 0 && d.player2Assets > 0), hint: 'Market: tick a property on both sides.' },
    { id: 'trade.jail-card', group: 'Market', label: 'Offer a Get Out of Jail Free card in a trade', match: act('propose_trade', d => JSON.stringify(d).includes(rules.JAIL_CARD_ASSET_ID)), stage: 'in-jail-with-card' },
    { id: 'trade.counter-propose', group: 'Market', label: 'Counter a pending trade offer', match: ev('trade_offer_proposed', d => !!d.counterOfferId), hint: 'Market › Trade proposals → Counter on an incoming offer.' },
    { id: 'trade.counter-accept', group: 'Market', label: 'Accept a trade counteroffer', seq: events => counterTradeResolved(events, 'trade_offer_accepted') },
    { id: 'trade.counter-decline', group: 'Market', label: 'Decline a trade counteroffer', seq: events => counterTradeResolved(events, 'trade_offer_canceled', d => d.status === 'declined') },
    { id: 'trade.counter-stop', group: 'Market', label: 'Cancel counteroffer mode (Stop countering)', ui: true },
    { id: 'payment.manual', group: 'Market', label: 'Pay another player directly', match: ev('payment', d => !d.totalShares), hint: 'Market → Payment System.' },

    // ----- bankruptcy and the end -----
    { id: 'bankrupt.claim-payment', group: 'Bankruptcy', label: 'Pay down a bankruptcy claim', match: ev('bankruptcy_claim_payment'), stage: 'near-bankrupt' },
    { id: 'bankrupt.claim-settled', group: 'Bankruptcy', label: 'Settle a bankruptcy claim and survive', match: ev('bankruptcy_claim_settled'), stage: 'near-bankrupt' },
    { id: 'bankrupt.to-player', group: 'Bankruptcy', label: 'Go bankrupt to another player', match: ev('bankruptcy_liquidation', d => d.assetDestinationType === 'player'), stage: 'near-bankrupt' },
    { id: 'bankrupt.to-bank', group: 'Bankruptcy', label: 'Go bankrupt to the bank', match: ev('bankruptcy_liquidation', d => d.assetDestinationType !== 'player'), stage: 'broke-to-bank' },
    { id: 'end.last-player', group: 'Bankruptcy', label: 'Game ends with one player left', match: ev('game_ended', d => !/host/i.test(d.reason || '')), stage: 'broke-to-bank', hint: 'With two players left, one goes bankrupt.' },
    { id: 'end.host', group: 'Host', label: 'Host ends the game', match: ev('game_ended', d => /host/i.test(d.reason || '')) },
    { id: 'host.pause', group: 'Host', label: 'Host pauses and resumes', match: [ev('game_paused'), ev('game_resumed')], all: true },

    // ----- refusals: the game must say no (counted when tried, applied or not) -----
    { id: 'refuse.bid-over-cash', group: 'Refusals', label: 'Try to bid more than your cash', match: act('place_bid', (d, s) => s.refused && /insufficient/i.test(s.error || '')), hint: 'In an auction, bid more cash than you have.' },
    { id: 'refuse.trade-built-group', group: 'Refusals', label: 'Try to trade a street from a colour group with buildings', match: act('propose_trade', (d, s) => s.refused && /buildings/i.test(s.error || '')), uiAlso: true, hint: 'Build houses, then offer one of that group\'s streets in the Market (the box should be greyed out; the rule: IPO the whole group instead).', stage: 'houses-built' },
    { id: 'refuse.loan-over-limit', group: 'Refusals', label: 'Try to borrow more than your portfolio allows', match: act('issue_debt', (d, s) => s.refused && /up to/i.test(s.error || '')), hint: 'Borrow → Take a new loan: ask for more than the limit shown.' },
    { id: 'refuse.force-buy-shares', group: 'Refusals', label: 'Try to buy a player\'s shares without an offer', match: act('buy_shares', (d, s) => s.refused), uiAlso: true, hint: 'Corporations: try to buy shares that a player holds (the sheet should offer only treasury shares).' },
    { id: 'refuse.pay-over-cash', group: 'Refusals', label: 'Try to pay a player more than your cash', match: act('manual_payment', (d, s) => s.refused && /insufficient/i.test(s.error || '')), hint: 'Market → Payment System: an amount above your cash.' },
    { id: 'refuse.junk-amount', group: 'Refusals', label: 'Submit a zero, negative or non-numeric amount', match: [act('issue_debt', (d, s) => s.refused && !(Number(d.amount) > 0)), act('manual_payment', (d, s) => s.refused && !(Number(d.amount) > 0)), act('place_bid', (d, s) => s.refused && !(Number(d.amount) > 0)), act('create_ipo', (d, s) => s.refused)], hint: 'Enter 0, -5 or text as an amount and submit.' },
    { id: 'refuse.trade-not-owned', group: 'Refusals', label: 'Propose a trade the rules refuse', match: act('propose_trade', (d, s) => s.refused), uiAlso: true, hint: 'Offer more cash than you have, or a trade with nothing in it (the form should block it).' },
    { id: 'refuse.add-cash-over-cash', group: 'Refusals', label: 'Try to add more cash to a company than you have', match: act('manual_payment', (d, s) => s.refused && !!d.toCorpId), uiAlso: true, hint: 'Corporations → Add cash: enter more than your cash.' },

    // ----- people and devices (seen by the harness, not the engine) -----
    // ----- the Game tab (harness-observed on bot seats) -----
    { id: 'ui.buy-one-tap', group: 'Game tab', label: 'Buy $X in the dock buys at once (no sheet) for a player who runs no company', ui: true },
    { id: 'ui.buy-whos-buying', group: 'Game tab', label: "Buy opens Who's buying? for a player who runs a company", ui: true, hint: 'Run a company, then land on an unowned street and tap Buy.', stage: 'corporation-buys' },
    { id: 'ui.square-card-for-sale', group: 'Game tab', label: 'Square card names an unowned square you landed on, with its rents', ui: true },
    { id: 'ui.square-card-stamp', group: 'Game tab', label: 'Square card stamps the money a landing moved (rent or tax)', ui: true },
    { id: 'ui.move-tools', group: 'Game tab', label: 'Move tools row shows only the moves open now', ui: true },
    { id: 'ui.cash-since-turn', group: 'Game tab', label: '"Since your last turn" on the ticket stub', ui: true },
    { id: 'ui.turn-alerts-card', group: 'Game tab', label: 'One-time turn alerts card: Not now hides it for good on this device', ui: true },
    { id: 'ui.game-over-standings', group: 'Game tab', label: 'Final standings on the ticket after reloading a finished game', ui: true },

    { id: 'ui.email-sign-in', group: 'People', label: 'Sign in with an emailed code', ui: true },
    { id: 'ui.guest-join', group: 'People', label: 'Join from an invite link as a guest', ui: true },
    { id: 'ui.reload-resync', group: 'People', label: 'Reload mid-game and catch up', ui: true },
    { id: 'ui.offline-resync', group: 'People', label: 'Lose the network for a turn and catch up', ui: true },
    { id: 'ui.device-transfer', group: 'People', label: 'Move to another device with a transfer code', ui: true, hint: 'Play on another device → open the code on a new browser.' },
    { id: 'ui.rejoin-guest', group: 'People', label: 'Rejoin as an existing guest player by room code', ui: true },
    { id: 'ui.log-inspect', group: 'People', label: 'Inspect Recent events log (and category filters when shown)', ui: true },
    { id: 'ui.past-trades-filter', group: 'People', label: 'Filter Market › Past transactions (and Show more when >10)', ui: true },
    { id: 'ui.board-square-focus', group: 'People', label: 'Click squares on the Board tab to focus and inspect them', ui: true },
    { id: 'ui.mirror-parity', group: 'People', label: 'Client mirrors (TurnEndOutlook & LoanMath) match server state', ui: true },
];

// Card text rewrites "$200" to the room's Pass GO amount (cardWithHouseRules in movement.js).
const normalizeCardText = t => String(t || '').replace(/\$\d+/, '$200');

// Card pathways: one per card in each deck, named from the engine's own decks.
for (const [deck, cards] of [['chance', rules.CHANCE_CARDS], ['community_chest', rules.COMMUNITY_CHEST_CARDS]]) {
    for (const card of cards) {
        const expectedNorm = normalizeCardText(card.text);
        PATHWAYS.push({
            id: `card.${card.id}`,
            group: deck === 'chance' ? 'Chance cards' : 'Community Chest cards',
            label: card.text,
            match: ev('card_draw', d => d.deckType === deck && (d.card === card.text || normalizeCardText(d.card) === expectedNorm)),
            stage: `card:${card.id}`,
        });
    }
}

// Every player and company that can hold loans.
function allBorrowers(s) {
    return [...(s.players || []), ...(s.corporations || [])];
}

function allDebts(s) {
    return allBorrowers(s).flatMap(b => b.debts || []);
}

// A bankruptcy followed by `type` before that End Turn's turn_end (one action's events).
function bankruptcyThen(events, type) {
    let hits = 0;
    events.forEach((e, i) => {
        if (e.event_type !== 'bankruptcy') return;
        for (const next of events.slice(i + 1, i + 12)) {
            if (next.event_type === type) { hits++; break; }
            if (next.event_type === 'turn_end' || next.event_type === 'game_ended') break;
        }
    });
    return hits;
}

// Counteroffers that resolved (accepted or declined).
function counterTradeResolved(events, resolveType, predicate = () => true) {
    const counterIds = new Set(
        events
            .filter(e => e.event_type === 'trade_offer_proposed' && e.data?.counterOfferId && e.data?.offerId)
            .map(e => e.data.offerId)
    );
    return events.filter(e => e.event_type === resolveType && counterIds.has(e.data?.offerId) && safe(() => predicate(e.data))).length;
}

// Mergers that completed immediately on proposal (buyer side held >50% of target, so no vote_merger occurred).
function mergerPassedWithoutVote(events) {
    const votedIds = new Set(
        events.filter(e => e.event_type === 'merger_vote' && e.data?.mergerId).map(e => e.data.mergerId)
    );
    return events.filter(e => e.event_type === 'merger_completed' && e.data?.mergerId && !votedIds.has(e.data.mergerId)).length;
}

function rentKind(d) {
    if (!/^Rent for /.test(d.reason || '')) return null;
    const prop = propByName.get(d.propertyName) || rules.MONOPOLY_PROPERTIES.find(p => d.reason.endsWith(p.name));
    if (!prop) return 'street';
    const kind = kindOf(prop);
    if (kind !== 'street') return kind;
    // Payout shareholder discounts reduce amountOwed; fullRent holds the undiscounted street rent.
    const owed = Number(d.fullRent ?? d.amountOwed ?? d.amount);
    const rent = prop.rent || [];
    if (owed === rent[5]) return 'hotel';
    if (rent.slice(1, 5).includes(owed)) return 'houses';
    if (owed === rent[0] * 2) return 'monopoly';
    return 'street';
}

function matchesAny(match, events, actions) {
    const list = Array.isArray(match) ? match : [match];
    return list.map(m => m.source === 'actions'
        ? actions.filter(a => a.action_type === m.type && safe(() => m.test(a.payload, a))).length
        : events.filter(e => e.event_type === m.type && safe(() => m.test(e.data))).length);
}

function safe(fn) { try { return fn(); } catch { return false; } }

// events: [{ event_type, data }], state: final game_state, uiMarks: Set of ui ids.
function coverage(events, state, uiMarks = new Set(), actions = []) {
    return PATHWAYS.map(p => {
        let hits = 0;
        if (p.ui) hits = uiMarks.has(p.id) ? 1 : 0;
        // State pathways count if the final state shows them, or the bot saw them after any turn.
        else if (p.state) hits = (state && safe(() => p.state(state))) || uiMarks.has(p.id) ? 1 : 0;
        else if (p.seq) hits = Number(safe(() => p.seq(events))) || 0;
        else {
            const counts = matchesAny(p.match, events, actions);
            hits = p.all ? Math.min(...counts) : counts.reduce((a, b) => a + b, 0);
            // uiAlso: the UI may refuse it before the server sees it; the harness marks that it did.
            if (p.uiAlso && uiMarks.has(p.id)) hits += 1;
        }
        return { id: p.id, group: p.group, label: p.label, hits, hint: p.hint || null, stage: p.stage || null };
    });
}

function readEvents(sql, gameId) {
    return sql('SELECT event_type, event_data FROM game_events WHERE game_id = ? ORDER BY created_at', [gameId])
        .map(r => ({ event_type: r.event_type, data: safe(() => JSON.parse(r.event_data)) || {} }));
}

// What players submitted. The server only stores applied actions, so the harness
// adds refused ones it saw in the browser (see daemon recordApi4xx).
function readActions(sql, gameId, refused = []) {
    const applied = sql('SELECT action_type, request_json FROM game_actions WHERE game_id = ?', [gameId])
        .map(r => {
            const req = safe(() => JSON.parse(r.request_json)) || {};
            return { action_type: r.action_type, payload: req.payload || req, refused: false };
        });
    return applied.concat(refused);
}

function summarize(cov) {
    const groups = new Map();
    for (const c of cov) {
        const g = groups.get(c.group) || { hit: 0, total: 0, missing: [] };
        g.total++;
        if (c.hits) g.hit++; else g.missing.push(c);
        groups.set(c.group, g);
    }
    return groups;
}

module.exports = { PATHWAYS, coverage, readEvents, readActions, summarize, rules };
