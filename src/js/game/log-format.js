// Game log wording: turns stored game events into the sentences shown in the
// Recent events tab, sorts each event into a category (icon, label, filters),
// and renders the log turn by turn.
// Part of the game page; plain top-level functions, loaded before game.js.

// Event categories: the icon and label on each log row, and the Recent events
// filters (see LOG_EVENT_FILTERS) each category shows under. Icons are line
// drawings (LOG_ICON_PATHS) so they match the rest of the page on every device.
const LOG_EVENT_CATEGORIES = {
    dice: { label: 'Dice', icon: 'dice', filters: ['moves'] },
    go: { label: 'GO', icon: 'go', filters: ['moves', 'money'] },
    card: { label: 'Card', icon: 'card', filters: ['moves'] },
    jail: { label: 'Jail', icon: 'jail', filters: ['moves'] },
    purchase: { label: 'Purchase', icon: 'house', filters: ['property', 'money'] },
    houses: { label: 'Houses', icon: 'build', filters: ['property', 'money'] },
    auction: { label: 'Auction', icon: 'gavel', filters: ['property'] },
    payment: { label: 'Payment', icon: 'cash', filters: ['money'] },
    trade: { label: 'Trade', icon: 'swap', filters: ['trades'] },
    company: { label: 'Company', icon: 'chart', filters: ['companies'] },
    loan: { label: 'Loan', icon: 'bank', filters: ['companies'] },
    bankrupt: { label: 'Bankrupt', icon: 'burst', filters: ['money'] },
    rules: { label: 'Rules', icon: 'scroll', filters: ['rules'] },
    turn: { label: 'Turn', icon: 'next', filters: [] },
    game: { label: 'Game', icon: 'flag', filters: [] },
    other: { label: 'Event', icon: 'dot', filters: [] },
};

const LOG_ICON_PATHS = {
    dice: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1" fill="currentColor"/><circle cx="15" cy="15" r="1" fill="currentColor"/><circle cx="15" cy="9" r="1" fill="currentColor"/><circle cx="9" cy="15" r="1" fill="currentColor"/>',
    go: '<path d="M5 20V4"/><path d="M5 4h11l-2 3.5 2 3.5H5"/>',
    card: '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M10 9.5a2 2 0 1 1 2.6 1.9c-.4.2-.6.5-.6.9V13"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/>',
    jail: '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M9 4v16M15 4v16"/>',
    house: '<path d="M4 11l8-6 8 6v8H4z"/><path d="M10 19v-5h4v5"/>',
    build: '<path d="M3 20h18"/><path d="M6 20V10l5-4 5 4v10"/><path d="M18 20v-7h3"/>',
    gavel: '<path d="M13 4l7 7M10 7l7 7M11.5 5.5l-5 5 3 3 5-5"/><path d="M8 12l-5 5 2 2 5-5"/><path d="M12 20h8"/>',
    cash: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9v.01M18 15v.01"/>',
    swap: '<path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5"/>',
    chart: '<path d="M4 19V5M4 19h16"/><path d="M7 15l4-4 3 3 5-6"/>',
    bank: '<path d="M3 9l9-5 9 5"/><path d="M5 10v7M9.5 10v7M14.5 10v7M19 10v7"/><path d="M3 20h18"/>',
    burst: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/>',
    scroll: '<path d="M7 3h10v18l-5-3-5 3z"/><path d="M10 8h4M10 11.5h4"/>',
    next: '<path d="M5 6l7 6-7 6z"/><path d="M14 6v12M19 6v12"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4c4-2 6 2 10 0v8c-4 2-6-2-10 0"/>',
    dot: '<circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
};

// The Recent events filter row, in order. 'all' shows everything.
const LOG_EVENT_FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'money', label: 'Money' },
    { key: 'moves', label: 'Moves' },
    { key: 'property', label: 'Property' },
    { key: 'trades', label: 'Deals' },
    { key: 'companies', label: 'Companies' },
    { key: 'rules', label: 'Rules' },
];

const LOG_EVENT_TYPE_CATEGORY = {
    dice_roll: 'dice',
    pass_go: 'go',
    card_draw: 'card',
    jail_fine_paid: 'jail',
    jail_card_used: 'jail',
    property_purchase: 'purchase',
    house_purchase: 'houses',
    property_auction_started: 'auction',
    property_auction_bid: 'auction',
    property_auction_passed: 'auction',
    property_auction_won: 'auction',
    property_auction_no_sale: 'auction',
    property_auction_canceled: 'auction',
    forced_payment: 'payment',
    tax_payment: 'payment',
    payment: 'payment',
    bankruptcy_claim_payment: 'payment',
    bankruptcy_claim_settled: 'payment',
    trade_offer_proposed: 'trade',
    trade_offer_accepted: 'trade',
    trade_offer_canceled: 'trade',
    trade_offer_expired: 'trade',
    transaction: 'trade',
    ipo_created: 'company',
    corporation_assets_added: 'company',
    share_purchase: 'company',
    chairman_changed: 'company',
    chairman_vacated: 'company',
    chairman_vote_proposed: 'company',
    chairman_vote_supported: 'company',
    rent_policy_changed: 'company',
    rent_policy_vote_proposed: 'company',
    rent_policy_vote_supported: 'company',
    rent_policy_vote_rejected: 'company',
    dividend_paid: 'company',
    rent_distributed: 'company',
    property_offer_made: 'company',
    property_offer_countered: 'company',
    property_offer_accepted: 'company',
    property_offer_closed: 'company',
    corporation_insolvent: 'company',
    merger_proposed: 'company',
    merger_vote: 'company',
    merger_completed: 'company',
    merger_closed: 'company',
    debt_issued: 'loan',
    debt_payment: 'loan',
    debt_refinanced: 'loan',
    debt_autopay: 'loan',
    loan_matured: 'loan',
    interest_accrual: 'loan',
    bankruptcy: 'bankrupt',
    bankruptcy_liquidation: 'bankrupt',
    rule_change_proposed: 'rules',
    rule_change_supported: 'rules',
    rule_change_rejected: 'rules',
    rule_change_withdrawn: 'rules',
    rule_change_expired: 'rules',
    rule_change_passed: 'rules',
    turn_end: 'turn',
    game_started: 'game',
    game_ended: 'game',
    game_paused: 'game',
    game_resumed: 'game',
};

// Events that belong to a second filter as well as their category's.
const LOG_EVENT_EXTRA_FILTERS = {
    jail_fine_paid: ['money'],
    dividend_paid: ['money'],
    rent_distributed: ['money'],
    property_offer_made: ['trades'],
    property_offer_countered: ['trades'],
    property_offer_accepted: ['trades'],
    property_offer_closed: ['trades'],
};

// { key, label, icon, filters } for one stored event.
function logEventCategory(type, data) {
    // Add cash: a payment into a corporation the payer runs, for new shares.
    let key = LOG_EVENT_TYPE_CATEGORY[type] || 'other';
    if (type === 'payment' && data && Object.prototype.hasOwnProperty.call(data, 'newShares')) key = 'company';
    const category = LOG_EVENT_CATEGORIES[key];
    const filters = category.filters.concat(LOG_EVENT_EXTRA_FILTERS[type] || []);
    if (type === 'payment' && key === 'company') filters.push('money');
    return { key, label: category.label, icon: category.icon, filters };
}

function logEventMatchesFilter(event, filterKey) {
    if (!filterKey || filterKey === 'all') return true;
    return logEventCategory(event.event_type, event.event_data).filters.includes(filterKey);
}

// The category icon for a log row, labelled for screen readers.
function renderLogEventIcon(category) {
    const paths = LOG_ICON_PATHS[category.icon] || LOG_ICON_PATHS.dot;
    return `<span class="log-icon" role="img" aria-label="${escapeHtml(category.label)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg></span>`;
}

// The search box: every word typed must appear in the row's sentence (any case).
function logEventMatchesSearch(event, query) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const text = logSentenceForViewer(formatLogEvent(event.event_type, event.event_data || {})).toLowerCase();
    return words.every(word => text.includes(word));
}

// Log amounts as everywhere else on the page: "$75", "$12.50".
function logMoney(value) {
    return formatMoney(Number(value || 0));
}

function logCount(value, noun) {
    const n = Number(value || 0);
    return `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;
}

// Older events store a corporation borrower as "[MBS]".
function logTicker(value) {
    return String(value || '').replace(/^\[(.*)\]$/, '$1');
}

// The viewer's own name at the start of a log line reads "You" ("Your"
// for "Alex's ..."). Not in hotseat games, where the viewer changes each turn.
function logViewerName() {
    if (typeof isHotseatMode !== 'undefined' && isHotseatMode) return null;
    return (typeof currentPlayerData !== 'undefined' && currentPlayerData?.name) || null;
}

function logSentenceForViewer(sentence, name = logViewerName()) {
    if (!name) return sentence;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Later in the sentence: "to Alex" → "to you", "Alex's offer" → "your offer".
    let text = sentence
        .replace(new RegExp(`(\\b(?:to|with|for|from|by|owing) )${escaped}(?=$|[\\s.,;:)])`, 'g'), '$1you')
        .replace(new RegExp(`( )${escaped}'s `, 'g'), '$1your ');
    if (!text.startsWith(name)) return text;
    const rest = text.slice(name.length);
    if (rest.startsWith("'s ")) return `Your ${rest.slice(3)}`;
    if (!rest.startsWith(' ')) return text;
    return `You${rest}`
        .replace(/^You has /, 'You have ')
        .replace(/^You was /, 'You were ')
        .replace(/^You is /, 'You are ');
}

// The sentence for an event as HTML, with dollar amounts in bold.
function formatLogEventHtml(type, data) {
    return escapeHtml(logSentenceForViewer(formatLogEvent(type, data)))
        .replace(/\$\d[\d,]*(?:\.\d+)?/g, amount => `<strong class="log-amount">${amount}</strong>`);
}

// SQLite stores created_at as UTC 'YYYY-MM-DD HH:MM:SS' with no zone; read it as UTC.
function parseLogTime(value) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
        return new Date(`${value.replace(' ', 'T')}Z`);
    }
    return new Date(value);
}

// The server sends events newest first by created_at, which has whole seconds;
// events from the same second come oldest first. Reverse each such run so the
// list is newest first throughout (a turn_end comes before the interest it charged).
function orderGameEventsNewestFirst(events) {
    const ordered = [];
    let run = [];
    (events || []).forEach(event => {
        if (run.length && run[0].created_at !== event.created_at) {
            ordered.push(...run.reverse());
            run = [];
        }
        run.push(event);
    });
    ordered.push(...run.reverse());
    return ordered;
}

// The Recent events list: rows grouped by turn under a "<name>'s turn" heading,
// newest first. A turn_end closes a turn, so it becomes the heading of the turn
// it ended rather than a row. currentPlayerName heads the newest, unfinished turn.
function renderGameLogHtml(events, filterKey, currentPlayerName, query = '') {
    const groups = [];
    let group = { player: null, rows: [] };
    let firstTurnSeen = false;
    events.forEach(event => {
        if (event.event_type === 'turn_end') {
            const data = event.event_data || {};
            if (!firstTurnSeen) group.player = data.nextPlayer || currentPlayerName;
            firstTurnSeen = true;
            groups.push(group);
            group = { player: data.player || null, rows: [] };
            return;
        }
        if (!formatLogEvent(event.event_type, event.event_data || {})) return;
        if (logEventMatchesFilter(event, filterKey) && logEventMatchesSearch(event, query)) group.rows.push(event);
    });
    if (!firstTurnSeen) group.player = currentPlayerName;
    groups.push(group);

    const html = groups.filter(item => item.rows.length).map(item => `
        ${item.player ? `<div class="log-turn">${escapeHtml(item.player === logViewerName() ? 'Your' : `${item.player}'s`)} turn</div>` : ''}
        ${item.rows.map(renderGameLogRow).join('')}
    `).join('');
    if (html) return html;
    const filter = LOG_EVENT_FILTERS.find(item => item.key === filterKey);
    const filtered = String(query || '').trim() || (filter && filter.key !== 'all');
    return filtered
        ? '<p class="log-empty empty-state">No matches. <button type="button" class="link-btn" data-game-action="log-clear">Clear</button></p>'
        : '<p class="log-empty empty-state">Nothing has happened yet.</p>';
}

function renderGameLogRow(event) {
    const category = logEventCategory(event.event_type, event.event_data);
    return `<div class="log-entry log-cat-${category.key}">
        ${renderLogEventIcon(category)}
        <div class="log-body">
            <span class="log-meta"><span class="log-time">${escapeHtml(formatLogTimestamp(event.created_at))}</span></span>
            <span class="log-message">${formatLogEventHtml(event.event_type, event.event_data)}</span>
        </div>
    </div>`;
}

// A house-rule value in log lines: Pass GO in dollars, the loan rate in percent.
function formatRuleLogValue(rule, value) {
    return rule === 'loanRate' ? `${Number(value)}%` : `$${Number(value)}`;
}

// Format a game event into a human-readable string
function formatLogEvent(type, data) {
    switch (type) {
        case 'rule_change_proposed':
            return `${data.actor} proposed changing ${data.label} from ${formatRuleLogValue(data.rule, data.from)} to ${formatRuleLogValue(data.rule, data.to)}`;
        case 'rule_change_supported':
            return `${data.actor} agreed to change ${data.label} to ${formatRuleLogValue(data.rule, data.to)}`;
        case 'rule_change_rejected':
            return `${data.actor} rejected ${data.proposer}'s rule change (${data.label} → ${formatRuleLogValue(data.rule, data.to)})`;
        case 'rule_change_withdrawn':
            return data.reason === 'bankrupt'
                ? `${data.actor}'s proposal to change ${data.label} was dropped after bankruptcy`
                : `${data.actor} withdrew the proposal to change ${data.label}`;
        case 'rule_change_expired':
            return `The vote to change ${data.label} to ${formatRuleLogValue(data.rule, data.to)} expired`;
        case 'rule_change_passed':
            return `Everyone agreed: ${data.label} ${formatRuleLogValue(data.rule, data.from)} → ${formatRuleLogValue(data.rule, data.to)}`;
        case 'property_purchase':
            if (data.actor) return `${data.actor} bought ${data.property} for ${data.buyer} for ${logMoney(data.price)}`;
            return `${data.buyer} bought ${data.property} for ${logMoney(data.price)}`;
        case 'rent_policy_changed': {
            const label = data.policy === 'payout' ? 'Payout' : 'Reinvest';
            return data.method === 'unanimous'
                ? `Every ${data.ticker} shareholder agreed: ${data.ticker} switched to ${label}`
                : `${data.actor} switched ${data.ticker} to ${label}`;
        }
        case 'rent_policy_vote_proposed':
            return `${data.actor} proposed switching ${data.ticker} to ${data.policy === 'payout' ? 'Payout' : 'Reinvest'}`;
        case 'rent_policy_vote_supported':
            return `${data.actor} agreed to switch ${data.ticker} to ${data.policy === 'payout' ? 'Payout' : 'Reinvest'}`;
        case 'rent_policy_vote_rejected':
            return `${data.actor} rejected switching ${data.ticker} to ${data.policy === 'payout' ? 'Payout' : 'Reinvest'}`;
        case 'dividend_paid':
            return `${data.ticker} paid a ${logMoney(data.amount)} dividend: ${formatPayouts(data.payouts)}`;
        case 'rent_distributed':
            return `${data.ticker} passed ${data.payer}'s rent to its shareholders: ${formatPayouts(data.payouts)}`;
        case 'property_offer_made':
            return `${data.offerer} offered ${(data.properties || []).join(', ')} to ${data.ticker} for ${logMoney(data.price)} in ${data.payWith === 'cash' ? 'cash' : 'new shares'}`;
        case 'property_offer_countered':
            return `${data.actor} countered: ${(data.properties || []).join(', ')} to ${data.ticker} for ${logMoney(data.price)}`;
        case 'property_offer_accepted':
            return `${data.ticker} took ${(data.properties || []).join(', ')} from ${data.offerer} for ${Number(data.newShares) > 0 ? `${ShareDeals.count(data.newShares)} new shares` : `${logMoney(data.price)}`}`;
        case 'property_offer_closed':
            return `The offer of ${(data.properties || []).join(', ')} to ${data.ticker} was ${data.status === 'expired' ? 'left to expire' : data.status}`;
        case 'ipo_created':
            return `${data.founder} took ${data.ticker} public`;
        case 'corporation_assets_added': {
            const names = Array.isArray(data.properties) ? data.properties.join(', ') : 'property';
            const shares = Number(data.newShares || 0);
            return `${data.actor} put ${names} into ${data.ticker}${shares ? ` for ${ShareDeals.count(shares)} new share${shares === 1 ? '' : 's'}` : ''}`;
        }
        case 'share_purchase': {
            return `${data.buyer} bought ${logCount(data.shares, 'share')} of ${data.ticker} for ${logMoney(data.totalCost)}`;
        }
        case 'chairman_changed':
            if (data.method === 'bankruptcy') return `${data.chairman} now runs ${data.ticker} after a bankruptcy`;
            return `${data.chairman} now runs ${data.ticker}${data.method === 'vote' ? ' by vote' : ' with over half the shares'}`;
        case 'chairman_vacated':
            return `${data.ticker} has no chairman after ${data.formerChairman} went bankrupt`;
        case 'chairman_vote_proposed':
            return `Vote opened: ${data.candidate} to run ${data.ticker}`;
        case 'chairman_vote_supported':
            return `${data.supporter} backed ${data.candidate} to run ${data.ticker}`;
        case 'debt_issued':
            return `${data.actor ? `${data.actor} borrowed ${logMoney(data.amount)} for ${logTicker(data.issuer)}` : `${data.issuer} borrowed ${logMoney(data.amount)}`}${data.termTurns ? ` over ${data.termTurns} turn${Number(data.termTurns) === 1 ? '' : 's'}` : ''} at ${data.interestRate}% per turn`;
        case 'debt_payment':
            return data.paidOff
                ? `${data.payer} paid off a loan (${logMoney(data.amount)})`
                : `${data.payer} paid ${logMoney(data.amount)} towards a loan`;
        case 'debt_refinanced':
            return `${data.borrower} refinanced ${logCount(data.refinancedDebtCount, 'loan')} into ${logMoney(data.amount)}${data.termTurns ? ` over ${data.termTurns} turns` : ''} at ${data.interestRate}% per turn and ${Number(data.netProceeds || 0) < 0 ? `paid ${logMoney(-Number(data.netProceeds))} down from cash` : `received ${logMoney(data.netProceeds || 0)} net cash`}`;
        case 'debt_autopay':
            if (typeof data.autopay === 'boolean') return `${data.borrower} turned autopay ${data.autopay ? 'on' : 'off'} for a loan`;
            return `${data.borrower} set autopay to ${LoanMath.autopayLabel(data.autopay).toLowerCase()} for a loan`;
        case 'loan_matured':
            return data.repaid
                ? `${data.borrower} repaid a loan in full at maturity (${logMoney(data.amount)})`
                : `${data.borrower} couldn't repay a ${logMoney(data.amount)} loan that came due`;
        case 'interest_accrual':
            return data.paid !== undefined
                ? `${data.player} paid ${logMoney(data.paid)} on loans`
                : `${data.player} was charged ${logMoney(data.interestCharged)} in interest`;
        case 'corporation_insolvent': {
            const propertyCount = Array.isArray(data.releasedProperties) ? data.releasedProperties.length : 0;
            const sharePositions = Array.isArray(data.wipedSharePositions) ? data.wipedSharePositions.length : 0;
            const debtCount = Array.isArray(data.clearedDebts) ? data.clearedDebts.length : 0;
            return `${data.ticker} went bust: ${logCount(propertyCount, 'property').replace('propertys', 'properties')} back to the Bank`;
        }
        case 'game_paused':
            return `${data.actor || 'Host'} paused the game${data.reason ? `: ${data.reason}` : ''}`;
        case 'game_resumed':
            return `${data.actor || 'Host'} resumed the game`;
        case 'forced_payment':
            if (Number(data.unpaidAmount || 0) > 0) {
                return `${data.from} owed ${logMoney(data.amountOwed || 0)} to ${data.to}${data.reason ? ` for ${data.reason}` : ''}; paid ${logMoney(data.amount || 0)}, ${logMoney(data.unpaidAmount || 0)} unpaid`;
            }
            if (data.fullRent) {
                return `${data.from} paid ${logMoney(data.amount)} to ${data.to} for ${data.reason} (${data.ownPercent}% off for their stake)`;
            }
            return `${data.from} paid ${logMoney(data.amount)} to ${data.to}${data.reason ? ` for ${data.reason}` : ''}`;
        case 'jail_fine_paid':
            return `${data.player} paid ${logMoney(data.amount)} to leave Jail`;
        case 'jail_card_used':
            return `${data.player} used a Get Out of Jail Free card`;
        case 'tax_payment':
            return `${data.from} paid ${logMoney(data.amount)} to ${data.to}${data.reason ? ` for ${data.reason}` : ''}`;
        case 'bankruptcy_claim_payment':
            return `${data.player} paid ${logMoney(data.amount)} toward ${data.reason} owed to ${data.creditor}`;
        case 'bankruptcy_claim_settled':
            return `${data.player} settled ${data.reason} owed to ${data.creditor}`;
        case 'bankruptcy':
            return `${data.player} went bankrupt${data.creditor ? ` owing ${data.creditor}` : ''}`;
        case 'bankruptcy_liquidation': {
            const propertyCount = Array.isArray(data.releasedProperties) ? data.releasedProperties.length : 0;
            const shares = (data.returnedSharePositions || []).reduce((sum, item) => sum + Number(item.shares || 0), 0);
            const transferredShares = (data.transferredSharePositions || []).reduce((sum, item) => sum + Number(item.shares || 0), 0);
            const destination = data.assetDestinationName || 'the Bank';
            const parts = [propertyCount ? `${propertyCount} propert${propertyCount === 1 ? 'y' : 'ies'} to ${destination}` : '', shares ? `${logCount(shares, 'share')} back to their companies` : '', transferredShares ? `${logCount(transferredShares, 'share')} to ${destination}` : ''].filter(Boolean);
            return `${data.player}'s holdings were sold off${parts.length ? `: ${parts.join(', ')}` : ''}`;
        }
        case 'turn_end':
            return `${data.player} ended the turn — it's now ${data.nextPlayer}'s turn`;
        case 'trade_offer_proposed':
            return data.counterOfferId
                ? `${data.proposer} countered ${data.recipient}'s trade offer`
                : `${data.proposer} proposed a trade with ${data.recipient}`;
        case 'trade_offer_accepted':
            return `${data.accepter} accepted ${data.proposer}'s trade offer`;
        case 'trade_offer_canceled':
            if (data.reason === 'host') return `${data.actor} canceled ${data.proposer}'s trade offer as host`;
            if (data.reason === 'bankruptcy') return `${data.proposer}'s trade offer was canceled: ${data.actor} is bankrupt`;
            return `${data.actor} ${data.status === 'declined' ? 'declined' : 'canceled'} ${data.proposer && data.proposer !== data.actor ? `${data.proposer}'s` : 'a'} trade offer`;
        case 'trade_offer_expired':
            return `${data.proposer}'s trade offer to ${data.recipient} expired`;
        case 'transaction':
            return `${data.player1} and ${data.player2} traded: ${logTradeSide(data.player1Cash, data.player1Assets)} for ${logTradeSide(data.player2Cash, data.player2Assets)}`;
        case 'payment':
            if (Object.prototype.hasOwnProperty.call(data, 'newShares')) {
                const shares = Number(data.newShares || 0);
                return `${data.from} put ${logMoney(data.amount)} into ${data.to}${shares ? ` for ${ShareDeals.count(shares)} new share${shares === 1 ? '' : 's'}` : ''}`;
            }
            return `${data.from} paid ${logMoney(data.amount)} to ${data.to}`;
        case 'game_started':
            return 'Game started';
        case 'game_ended':
            return `Game over — ${data.reason}`;
        case 'house_purchase':
            if (data.actor && data.actor !== data.player) return `${data.actor} built for ${data.player} for ${logMoney(data.cost)}`;
            return `${data.player} built for ${logMoney(data.cost)}`;
        case 'property_auction_started':
            return `${data.startedBy} started an auction for ${data.property}`;
        case 'property_auction_bid':
            return `${data.bidder} bid ${logMoney(data.amount)} for ${data.property}`;
        case 'property_auction_passed':
            return `${data.player} passed on ${data.property}`;
        case 'property_auction_won':
            return `${data.winner} won ${data.property} at auction for ${logMoney(data.amount)}`;
        case 'property_auction_no_sale':
            return `No one bought ${data.property} at auction`;
        case 'property_auction_canceled':
            return `${data.actor} canceled the auction for ${data.property}`;
        case 'dice_roll':
            if (data.sentToJail) return `${data.player} rolled ${data.die1}+${data.die2}=${data.total} — sent to Jail`;
            if (data.inJail) return `${data.player} rolled ${data.die1}+${data.die2}=${data.total} and stayed in Jail`;
            return `${data.player} rolled ${data.die1}+${data.die2}=${data.total}${data.jailReleased ? ' — out of Jail,' : ' —'} moved to ${data.square}${data.isDoubles ? ' (doubles!)' : ''}`;
        case 'card_draw':
            return `${data.player} drew ${deckDisplayName(data.deckType)}: "${data.card}"`;
        case 'pass_go':
            return `${data.player} passed GO — collected ${logMoney(data.amount)}`;
        case 'merger_proposed':
            return `${data.proposer} proposed merging ${data.target} into ${data.acquirer}`;
        case 'merger_vote':
            return `${data.actor} voted ${data.approve ? 'yes' : 'no'} on merging ${data.target} into ${data.acquirer}`;
        case 'merger_completed':
            return `${data.target} merged into ${data.ticker || data.acquirer}`;
        case 'merger_closed':
            return `The merger of ${data.target} into ${data.acquirer} ${data.status === 'rejected' ? 'was voted down' : (data.status === 'withdrawn' ? 'was withdrawn' : 'was called off')}`;
        default:
            // An event this page doesn't know yet: skip the row rather than show raw data.
            if (typeof console !== 'undefined') console.warn('No log wording for event', type);
            return '';
    }
}

// One side of a finished trade: "$50", "2 properties", "$50 and 1 property", "nothing".
function logTradeSide(cash, assets) {
    const parts = [];
    if (Number(cash) > 0) parts.push(logMoney(cash));
    if (Number(assets) > 0) parts.push(`${Number(assets)} item${Number(assets) === 1 ? '' : 's'}`);
    return parts.join(' and ') || 'nothing';
}

function formatPayouts(payouts) {
    return (payouts || []).map(p => `${logMoney(p.amount)} to ${p.name}`).join(', ');
}

function formatLogTimestamp(value) {
    const date = parseLogTime(value);
    if (Number.isNaN(date.getTime())) return '';
    const sameDay = date.toDateString() === new Date().toDateString();
    return date.toLocaleString([], sameDay
        ? { hour: 'numeric', minute: '2-digit' }
        : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
