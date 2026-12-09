// Building houses and hotels on complete colour sets (the house sheet), for
// yourself or for an LLC you run.
// Part of the game page; reads game.js's state. Buttons run via action-dispatcher.js.

// Pending house selections { propertyId: deltaCount }
let pendingHouseSelections = {};
let houseModalRender = null;

// Who can build: you on your complete groups, or a company you run on the
// groups it owns whole, paid from its treasury.
function houseBuilders(gameState) {
    const builders = [];
    if (getCompleteGroupProperties(currentUser.id, gameState).length) {
        builders.push({ id: '', ownerId: currentUser.id, label: 'You' });
    }
    ShareDeals.corporationsRunBy(gameState, currentUser.id).forEach(corp => {
        if (getCompleteGroupProperties(corp.id, gameState).length) {
            builders.push({ id: corp.id, ownerId: corp.id, label: corp.ticker });
        }
    });
    return builders;
}

let houseBuildForCorpId = '';

function openHouseModal(corpId = null) {
    if (!currentGame || !currentUser) return;
    const gameState = currentGame.game_state;
    const builders = houseBuilders(gameState);
    if (!builders.length) {
        showToast('Own a complete color set before buying houses or hotels.');
        return;
    }
    const preferred = builders.find(b => b.id === (corpId || '')) || builders[0];
    houseBuildForCorpId = preferred.id;
    const select = document.getElementById('houseBuildFor');
    select.innerHTML = builders.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.label)}</option>`).join('');
    select.value = houseBuildForCorpId;
    document.getElementById('houseBuildForGroup').hidden = builders.length < 2;
    select.onchange = () => {
        houseBuildForCorpId = select.value;
        resetHouseSelections();
        if (houseModalRender) houseModalRender();
    };

    function builderProps() {
        const liveState = currentGame?.game_state;
        if (!liveState) return [];
        const liveBuilders = houseBuilders(liveState);
        const builder = liveBuilders.find(b => b.id === houseBuildForCorpId) || liveBuilders[0];
        return builder ? getCompleteGroupProperties(builder.ownerId, liveState) : [];
    }

    function resetHouseSelections() {
        pendingHouseSelections = {};
        builderProps().forEach(p => { pendingHouseSelections[p.id] = 0; });
    }
    resetHouseSelections();

    function renderHouseModal() {
        const liveState = currentGame?.game_state;
        if (!liveState) return;
        const liveBuilders = houseBuilders(liveState);
        if (!liveBuilders.length) {
            closeModal('houseModal');
            return;
        }
        if (!liveBuilders.some(b => b.id === houseBuildForCorpId)) {
            houseBuildForCorpId = liveBuilders[0].id;
            resetHouseSelections();
        }
        const selectEl = document.getElementById('houseBuildFor');
        const optionsHtml = liveBuilders.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.label)}</option>`).join('');
        if (selectEl.innerHTML !== optionsHtml) selectEl.innerHTML = optionsHtml;
        selectEl.value = houseBuildForCorpId;
        document.getElementById('houseBuildForGroup').hidden = liveBuilders.length < 2;

        const corp = houseBuildForCorpId ? liveState.corporations.find(c => c.id === houseBuildForCorpId) : null;
        const myPlayer = liveState.players.find(p => p.userId === currentUser.id);
        const cash = corp ? Number(corp.cash || 0) : (myPlayer ? myPlayer.cash : 0);
        const myProps = builderProps();
        const propIds = new Set(myProps.map(p => p.id));
        Object.keys(pendingHouseSelections).forEach(id => {
            if (!propIds.has(id)) delete pendingHouseSelections[id];
        });
        myProps.forEach(prop => {
            const currentHouses = prop.houses || 0;
            const delta = pendingHouseSelections[prop.id] || 0;
            pendingHouseSelections[prop.id] = Math.max(0, Math.min(5 - currentHouses, delta));
        });
        let totalCost = 0;
        Object.entries(pendingHouseSelections).forEach(([id, delta]) => {
            const prop = liveState.properties.find(p => p.id === id);
            if (prop) totalCost += delta * (HOUSE_COSTS[prop.color] || 0);
        });
        const rowsHtml = myProps.map(prop => {
            const delta = pendingHouseSelections[prop.id] || 0;
            const currentHouses = prop.houses || 0;
            const newHouses = currentHouses + delta;
            const costPer = HOUSE_COSTS[prop.color] || 0;
            const isAtHotel = newHouses >= 5;
            return `
                <div class="house-property-row">
                    <div>
                        <span class="house-swatch" style="background:${escapeHtml(PROP_COLORS[prop.color])}"></span>
                        <strong>${escapeHtml(prop.name)}</strong>
                        <small>${formatMoney(costPer)} each</small>
                    </div>
                    <div class="house-count-control">
                        <button type="button" data-game-action="adjust-house" data-property-id="${escapeHtml(prop.id)}" data-delta="-1" aria-label="Remove house on ${escapeHtml(prop.name)}" ${delta <= 0 ? 'disabled' : ''}>−</button>
                        ${renderDevelopmentIcons({ ...prop, houses: newHouses })}
                        <button type="button" data-game-action="adjust-house" data-property-id="${escapeHtml(prop.id)}" data-delta="1" aria-label="Add house on ${escapeHtml(prop.name)}" ${isAtHotel ? 'disabled' : ''}>+</button>
                    </div>
                </div>`;
        }).join('');

        document.getElementById('houseModalProperties').innerHTML = rowsHtml;
        // The button carries the cost and what is left; the line below says only
        // whose cash pays, or by how much it falls short.
        const left = cash - totalCost;
        const button = document.getElementById('confirm-house-purchase-btn');
        button.textContent = totalCost > 0 ? `Build for ${formatMoney(totalCost)} · ${formatMoney(left)} left` : 'Build';
        button.disabled = totalCost <= 0 || left < 0;
        const payer = corp ? corp.ticker : 'you';
        document.getElementById('houseModalTotal').textContent = left < 0
            ? `${corp ? `${corp.ticker} has` : 'You have'} ${formatMoney(cash)}, ${formatMoney(-left)} short.`
            : (corp ? `Paid from ${payer}.` : '');
    }

    houseModalRender = renderHouseModal;

    renderHouseModal();
    openModal('houseModal');
}

function refreshHouseModalIfOpen() {
    if (!document.getElementById('houseModal')?.classList.contains('active')) return;
    if (houseModalRender) houseModalRender();
}

function houseModalAdjust(propertyId, delta) {
    const gameState = currentGame?.game_state;
    if (!gameState) return;
    const prop = gameState.properties.find(p => p.id === propertyId);
    if (!prop) return;
    const current = pendingHouseSelections[propertyId] || 0;
    const newHouses = (prop.houses || 0) + current + delta;
    if (newHouses < (prop.houses || 0) || newHouses > 5) return;
    pendingHouseSelections[propertyId] = current + delta;
    if (houseModalRender) houseModalRender();
}

async function confirmHousePurchase() {
    if (!currentGame || !currentUser) return;

    const selections = Object.fromEntries(Object.entries(pendingHouseSelections).filter(([, delta]) => delta > 0));
    if (Object.keys(selections).length === 0) {
        showToast('Pick at least one house or hotel to build.');
        return;
    }
    await submitGameAction('buy_houses', houseBuildForCorpId ? { selections, corpId: houseBuildForCorpId } : { selections }, {
        errorText: "Couldn't build. Nothing changed.",
        onSaved: () => {
            pendingHouseSelections = {};
            houseModalRender = null;
            closeModal('houseModal');
        },
    });
}
