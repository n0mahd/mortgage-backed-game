// Buying the square you landed on (for yourself or an LLC you run), or sending
// it to auction, and bidding.
// Part of the game page; reads game.js's state. Buttons run via action-dispatcher.js.

// The dock's Buy $X: buys outright, or asks who's buying when you run a company.
async function buyLandedProperty() {
    const gameState = currentGame.game_state;
    if (ShareDeals.corporationsRunBy(gameState, currentUser.id).length > 0) {
        await openBuyPropertyModal();
        return;
    }
    await submitGameAction('buy_property', {}, { errorText: "Couldn't buy it. Nothing changed." });
}

// Open Buy Property Modal
async function openBuyPropertyModal() {
    const gameState = currentGame.game_state;
    const position = currentPlayerData.position || 0;
    const square = BOARD_SQUARES[position];
    document.getElementById('buyPropertyHint').textContent = '';

    const buyChoicesEl = document.getElementById('buyForChoices');
    const confirmBtn = document.getElementById('confirm-purchase-btn');
    const auctionBtn = document.getElementById('start-auction-btn');

    if (!square || square.propertyId === null) {
        selectedPropertyId = null;
        document.getElementById('availableProperties').innerHTML =
            '<p class="turn-warning danger">Land on a property square to buy it.</p>';
        buyChoicesEl.hidden = true;
        buyChoicesEl.innerHTML = '';
        if (confirmBtn) confirmBtn.disabled = true;
        if (auctionBtn) auctionBtn.disabled = true;
        openModal('buyPropertyModal');
        return;
    }

    const property = gameState.properties.find(p => p.id === square.propertyId);

    if (!property || property.ownerId) {
        selectedPropertyId = null;
        document.getElementById('availableProperties').innerHTML =
            '<p class="turn-warning danger">Someone already owns this property.</p>';
        buyChoicesEl.hidden = true;
        buyChoicesEl.innerHTML = '';
        if (confirmBtn) confirmBtn.disabled = true;
        if (auctionBtn) auctionBtn.disabled = true;
        openModal('buyPropertyModal');
        return;
    }

    if (auctionBtn) auctionBtn.disabled = false;

    // The title deed: colour band, name and price, the rent ladder, then the set,
    // what it adds to borrowing and the cash it leaves.
    const propertiesHtml = renderSquareCardShell({
        name: property.name,
        kind: `${formatMoney(property.price)}`,
        color: getPropertyColorValue(property.color),
        body: `<div class="square-card-body">${renderRentLadder(gameState, property, currentUser.id)}${renderDeedFacts(gameState, property, currentPlayerData)}</div>`,
    }).replace('<section class="square-card', `<section data-property-id="${escapeHtml(property.id)}" class="square-card buy-deed`);

    selectedPropertyId = property.id;
    document.getElementById('availableProperties').innerHTML = propertiesHtml;
    // With companies to buy for, "Who's buying?" shows each buyer's cash after.
    document.getElementById('buyPropertyHint').textContent = '';
    renderBuyForChoices(property);
    openModal('buyPropertyModal');
}

// "Who's buying?": you, or a company you run, paying from its treasury.
function renderBuyForChoices(property) {
    const container = document.getElementById('buyForChoices');
    const confirmBtn = document.getElementById('confirm-purchase-btn');
    const gameState = currentGame.game_state;
    const corps = ShareDeals.corporationsRunBy(gameState, currentUser.id);
    const myCash = Number(currentPlayerData?.cash || 0);
    const myShort = myCash < property.price;
    container.hidden = corps.length === 0;
    if (!corps.length) {
        container.innerHTML = '';
        if (confirmBtn) confirmBtn.disabled = myShort;
        return;
    }
    const completes = corp => {
        const group = gameState.properties.filter(p => p.color === property.color);
        return group.length > 1 && group.every(p => p.id === property.id || p.ownerId === corp.id);
    };
    const choices = [
        {
            value: '',
            title: 'You',
            detail: myShort
                ? `Has ${formatMoney(myCash)}, not enough.`
                : `Your cash ${formatMoney(myCash)} → ${formatMoney(myCash - property.price)}`,
            disabled: myShort,
        },
        ...corps.map(corp => {
            const cash = Number(corp.cash || 0);
            const short = cash < property.price;
            return {
                value: corp.id,
                title: corp.ticker,
                detail: short
                    ? `Has ${formatMoney(cash)}, not enough.`
                    : `Cash ${formatMoney(cash)} → ${formatMoney(cash - property.price)}${completes(corp) ? ` · completes the ${property.color.toLowerCase()} set` : ''}`,
                disabled: short,
            };
        }),
    ];
    const firstAffordable = choices.find(choice => !choice.disabled);
    if (confirmBtn) confirmBtn.disabled = !firstAffordable;
    container.innerHTML = `
        <p class="trade-destination-title">Who's buying?</p>
        ${choices.map(choice => `
            <label class="trade-destination-option">
                <input type="radio" name="buyFor" value="${escapeHtml(choice.value)}"${firstAffordable && choice.value === firstAffordable.value ? ' checked' : ''}${choice.disabled ? ' disabled' : ''}>
                <span><strong>${escapeHtml(choice.title)}</strong><small>${escapeHtml(choice.detail)}</small></span>
            </label>
        `).join('')}
    `;
}

let selectedPropertyId = null;

async function confirmPurchase() {
    // Re-validate: property must be at player's current position and unowned
    const position = currentPlayerData.position || 0;
    const square = BOARD_SQUARES[position];
    if (!selectedPropertyId || !square || square.propertyId !== selectedPropertyId) {
        showSheetError('buyPropertyModal', 'You can only buy the property you landed on.');
        return;
    }
    const gameState = currentGame.game_state;
    const property = gameState.properties.find(p => p.id === selectedPropertyId);
    if (!property || property.ownerId) {
        showSheetError('buyPropertyModal', 'Someone already owns it.');
        return;
    }

    const corpId = document.querySelector('#buyForChoices input[name="buyFor"]:checked')?.value || '';
    await submitGameAction('buy_property', corpId ? { corpId } : {}, {
        errorText: "Couldn't buy it. Nothing changed.",
        onSaved: closeBuyPropertyModal,
    });
}

async function startAuctionFromPurchase() {
    await submitGameAction('start_auction', {}, {
        errorText: "Couldn't start the auction. Nothing changed.",
        onSaved: closeBuyPropertyModal,
    });
}

function closeBuyPropertyModal() {
    closeModal('buyPropertyModal');
    selectedPropertyId = null;
}

async function placeAuctionBid() {
    const input = document.getElementById('auctionBidAmount');
    const amount = Number(input?.value);
    // Bids are whole dollars, like every price on the board.
    if (!Number.isInteger(amount) || amount <= 0) {
        showToast('Bid a whole number of dollars, above $0.', 'error');
        input?.focus();
        return;
    }

    await submitGameAction('place_bid', { amount }, { errorText: "Couldn't place the bid. Nothing changed." });
}

async function passAuction() {
    await submitGameAction('pass_auction', {}, { errorText: "Couldn't pass. Nothing changed." });
}

async function hostCancelAuction() {
    const ok = await confirmDialog({
        title: 'Cancel this auction?',
        message: 'No property or cash moves.',
        confirmLabel: 'Cancel auction',
        cancelLabel: 'Keep it',
        danger: true,
    });
    if (!ok) return;
    await submitGameAction('host_cancel_auction', {}, { errorText: "Couldn't cancel the auction. Nothing changed." });
}
