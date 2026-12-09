// The Debt sheet: your loans and your corporations' (balances, autopay,
// payments), new loans and refinancing. Loan terms, quotes and status wording
// come from loans.js (LoanMath), which mirrors the server's loan rules; the End
// Turn previews and the limit sum are in debt-outlook.js.
// Part of the game page; reads game.js's state. Buttons run via action-dispatcher.js.

// The sheet's panes, as tabs: Borrow, Active, Refinance, Autopay (what End Turn
// takes). The tabs drive the #debtAction select, which scripts can also set.
function openDebtModal() {
    const canAct = canMakeAnytimeMove();
    const select = document.getElementById('debtAction');
    select.querySelectorAll('option[value="issue"], option[value="refinance"]').forEach(option => {
        option.disabled = !canAct;
    });
    const hasShortfall = debtBorrowers().some(b => ((b.account?.debts || []).length || (!b.corp && borrowerOutlook(b).claim)) && borrowerOutlook(b).failing);
    select.value = hasShortfall ? 'autopay' : (canAct && !getManagedLoans().length ? 'issue' : 'loans');
    // The rate is a house rule: a chip in the header.
    document.getElementById('loanRatesHint').textContent = `${LoanMath.loanRate(currentGame.game_state)}% / turn`;
    document.getElementById('debtIssuer').innerHTML = debtIssuerOptionsHtml();
    document.getElementById('debtIssuerGroup').hidden = debtBorrowers().length < 2;
    document.getElementById('loanAmount').value = '';
    ['loan', 'refinance'].forEach(prefix => {
        fillLoanTermOptions(`${prefix}Term`);
        document.getElementById(`${prefix}Term`).value = String(LoanMath.DEFAULT_LOAN_TERM);
        document.getElementById(`${prefix}Autopay`).value = 'pay_down';
        renderTermChips(prefix);
    });
    renderLoanList();
    renderBorrowingLimit();
    renderLoanTerms('loan');
    renderRefinanceBorrowerOptions();
    toggleDebtForm();

    openModal('debtModal');
}

// Live refresh while the Debt sheet stays open: updates balances, borrowing
// room and previews without wiping typed amounts or switching tabs unless the
// current tab became disabled (e.g., an auction opened).
function refreshDebtModalIfOpen() {
    if (!document.getElementById('debtModal')?.classList.contains('active') || !currentGame) return;
    const canAct = canMakeAnytimeMove();
    const select = document.getElementById('debtAction');
    select.querySelectorAll('option[value="issue"], option[value="refinance"]').forEach(option => {
        option.disabled = !canAct;
    });
    if (!canAct && (select.value === 'issue' || select.value === 'refinance')) {
        select.value = 'loans';
    }
    document.getElementById('loanRatesHint').textContent = `${LoanMath.loanRate(currentGame.game_state)}% / turn`;
    const issuerEl = document.getElementById('debtIssuer');
    const prevIssuer = issuerEl.value;
    issuerEl.innerHTML = debtIssuerOptionsHtml();
    if ([...issuerEl.options].some(o => o.value === prevIssuer)) issuerEl.value = prevIssuer;
    document.getElementById('debtIssuerGroup').hidden = debtBorrowers().length < 2;
    const holdNote = anytimeMoveHoldNote();
    document.querySelectorAll('#debtModal [data-debt-tab]').forEach(tab => {
        const disabled = !!select.querySelector(`option[value="${tab.dataset.debtTab}"]`)?.disabled;
        tab.disabled = disabled;
        tab.title = disabled ? holdNote : '';
    });
    renderLoanList();
    if (select.value === 'issue') {
        renderLoanTerms('loan');
        renderBorrowingLimit();
    } else if (select.value === 'refinance') {
        renderLoanTerms('refinance');
        updateRefinanceSummary();
    } else {
        toggleDebtForm();
    }
}

// Loans you can manage: your own, then those of corporations you run.
function getManagedLoans() {
    const own = getPersonalDebts().map(debt => ({ debt, corp: null }));
    const corporate = getEligibleDebtCorporations()
        .filter(corp => !ShareDeals.isClosed(corp))
        .flatMap(corp => (corp.debts || []).map(debt => ({ debt, corp })));
    return [...own, ...corporate];
}

function renderLoanList() {
    const container = document.getElementById('loanList');
    if (!container) return;
    renderEndTurnOutlook();
    const loans = getManagedLoans();
    const count = document.getElementById('debtActiveCount');
    if (count) {
        count.textContent = String(loans.length);
        count.hidden = !loans.length;
    }
    document.getElementById('autopayEmpty')?.toggleAttribute('hidden', loans.length > 0);
    if (!loans.length) {
        const available = borrowingAvailable(currentPlayerData);
        const cta = canMakeAnytimeMove() && available > 0 && Number.isFinite(available)
            ? `<button type="button" class="btn btn-secondary btn-sm" data-debt-tab-go="issue">Borrow up to ${formatMoney(available)}</button>`
            : '';
        container.innerHTML = `<div class="empty-state debt-empty"><p>No loans.</p>${cta}</div>`;
        return;
    }
    const isMyTurn = isCurrentUsersTurn();
    const canAct = canMakeAnytimeMove();
    container.innerHTML = loans.map(({ debt, corp }) => renderLoanRow(debt, corp, isMyTurn, canAct)).join('');
}

// Payments and refinancing are open at any time (canAct), but a loan only
// counts down at the end of its servicer's turn (isMyTurn).
function renderLoanRow(debt, corp, isMyTurn, canAct) {
    const status = LoanMath.loanStatus(debt, { dueThisTurn: loanDueOnMyTurn(corp, isMyTurn) });
    const cash = corp ? Number(corp.cash || 0) : Number(currentPlayerData?.cash || 0);
    const autopayId = `loan-autopay-${debt.id}`;
    const amountId = `loan-pay-${debt.id}`;
    const ids = `data-debt-id="${escapeHtml(debt.id)}" data-corp-id="${escapeHtml(corp ? corp.id : '')}"`;
    // The badge has the turns left and the select the amount autopay takes;
    // only what they don't show is said.
    let schedule = '';
    if (status.dueInFull) {
        const when = status.dueThisTurn ? 'this turn' : 'next turn';
        schedule = `${formatMoney(status.nextPayment)} due ${when}, or ${corp ? `${corp.ticker} goes bust` : 'you go bankrupt'}.`;
    } else if (status.autopay === 'interest_only') {
        schedule = 'Balance due when the term ends.';
    } else if (status.autopay === 'off') {
        schedule = `+${formatMoney(status.interestNext)} interest at End Turn.`;
    }
    const autopayOptions = LoanMath.AUTOPAY_MODES.map(mode => {
        const amount = mode.value === 'pay_down' ? status.installment : mode.value === 'interest_only' ? status.interestNext : 0;
        const text = mode.value === 'off' ? mode.label : `${mode.label} · ${formatMoney(amount)}`;
        return `<option value="${mode.value}"${status.autopay === mode.value ? ' selected' : ''}>${escapeHtml(text)}</option>`;
    }).join('');
    const payDisabled = canAct ? '' : ' disabled';
    return `
        <article class="loan-row${status.dueInFull ? ' is-due' : ''}" ${ids}>
            <div class="loan-row-head">
                <span class="loan-balance">${formatMoney(status.balance)}</span>
                <span class="badge ${status.dueInFull ? 'badge-danger' : 'badge-info'}">${escapeHtml(status.turnsLabel)}</span>
            </div>
            ${corp ? `<p class="debt-detail">${escapeHtml(corp.ticker)}</p>` : ''}
            ${schedule ? `<p class="loan-schedule">${escapeHtml(schedule)}</p>` : ''}
            <div class="loan-autopay">
                <label class="field-label" for="${escapeHtml(autopayId)}">Autopay</label>
                <select id="${escapeHtml(autopayId)}" data-loan-autopay ${ids}${status.dueInFull ? ' disabled' : ''}>${autopayOptions}</select>
            </div>
            <div class="loan-pay">
                <label class="sr-only" for="${escapeHtml(amountId)}">Amount to pay</label>
                <div class="inline-action-row">
                    <input type="number" inputmode="decimal" min="0" step="0.01" id="${escapeHtml(amountId)}" placeholder="Up to ${escapeHtml(formatMoney(Math.min(cash, status.balance)))}"${payDisabled}>
                    <button type="button" class="btn btn-secondary btn-sm" data-loan-pay ${ids}${payDisabled}>Pay</button>
                </div>
                <div class="loan-row-actions">
                    <button type="button" class="btn btn-success btn-sm" data-loan-payoff ${ids}${payDisabled || (cash < status.balance ? ' disabled' : '')}${!canAct ? ` title="${escapeHtml(anytimeMoveHoldNote())}"` : (cash < status.balance ? ` title="Not enough cash (${escapeHtml(formatMoney(cash))} available)"` : '')}>Pay off ${formatMoney(status.balance)}</button>
                    <button type="button" class="btn ${status.dueInFull ? 'btn-primary' : 'btn-secondary'} btn-sm" data-loan-refinance ${ids}${payDisabled}>Refinance</button>
                </div>
                ${canAct ? '' : '<p class="debt-detail">Payments wait for the auction or the pause to end.</p>'}
            </div>
        </article>
    `;
}

// A corporation's loans count down on the turn of whoever services them (its chairman).
function loanDueOnMyTurn(corp, isMyTurn = isCurrentUsersTurn()) {
    return isMyTurn && (!corp || TurnEndOutlook.servicesLoansOf(corp, currentUser.id));
}

function findManagedLoan(element) {
    const debtId = element.dataset.debtId;
    const corpId = element.dataset.corpId || null;
    return getManagedLoans().find(item => item.debt.id === debtId && (item.corp ? item.corp.id : null) === corpId) || null;
}

async function handleLoanListClick(event) {
    const button = event.target.closest('[data-loan-pay], [data-loan-payoff], [data-loan-refinance]');
    if (!button) return;
    const loan = findManagedLoan(button);
    if (!loan) return;
    if (button.hasAttribute('data-loan-refinance')) {
        openRefinanceFor(loan.corp ? `corporation:${loan.corp.id}` : 'player', [loan.debt.id]);
        return;
    }
    let amount;
    if (button.hasAttribute('data-loan-payoff')) {
        amount = Number(loan.debt.principal || 0);
    } else {
        amount = parseFloat(document.getElementById(`loan-pay-${loan.debt.id}`).value);
        if (!(amount > 0)) {
            showSheetError('debtModal', 'Enter an amount to pay.');
            return;
        }
    }
    await submitGameAction('pay_debt', { debtId: loan.debt.id, corpId: loan.corp ? loan.corp.id : undefined, amount }, {
        errorText: "Couldn't pay the loan. Nothing changed.",
        onSaved: renderLoanList,
    });
}

async function handleLoanAutopayChange(event) {
    const input = event.target.closest('[data-loan-autopay]');
    if (!input) return;
    const loan = findManagedLoan(input);
    if (!loan) return;
    await submitGameAction('set_debt_autopay', { debtId: loan.debt.id, corpId: loan.corp ? loan.corp.id : undefined, autopay: input.value }, {
        errorText: "Couldn't change autopay. Nothing changed.",
    });
    // Redraw either way, so a refused change puts the choice back.
    renderLoanList();
}

// The term dropdown: 5 to 30 turns, in steps of 5.
function fillLoanTermOptions(selectId) {
    const select = document.getElementById(selectId);
    if (select.options.length) return;
    const terms = [];
    for (let term = LoanMath.MIN_LOAN_TERM; term <= LoanMath.MAX_LOAN_TERM; term += LoanMath.LOAN_TERM_STEP) terms.push(term);
    select.innerHTML = terms.map(term => `<option value="${term}">${term} turn${term === 1 ? '' : 's'}</option>`).join('');
}

// What the loan typed costs at the term and autopay chosen. prefix: 'loan' or 'refinance'.
function renderLoanTerms(prefix) {
    const amount = parseFloat(document.getElementById(`${prefix}Amount`).value);
    const turns = selectedLoanTerm(`${prefix}Term`);
    const autopay = document.getElementById(`${prefix}Autopay`).value;
    const rate = LoanMath.loanRate(currentGame.game_state);
    const quote = document.getElementById(`${prefix}TermQuote`);
    renderTermChips(prefix);
    if (!(amount > 0)) {
        quote.textContent = '';
        return;
    }
    const q = LoanMath.loanQuote(amount, rate, turns);
    if (autopay === 'pay_down') {
        quote.textContent = `${formatMoney(q.payment)} a turn for ${turns} turns, ${formatMoney(q.total)} in total.`;
    } else if (autopay === 'interest_only') {
        quote.textContent = `${formatMoney(q.interest)} interest a turn, then ${formatMoney(q.finalPayment)} on the last turn: ${formatMoney(q.interestOnlyTotal)} in total.`;
    } else {
        const owed = Math.round(amount * Math.pow(1 + rate / 100, turns) * 100) / 100;
        quote.textContent = `Nothing taken until the last turn, then ${formatMoney(owed)} with interest.`;
    }
}

// The term as chips (5t to 30t); the select underneath keeps the value.
function renderTermChips(prefix) {
    const container = document.getElementById(`${prefix}TermChips`);
    const select = document.getElementById(`${prefix}Term`);
    if (!container || !select) return;
    const current = select.value;
    const html = Array.from(select.options).map(option => {
        const on = option.value === current;
        return `<button type="button" class="term-chip" role="radio" aria-checked="${on}" data-term-chip="${escapeHtml(prefix)}" data-term="${escapeHtml(option.value)}" aria-label="${escapeHtml(option.textContent)}">${escapeHtml(option.value)}t</button>`;
    }).join('');
    if (container.dataset.html !== html) {
        container.innerHTML = html;
        container.dataset.html = html;
    }
}

function selectedLoanTerm(selectId) {
    return Number(document.getElementById(selectId)?.value || LoanMath.DEFAULT_LOAN_TERM);
}

function debtIssuerOptionsHtml() {
    return debtBorrowers().map(borrower =>
        `<option value="${escapeHtml(borrower.key)}">${escapeHtml(borrower.corp ? borrower.corp.ticker : 'You')}</option>`
    ).join('');
}

function getEligibleDebtCorporations() {
    const gameState = currentGame.game_state;
    return (gameState.corporations || []).filter(corp => canManageCorporationDebtUi(corp, currentUser.id));
}

function canManageCorporationDebtUi(corp, userId) {
    if (!corp || !userId) return false;
    return corp.chairmanId === userId || hasMajoritySharesUi(corp, userId);
}

// The borrowing limit the server worked out: all of a borrower's loans may reach
// 90% of what they own (a company: its properties).
function selectedBorrower() {
    const issuer = document.getElementById('debtIssuer')?.value || 'player';
    return debtBorrowers().find(borrower => borrower.key === issuer) || debtBorrowers()[0];
}

// The limit, and what the loan typed would leave at End Turn.
function renderBorrowingLimit() {
    const borrower = selectedBorrower();
    const amount = parseFloat(document.getElementById('loanAmount').value);
    document.getElementById('loanLimit').innerHTML = borrowingLimitHtml(borrower.account, borrower.corp, 0, amount > 0 ? amount : 0);
    const shortfall = borrowerOutlook(borrower).shortfall;
    const hint = document.getElementById('loanShortfallHint');
    hint.hidden = !(shortfall > 0);
    hint.textContent = shortfall > 0
        ? `${borrower.corp ? `${borrower.corp.ticker} is` : "You're"} ${formatMoney(shortfall)} short at End Turn. Borrow at least that${(borrower.account.debts || []).some(debt => Number(debt.turnsRemaining || 0) <= 1) ? ', or refinance the loan that\'s due' : ''}.`
        : '';
    renderLoanSliderAndPresets(borrower, shortfall);
    renderDebtPreview('loanPreview', borrower, amount > 0 ? {
        cash: Number(borrower.account.cash || 0) + amount,
        debts: [...(borrower.account.debts || []), proposedLoan(amount, selectedLoanTerm('loanTerm'), document.getElementById('loanAutopay').value)],
    } : null, amount > 0 ? overLimitProblem(borrower.account, amount) : '');
}

// Opens Take a new loan for a borrower, with an amount filled in.
function openNewLoanFor(key, amount) {
    document.getElementById('debtAction').value = 'issue';
    document.getElementById('debtIssuer').value = key;
    document.getElementById('loanAmount').value = amount > 0 ? debtAmountInputValue(Math.ceil(amount * 100) / 100) : '';
    renderLoanTerms('loan');
    toggleDebtForm();
    document.querySelector('#debtModal .modal-content').scrollTop = 0;
}

// Refinancing: pick a borrower (you, or a corporation you run), one or more of
// its loans, and the new loan amount. More than the selected balance pays out
// the difference; less pays the balance down from the borrower's cash.
function refinanceBorrowers() {
    return debtBorrowers().filter(borrower => (borrower.account?.debts || []).length);
}

function selectedRefinanceBorrower() {
    const value = document.getElementById('refinanceBorrower')?.value;
    return refinanceBorrowers().find(borrower => borrower.key === value) || null;
}

// Opens Refinance loans for a borrower with these loans ticked.
function openRefinanceFor(key, debtIds) {
    document.getElementById('debtAction').value = 'refinance';
    toggleDebtForm();
    document.getElementById('refinanceBorrower').value = key;
    document.getElementById('refinanceBorrowerGroup').hidden = refinanceBorrowers().length < 2;
    renderRefinanceDebtOptions();
    document.querySelectorAll('#debtsToRefinance input[type="checkbox"]').forEach(input => {
        input.checked = debtIds.includes(input.dataset.debtId);
    });
    handleRefinanceSelectionChange();
    document.querySelector('#debtModal .modal-content').scrollTop = 0;
}

function renderRefinanceBorrowerOptions() {
    const select = document.getElementById('refinanceBorrower');
    const previous = select.value;
    const borrowers = refinanceBorrowers();
    select.innerHTML = borrowers.map(borrower => `<option value="${escapeHtml(borrower.key)}">${escapeHtml(borrower.corp ? borrower.corp.ticker : 'You')}</option>`).join('');
    if (borrowers.some(borrower => borrower.key === previous)) select.value = previous;
    document.getElementById('refinanceBorrowerGroup').hidden = borrowers.length < 2;
    renderRefinanceDebtOptions();
}

function renderRefinanceDebtOptions() {
    const borrower = selectedRefinanceBorrower();
    const debts = borrower ? borrower.account.debts : [];
    const debtsHtml = debts.map((debt, index) => `
        <div class="asset-checkbox">
            <input type="checkbox" id="refinance-debt-${index}" value="${index}" data-debt-id="${escapeHtml(debt.id || '')}"${debts.length === 1 ? ' checked' : ''}>
            <label for="refinance-debt-${index}">
                ${debtOptionLabel(debt, index, borrower.corp)}
            </label>
        </div>
    `).join('');

    document.getElementById('debtsToRefinance').innerHTML = debtsHtml || '<p class="empty-state">No loans to refinance.</p>';
    document.getElementById('refinanceAmount').value = debts.length === 1 ? debtAmountInputValue(debtPrincipal(debts[0])) : '';
    lastRefinancePayoff = getRefinancePayoffAmount();
    renderLoanTerms('refinance');
    updateRefinanceSummary();
}

// The amount starts at the selected balance (same loan, new term) until the
// player types their own.
let lastRefinancePayoff = 0;
function handleRefinanceSelectionChange() {
    const amountInput = document.getElementById('refinanceAmount');
    const typed = parseFloat(amountInput.value);
    const payoff = getRefinancePayoffAmount();
    if (!Number.isFinite(typed) || Math.abs(typed - lastRefinancePayoff) < 0.005) {
        amountInput.value = payoff > 0 ? debtAmountInputValue(payoff) : '';
        renderLoanTerms('refinance');
    }
    lastRefinancePayoff = payoff;
    updateRefinanceSummary();
}

// An amount for a money box: whole dollars stay whole ("550"), cents stay ("71.25").
function debtAmountInputValue(value) {
    return String(Math.round(Number(value || 0) * 100) / 100);
}

function getPersonalDebts() {
    return Array.isArray(currentPlayerData?.debts) ? currentPlayerData.debts : [];
}

function debtPrincipal(debt) {
    return Number(debt?.principal || 0);
}

function debtOptionLabel(debt, index, corp) {
    const status = LoanMath.loanStatus(debt, { dueThisTurn: loanDueOnMyTurn(corp) });
    return `${formatMoney(debtPrincipal(debt))} · ${escapeHtml(status.turnsLabel.toLowerCase())}`;
}

function getSelectedRefinanceDebtItems() {
    const debts = selectedRefinanceBorrower()?.account.debts || [];
    return Array.from(document.querySelectorAll('#debtsToRefinance input:checked'))
        .map(input => Number(input.value))
        .filter(index => Number.isInteger(index) && debts[index])
        .map(index => ({ index, debt: debts[index] }));
}

function getRefinancePayoffAmount() {
    return getSelectedRefinanceDebtItems()
        .reduce((sum, item) => sum + debtPrincipal(item.debt), 0);
}

// What the new amount does: cash out above the balance, or pay down from cash below it.
function updateRefinanceSummary() {
    const summary = document.getElementById('refinanceSummary');
    if (!summary) return;
    const borrower = selectedRefinanceBorrower();
    const selected = getSelectedRefinanceDebtItems();
    document.getElementById('refinanceLimit').innerHTML = borrower
        ? borrowingLimitHtml(borrower.account, borrower.corp, getRefinancePayoffAmount())
        : '';
    summary.classList.remove('debt-flow-warning');
    renderRefinancePreview(borrower, selected);
    if (!borrower || !selected.length) {
        summary.textContent = borrower ? 'Pick the loans to replace.' : '';
        return;
    }
    const payoff = getRefinancePayoffAmount();
    const amount = parseFloat(document.getElementById('refinanceAmount').value);
    const whose = borrower.corp ? `${borrower.corp.ticker}'s` : 'your';
    const balance = `Balance ${formatMoney(payoff)}.`;
    if (!(amount > 0)) {
        summary.textContent = `${balance} More takes out cash; less pays down from ${whose} cash.`;
        return;
    }
    const difference = Math.round((amount - payoff) * 100) / 100;
    const cash = Number(borrower.account.cash || 0);
    if (difference > 0) {
        const available = Number(borrower.account.borrowing?.limit || 0)
            - Math.max(0, Number(borrower.account.borrowing?.owed || 0) - payoff);
        summary.textContent = `${balance} +${formatMoney(difference)} to ${whose} cash.`;
        summary.classList.toggle('debt-flow-warning', borrower.account.borrowing && amount > available + 0.005);
    } else if (difference < 0) {
        const short = -difference > cash + 0.005;
        summary.textContent = `${balance} −${formatMoney(-difference)} from ${whose} cash${short ? ` (only ${formatMoney(cash)} there)` : ''}.`;
        summary.classList.toggle('debt-flow-warning', short);
    } else {
        summary.textContent = `${balance} No cash moves.`;
    }
}

// What the account would look like after the refinance, at the amount, term and autopay chosen.
function renderRefinancePreview(borrower, selected) {
    const amount = parseFloat(document.getElementById('refinanceAmount').value);
    if (!borrower || !selected.length || !(amount > 0)) {
        renderDebtPreview('refinancePreview', null, null);
        return;
    }
    const replaced = new Set(selected.map(item => item.debt));
    const payoff = sumPrincipal(selected.map(item => item.debt));
    const cash = Number(borrower.account.cash || 0);
    let problem = '';
    if (amount > payoff) problem = overLimitProblem(borrower.account, amount, payoff);
    else if (payoff - amount > cash + 0.005) problem = `Paying down ${formatMoney(payoff - amount)} needs more than the ${formatMoney(cash)} there is.`;
    renderDebtPreview('refinancePreview', borrower, {
        cash: Number(borrower.account.cash || 0) + amount - payoff,
        debts: [
            ...(borrower.account.debts || []).filter(debt => !replaced.has(debt)),
            proposedLoan(amount, selectedLoanTerm('refinanceTerm'), document.getElementById('refinanceAutopay').value),
        ],
    }, problem);
}

function toggleDebtForm() {
    const action = document.getElementById('debtAction').value;
    const select = document.getElementById('debtAction');
    const holdNote = anytimeMoveHoldNote();
    document.querySelectorAll('#debtModal [data-debt-tab]').forEach(tab => {
        const on = tab.dataset.debtTab === action;
        tab.setAttribute('aria-selected', String(on));
        tab.setAttribute('tabindex', on ? '0' : '-1');
        tab.disabled = !!select.querySelector(`option[value="${tab.dataset.debtTab}"]`)?.disabled;
        tab.title = tab.disabled ? holdNote : '';
    });
    document.getElementById('loansView').hidden = action !== 'loans';
    document.getElementById('autopayView').hidden = action !== 'autopay';
    document.getElementById('issueDebtForm').hidden = action !== 'issue';
    document.getElementById('refinanceDebtForm').hidden = action !== 'refinance';
    const processButton = document.getElementById('process-debt-btn');
    processButton.hidden = action === 'loans' || action === 'autopay';
    processButton.textContent = action === 'refinance' ? 'Refinance' : 'Take loan';
    showSheetError('debtModal', '');
    if (action === 'loans' || action === 'autopay') renderLoanList();
    // Paying a loan off frees borrowing room; redraw it whenever the form opens.
    if (action === 'issue') renderBorrowingLimit();
    if (action === 'refinance') renderRefinanceBorrowerOptions();
}

// A tab click picks the pane through the select, so both stay in step.
function selectDebtTab(name) {
    const select = document.getElementById('debtAction');
    const option = select.querySelector(`option[value="${name}"]`);
    if (!option || option.disabled) return;
    select.value = name;
    toggleDebtForm();
}

// The amount slider and quick chips under the amount: a share of what can be
// borrowed, everything, or exactly the End Turn shortfall.
function renderLoanSliderAndPresets(borrower, shortfall) {
    const slider = document.getElementById('loanAmountSlider');
    const presets = document.getElementById('loanPresets');
    const input = document.getElementById('loanAmount');
    if (!slider || !presets) return;
    const available = borrowingAvailable(borrower.account);
    const max = Number.isFinite(available) ? Math.floor(available) : 0;
    slider.max = String(max);
    slider.hidden = max <= 0;
    slider.value = String(Math.min(max, Math.max(0, Math.round(parseFloat(input.value) || 0))));
    const chips = [];
    if (shortfall > 0 && shortfall <= max) chips.push({ amount: Math.ceil(shortfall), label: `Cover ${formatMoney(Math.ceil(shortfall))}` });
    [0.25, 0.5].forEach(share => {
        const amount = Math.floor(max * share);
        if (amount >= 10) chips.push({ amount, label: formatMoney(amount) });
    });
    if (max > 0) chips.push({ amount: max, label: `Max ${formatMoney(max)}` });
    const html = chips.map(chip => `<button type="button" class="chip-option" data-loan-preset="${chip.amount}">${escapeHtml(chip.label)}</button>`).join('');
    if (presets.dataset.html !== html) {
        presets.innerHTML = html;
        presets.dataset.html = html;
    }
    presets.hidden = !chips.length;
}

// Clicks inside the sheet that aren't buttons with their own handlers: tabs,
// term chips, amount presets and the empty state's Borrow button.
function handleDebtSheetClick(event) {
    const tab = event.target.closest('[data-debt-tab], [data-debt-tab-go]');
    if (tab) {
        selectDebtTab(tab.dataset.debtTab || tab.dataset.debtTabGo);
        return;
    }
    const chip = event.target.closest('[data-term-chip]');
    if (chip) {
        const prefix = chip.dataset.termChip;
        document.getElementById(`${prefix}Term`).value = chip.dataset.term;
        renderLoanTerms(prefix);
        if (prefix === 'loan') renderBorrowingLimit(); else updateRefinanceSummary();
        return;
    }
    const preset = event.target.closest('[data-loan-preset]');
    if (preset) {
        document.getElementById('loanAmount').value = preset.dataset.loanPreset;
        renderLoanTerms('loan');
        renderBorrowingLimit();
    }
}

function handleLoanSliderInput(event) {
    document.getElementById('loanAmount').value = event.target.value === '0' ? '' : event.target.value;
    renderLoanTerms('loan');
    renderBorrowingLimit();
}

async function processDebt() {
    const action = document.getElementById('debtAction').value;

    if (action === 'issue') {
        await issueDebt();
    } else if (action === 'refinance') {
        await refinanceDebt();
    }
}

async function issueDebt() {
    const loanAmount = parseFloat(document.getElementById('loanAmount').value);
    const issuer = document.getElementById('debtIssuer').value || 'player';
    const issuerType = issuer.startsWith('corporation:') ? 'corporation' : 'player';
    const corpId = issuerType === 'corporation' ? issuer.split(':')[1] : null;

    if (!loanAmount) {
        showSheetError('debtModal', 'Enter how much to borrow.');
        return;
    }

    await submitGameAction('issue_debt', {
        amount: loanAmount,
        termTurns: selectedLoanTerm('loanTerm'),
        autopay: document.getElementById('loanAutopay').value,
        issuerType,
        corpId,
    }, {
        errorText: "Couldn't take the loan. Nothing changed.",
        onSaved: () => closeModal('debtModal'),
    });
}

async function refinanceDebt() {
    const borrower = selectedRefinanceBorrower();
    const selectedItems = getSelectedRefinanceDebtItems();
    const refinanceAmount = parseFloat(document.getElementById('refinanceAmount').value);

    if (!borrower || !selectedItems.length) {
        showSheetError('debtModal', 'Pick at least one loan.');
        return;
    }

    if (!(refinanceAmount > 0)) {
        showSheetError('debtModal', 'Enter the new loan amount. To clear a loan, pay it off from Active.');
        return;
    }

    await submitGameAction('refinance_debt', {
        amount: refinanceAmount,
        termTurns: selectedLoanTerm('refinanceTerm'),
        debtIds: selectedItems.map(item => item.debt.id).filter(Boolean),
        autopay: document.getElementById('refinanceAutopay').value,
        corpId: borrower.corp ? borrower.corp.id : undefined,
    }, {
        errorText: "Couldn't refinance. Nothing changed.",
        onSaved: () => closeModal('debtModal'),
    });
}
