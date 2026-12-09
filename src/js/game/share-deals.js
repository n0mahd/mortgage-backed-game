// Plain-language summaries of trades that move LLC shares or put a property
// into an LLC ("property for shares").
//
// Classic browser script, no DOM access: everything works from the game state
// and trade terms (the propose_trade payload or a stored offer), so the Market
// form preview and the pending-offer cards read the same way. The server stays
// the authority on whether a trade is legal; these are display numbers only.
(function (global) {
    'use strict';

    function corpById(gameState, corpId) {
        return (gameState.corporations || []).find(corp => corp.id === corpId) || null;
    }

    function playerById(gameState, userId) {
        return (gameState.players || []).find(player => player.userId === userId) || null;
    }

    function sharesHeld(corp, userId) {
        const holder = (corp.shareholders || []).find(item => item.userId === userId);
        return Number(holder?.shares || 0);
    }

    function isInsolvent(corp) {
        return !!corp.insolvent || corp.status === 'insolvent';
    }

    function isMerged(corp) {
        return corp?.status === 'merged';
    }

    // Closed for good: insolvent, or merged into another company.
    function isClosed(corp) {
        return isInsolvent(corp) || isMerged(corp);
    }

    // Mirrors the engine's rule: the chairman or a majority holder runs an LLC.
    function runsCorporation(corp, userId) {
        if (!corp || !userId || isClosed(corp)) return false;
        return corp.chairmanId === userId || sharesHeld(corp, userId) > Number(corp.totalShares || 0) / 2;
    }

    function corporationsRunBy(gameState, userId) {
        return (gameState.corporations || []).filter(corp => runsCorporation(corp, userId));
    }

    function percent(shares, total) {
        const t = Number(total || 0);
        if (!t) return '0%';
        const value = (Number(shares || 0) / t) * 100;
        return `${Number.isInteger(value) ? value : value.toFixed(1).replace(/\.0$/, '')}%`;
    }

    // 12,000-share companies: "3,600" shares.
    function count(value) {
        return Number(value || 0).toLocaleString('en-US');
    }

    // A share is worth fractions of a cent, so prices read per 1,000 shares:
    // "$11.70/1k sh", never a four-decimal "$0.0117".
    function perShare(value) {
        const per1k = Number(value || 0) * 1000;
        const text = per1k >= 100 ? Math.round(per1k).toLocaleString('en-US') : per1k.toFixed(2);
        return `$${text}/1k sh`;
    }

    // What a 1% stake is worth: "$1.40", whole dollars once it's $100 or more.
    function stakePrice(corp, shareValue) {
        const value = Math.round(((Number(shareValue || 0) * Number(corp?.totalShares || 0)) / 100) * 100) / 100;
        const hasCents = value < 100 && Math.round(value * 100) % 100 !== 0;
        return `$${value.toLocaleString('en-US', { minimumFractionDigits: hasCents ? 2 : 0, maximumFractionDigits: hasCents ? 2 : 0 })}`;
    }

    function money(value) {
        const rounded = Math.round(Number(value || 0));
        return `$${Math.abs(rounded).toLocaleString('en-US')}`;
    }

    function signedMoney(value) {
        const rounded = Math.round(Number(value || 0));
        if (rounded === 0) return '$0';
        return `${rounded > 0 ? '+' : '−'}${money(rounded)}`;
    }

    // The viewer's net worth change as a preview row: "+$40", "−$25", or
    // "No change" (a bare "$0" reads like a balance).
    function netWorthRow(change) {
        const rounded = Math.round(Number(change || 0));
        return { label: 'Your net worth', value: rounded === 0 ? 'No change' : signedMoney(rounded), tone: rounded > 0 ? 'up' : (rounded < 0 ? 'down' : '') };
    }

    function list(items) {
        if (items.length <= 1) return items.join('');
        return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
    }

    function propertyValue(gameState, propertyId) {
        for (const player of gameState.players || []) {
            const owned = (player.properties || []).find(prop => prop.id === propertyId);
            if (owned) return Number(owned.value || 0);
        }
        const prop = (gameState.properties || []).find(item => item.id === propertyId);
        return Number(prop?.price || 0);
    }

    function propertyName(gameState, propertyId) {
        const prop = (gameState.properties || []).find(item => item.id === propertyId);
        return prop ? prop.name : propertyId;
    }

    function normalizeSide(terms, side, jailCardId) {
        const assetIds = terms[`${side}AssetIds`] || [];
        return {
            userId: terms[`${side}Id`],
            cash: Number(terms[`${side}Cash`] || 0),
            propertyIds: assetIds.filter(id => id !== jailCardId),
            jailCard: assetIds.includes(jailCardId),
            shares: (terms[`${side}Shares`] || []).filter(lot => Number(lot.shares || 0) > 0),
            intoCorpId: terms[`${side}PropertiesToCorpId`] || null,
        };
    }

    // terms: propose_trade payload or stored offer. viewerId: who is reading.
    // options.netAssetValue(corp) -> number; options.jailCardId.
    function summarize(gameState, terms, viewerId, options) {
        const navOf = options.netAssetValue;
        const sides = {
            player1: normalizeSide(terms, 'player1', options.jailCardId),
            player2: normalizeSide(terms, 'player2', options.jailCardId),
        };
        const other = { player1: 'player2', player2: 'player1' };
        const name = userId => (userId === viewerId ? 'You' : (playerById(gameState, userId)?.name || 'Someone'));
        const touchedCorpIds = new Set();
        Object.values(sides).forEach(side => {
            side.shares.forEach(lot => touchedCorpIds.add(lot.corpId));
            if (side.intoCorpId && side.propertyIds.length) touchedCorpIds.add(side.intoCorpId);
        });

        // Company value and shareholdings before and after the trade.
        const corps = new Map();
        touchedCorpIds.forEach(corpId => {
            const corp = corpById(gameState, corpId);
            if (!corp) return;
            const holdings = new Map((corp.shareholders || []).map(item => [item.userId, Number(item.shares || 0)]));
            corps.set(corpId, {
                corp,
                navBefore: navOf(corp),
                navAfter: navOf(corp),
                before: new Map(holdings),
                after: holdings,
            });
        });
        Object.entries(sides).forEach(([key, side]) => {
            const receiverId = sides[other[key]].userId;
            if (side.intoCorpId && corps.has(side.intoCorpId)) {
                const entry = corps.get(side.intoCorpId);
                side.propertyIds.forEach(id => { entry.navAfter += propertyValue(gameState, id); });
            }
            side.shares.forEach(lot => {
                const entry = corps.get(lot.corpId);
                if (!entry) return;
                const n = Number(lot.shares);
                entry.after.set(side.userId, (entry.after.get(side.userId) || 0) - n);
                entry.after.set(receiverId, (entry.after.get(receiverId) || 0) + n);
            });
        });

        // One sentence per side, e.g. "You put Boardwalk into MBS." or
        // "Sam gives you 3 of 12 MBS shares (25%)."
        const sentences = ['player1', 'player2'].map(key => {
            const side = sides[key];
            const receiver = sides[other[key]];
            const giver = name(side.userId);
            const you = giver === 'You';
            const to = name(receiver.userId);
            const parts = [];
            if (side.cash > 0) parts.push(money(side.cash));
            const corp = side.intoCorpId ? corpById(gameState, side.intoCorpId) : null;
            if (side.propertyIds.length && !corp) parts.push(list(side.propertyIds.map(id => propertyName(gameState, id))));
            side.shares.forEach(lot => {
                const shareCorp = corpById(gameState, lot.corpId);
                const total = Number(shareCorp?.totalShares || 0);
                const n = Number(lot.shares);
                parts.push(`${count(n)} of ${count(total)} ${shareCorp ? shareCorp.ticker : 'company'} share${n === 1 ? '' : 's'} (${percent(n, total)})`);
            });
            if (side.jailCard) parts.push('a Get Out of Jail Free card');
            const clauses = [];
            if (corp && side.propertyIds.length) {
                clauses.push(`${you ? 'put' : 'puts'} ${list(side.propertyIds.map(id => propertyName(gameState, id)))} into ${corp.ticker}`);
            }
            if (parts.length) clauses.push(`${you ? 'give' : 'gives'} ${to === 'You' ? 'you' : to} ${list(parts)}`);
            if (!clauses.length) return null;
            return `${giver} ${clauses.join(' and ')}.`;
        }).filter(Boolean);

        // What changes for the viewer, if they are part of the trade.
        const viewerKey = Object.keys(sides).find(key => sides[key].userId === viewerId) || null;
        const rows = [];
        const warnings = [];
        let netChange = null;
        if (viewerKey) {
            const mine = sides[viewerKey];
            const theirs = sides[other[viewerKey]];
            netChange = theirs.cash - mine.cash;
            mine.propertyIds.forEach(id => { netChange -= propertyValue(gameState, id); });
            if (!theirs.intoCorpId) theirs.propertyIds.forEach(id => { netChange += propertyValue(gameState, id); });
            corps.forEach(entry => {
                const total = Number(entry.corp.totalShares || 0);
                if (!total) return;
                const before = entry.before.get(viewerId) || 0;
                const after = entry.after.get(viewerId) || 0;
                const valueBefore = before * Math.max(0, entry.navBefore) / total;
                const valueAfter = after * Math.max(0, entry.navAfter) / total;
                netChange += valueAfter - valueBefore;
                if (entry.navAfter !== entry.navBefore) {
                    rows.push({ label: `${entry.corp.ticker} value`, value: `${money(entry.navBefore)} → ${money(entry.navAfter)}` });
                }
                if (before !== after) {
                    rows.push({
                        label: `Your ${entry.corp.ticker} shares`,
                        value: `${count(before)} → ${count(after)} (${percent(before, total)} → ${percent(after, total)}), worth ${money(valueAfter)}`,
                    });
                }
            });
            if (corps.size) rows.push(netWorthRow(netChange));
        }

        // Control: anyone who ends up with over half can replace the chairman.
        corps.forEach(entry => {
            const total = Number(entry.corp.totalShares || 0);
            entry.after.forEach((after, userId) => {
                const before = entry.before.get(userId) || 0;
                if (after > total / 2 && before <= total / 2 && userId !== entry.corp.chairmanId) {
                    const who = name(userId);
                    warnings.push(`${who} will own over half of ${entry.corp.ticker} and ${who === 'You' ? 'can' : 'could'} replace the chairman.`);
                }
            });
            const chairBefore = entry.before.get(entry.corp.chairmanId) || 0;
            const chairAfter = entry.after.get(entry.corp.chairmanId) || 0;
            if (entry.corp.chairmanId === viewerId && chairBefore > total / 2 && chairAfter <= total / 2) {
                warnings.push(`You'll no longer hold over half of ${entry.corp.ticker}. You stay chairman, but other holders can vote you out.`);
            }
        });

        // Even split for the classic deal: property into an LLC for its shares.
        // Even means the giver ends up where they started. The property also
        // raises the value of shares the giver already holds, so they need
        // fewer: given × (shares they don't hold yet) / value after. Shown as
        // soon as the property is ticked, before any share count is typed.
        let evenShares = null;
        ['player1', 'player2'].forEach(key => {
            const side = sides[key];
            const back = sides[other[key]];
            const otherLots = back.shares.filter(item => item.corpId !== side.intoCorpId);
            if (!side.intoCorpId || !side.propertyIds.length || side.cash || back.cash || back.propertyIds.length || otherLots.length || side.shares.length) return;
            const entry = corps.get(side.intoCorpId);
            if (!entry) return;
            const total = Number(entry.corp.totalShares || 0);
            if (!total || entry.navAfter <= 0) return;
            const given = side.propertyIds.reduce((sum, id) => sum + propertyValue(gameState, id), 0);
            const giverBefore = entry.before.get(side.userId) || 0;
            const shares = Math.round((given * (total - giverBefore)) / entry.navAfter);
            evenShares = { ticker: entry.corp.ticker, shares: Math.min(shares, total - giverBefore), total };
        });

        return { sentences, rows, warnings, netChange, evenShares };
    }

    // Mirrors the engine's contribution quote: whole new shares at the current
    // value per share, rounded to the nearest share, with no cap on the count
    // and for a sole owner too. options.cash adds cash paid in; options.price
    // overrides the book value (a property offer at a named price).
    function contributionQuote(gameState, corp, userId, propertyIds, options) {
        const cash = Math.max(0, Number(options.cash || 0));
        const value = propertyIds.reduce((sum, id) => sum + propertyValue(gameState, id), 0) + cash;
        const price = options.price == null ? value : Number(options.price);
        const totalShares = Number(corp.totalShares || 0);
        const otherShares = totalShares - sharesHeld(corp, userId);
        const netAssetValue = options.netAssetValue(corp);
        const quote = { value, price, newShares: 0, fairShares: 0, otherShares, noSharesReason: null };
        if (netAssetValue <= 0 || totalShares <= 0) {
            quote.noSharesReason = `${corp.ticker} is worth $0 or less, so new shares can't be priced.`;
        } else {
            quote.fairShares = Math.round((price * totalShares) / netAssetValue);
            quote.newShares = quote.fairShares;
            if ((propertyIds.length || cash) && quote.fairShares === 0) quote.noSharesReason = `That's worth less than half a ${corp.ticker} share (${perShare(netAssetValue / totalShares)}).`;
        }
        return quote;
    }

    // Preview for add_to_corporation, shaped like summarize() so the same
    // renderer shows it: { sentences, rows, warnings }.
    function summarizeContribution(gameState, corp, userId, propertyIds, issueShares, options) {
        const quote = contributionQuote(gameState, corp, userId, propertyIds, options);
        const newShares = issueShares ? quote.newShares : 0;
        const total = Number(corp.totalShares || 0);
        const mine = sharesHeld(corp, userId);
        const navBefore = Math.max(0, options.netAssetValue(corp));
        const navAfter = Math.max(0, options.netAssetValue(corp) + quote.value);
        const stakeBefore = total ? (mine * navBefore) / total : 0;
        const stakeAfter = total + newShares ? ((mine + newShares) * navAfter) / (total + newShares) : 0;
        const netChange = stakeAfter - stakeBefore - quote.value;
        const cash = Math.max(0, Number(options.cash || 0));
        const names = list(propertyIds.map(id => propertyName(gameState, id)).concat(cash ? [money(cash)] : []));
        const sentences = [newShares > 0
            ? `You put ${names} into ${corp.ticker} and get ${count(newShares)} new share${newShares === 1 ? '' : 's'}.`
            : `You put ${names} into ${corp.ticker}.`];
        const rows = [
            { label: `${corp.ticker} value`, value: `${money(navBefore)} → ${money(navAfter)}` },
            {
                label: `Your ${corp.ticker} shares`,
                value: `${count(mine)} of ${count(total)} → ${count(mine + newShares)} of ${count(total + newShares)} (${percent(mine + newShares, total + newShares)})`,
            },
            netWorthRow(netChange),
        ];
        const warnings = [];
        if (Math.round(netChange) < 0) {
            warnings.push(newShares > 0
                ? `The other ${corp.ticker} holders gain ${money(-netChange)}: shares are rounded to a whole number.`
                : `The other ${corp.ticker} holders gain ${money(-netChange)}, since their shares rise in value too.`);
        } else if (Math.round(netChange) > 0) {
            warnings.push(`Rounding to a whole share gives you ${money(netChange)} more than ${cash && !propertyIds.length ? 'you paid' : "the property's value"}, and the other ${corp.ticker} holders' stakes drop by as much.`);
        }
        return { sentences, rows, warnings, netChange, quote };
    }

    // Preview of a property offer to an LLC: offererId gives propertyIds for
    // `price`, paid in new shares (at the current value per share) or treasury
    // cash. Read by the offerer, the chairman, or anyone: viewerId decides
    // whose stake gets the "your stake" row.
    function summarizePropertyOffer(gameState, corp, offererId, propertyIds, price, payWith, viewerId, options) {
        const quote = contributionQuote(gameState, corp, offererId, propertyIds, { ...options, price });
        const total = Number(corp.totalShares || 0);
        const newShares = payWith === 'cash' ? 0 : quote.newShares;
        const navBefore = Math.max(0, options.netAssetValue(corp));
        const navAfter = Math.max(0, options.netAssetValue(corp) + quote.value - (payWith === 'cash' ? quote.price : 0));
        const totalAfter = total + newShares;
        const perShareBefore = total ? navBefore / total : 0;
        const perShareAfter = totalAfter ? navAfter / totalAfter : 0;
        const offerer = playerById(gameState, offererId);
        const who = userId => (userId === viewerId ? 'You' : (playerById(gameState, userId)?.name || 'Someone'));
        const names = list(propertyIds.map(id => propertyName(gameState, id)));
        const paid = payWith === 'cash'
            ? `${money(quote.price)} from ${corp.ticker}'s cash`
            : `${count(newShares)} new ${corp.ticker} share${newShares === 1 ? '' : 's'}`;
        const sentences = [`${who(offererId)} ${offererId === viewerId ? 'give' : 'gives'} ${corp.ticker} ${names} for ${paid}.`];
        const rows = [];
        if (Math.round(quote.price) !== Math.round(quote.value)) {
            rows.push({ label: 'Book value', value: `${money(quote.value)} (price ${quote.price > quote.value ? '+' : '−'}${money(Math.abs(quote.price - quote.value))})` });
        }
        if (newShares > 0 && perShare(perShareBefore) !== perShare(perShareAfter)) rows.push({ label: 'Value per share', value: `${perShare(perShareBefore)} → ${perShare(perShareAfter)}` });
        const holders = new Map((corp.shareholders || []).map(item => [item.userId, Number(item.shares || 0)]));
        if (!holders.has(offererId)) holders.set(offererId, 0);
        const warnings = [];
        // stakes: every holder (and the offerer) with shares before and after
        // and their net worth change, for renderers that lay the deal out themselves.
        const stakes = [];
        holders.forEach((before, userId) => {
            const after = before + (userId === offererId ? newShares : 0);
            const valueBefore = before * perShareBefore;
            const valueAfter = after * perShareAfter;
            const change = userId === offererId
                ? valueAfter - valueBefore + (payWith === 'cash' ? quote.price : 0) - quote.value
                : valueAfter - valueBefore;
            stakes.push({ userId, name: playerById(gameState, userId)?.name || 'Someone', before, after, change,
                percentBefore: percent(before, total), percentAfter: percent(after, totalAfter),
                majorityBefore: before > total / 2, majorityAfter: after > totalAfter / 2 });
            if (newShares > 0) {
                rows.push({ label: who(userId), value: `${percent(before, total)} → ${percent(after, totalAfter)}` });
            }
            if (userId === viewerId) {
                rows.push(netWorthRow(change));
            }
            if (after > totalAfter / 2 && before <= total / 2 && userId !== corp.chairmanId) {
                warnings.push(`${who(userId)} will own over half of ${corp.ticker} and ${userId === viewerId ? 'can' : 'could'} replace the chairman.`);
            }
        });
        if (Math.round(quote.price - quote.value) > 0) {
            warnings.push(`Paying ${money(quote.price - quote.value)} over fair value moves value from the other ${corp.ticker} holders to ${offerer?.name || 'the offerer'}.`);
        }
        if (payWith !== 'cash' && propertyIds.length && newShares === 0) warnings.push(quote.noSharesReason || 'This price buys no shares.');
        return { sentences, rows, warnings, quote, newShares, stakes, totalAfter };
    }

    // A company side of a trade paying with new shares it issues (terms
    // .player1NewShares / .player2NewShares). Mirrors tradeFairNewShares in
    // gameRulesInternal/trades.js: fair keeps the value per share level, so it
    // is (value in - value out) x total shares / value, rounded, less treasury
    // shares the company also gives, plus its own shares it gets back.
    // Returns null unless sideKey trades for a company and the other side is a
    // player; otherwise { corp, receiverId, newShares, fairShares, sentences,
    // rows, warnings } for renderShareDealSummary.
    function summarizeShareIssue(gameState, terms, sideKey, viewerId, options) {
        const otherKey = sideKey === 'player1' ? 'player2' : 'player1';
        const corp = corpById(gameState, terms[`${sideKey}CorpId`]);
        if (!corp || terms[`${otherKey}CorpId`]) return null;
        const giver = normalizeSide(terms, sideKey, options.jailCardId);
        const receiver = normalizeSide(terms, otherKey, options.jailCardId);
        const worth = ids => ids.reduce((sum, id) => sum + propertyValue(gameState, id), 0);
        const ownShares = lots => lots.filter(lot => lot.corpId === corp.id).reduce((sum, lot) => sum + Number(lot.shares || 0), 0);
        const valueIn = receiver.cash + worth(receiver.propertyIds) - giver.cash - worth(giver.propertyIds);
        const treasuryOut = ownShares(giver.shares);
        const sharesBack = ownShares(receiver.shares);
        const total = Number(corp.totalShares || 0);
        const nav = options.netAssetValue(corp);
        const fairShares = nav > 0 && total > 0
            ? Math.max(0, Math.round((valueIn * total) / nav) - treasuryOut + sharesBack)
            : null;
        const newShares = Math.max(0, Math.floor(Number(terms[`${sideKey}NewShares`] || 0)));
        const who = userId => (userId === viewerId ? 'You' : (playerById(gameState, userId)?.name || 'Someone'));
        const receiverName = who(receiver.userId);
        const totalAfter = total + newShares;
        const navAfter = Math.max(0, nav + valueIn);
        const perShareBefore = total ? Math.max(0, nav) / total : 0;
        const perShareAfter = totalAfter ? navAfter / totalAfter : 0;
        const receiverBefore = sharesHeld(corp, receiver.userId);
        const receiverAfter = receiverBefore + newShares + treasuryOut - sharesBack;
        const sentences = [];
        const rows = [];
        const warnings = [];
        if (newShares > 0) {
            sentences.push(`${corp.ticker} issues ${count(newShares)} new share${newShares === 1 ? '' : 's'} to ${receiverName === 'You' ? 'you' : receiverName}.`);
            rows.push({ label: `${corp.ticker} value`, value: `${money(nav)} → ${money(navAfter)}` });
            if (perShare(perShareBefore) !== perShare(perShareAfter)) rows.push({ label: 'Value per share', value: `${perShare(perShareBefore)} → ${perShare(perShareAfter)}` });
            rows.push({
                label: receiverName === 'You' ? `Your ${corp.ticker} shares` : `${receiverName}'s ${corp.ticker} shares`,
                value: `${count(receiverBefore)} of ${count(total)} → ${count(receiverAfter)} of ${count(totalAfter)} (${percent(receiverAfter, totalAfter)})`,
            });
            let change = null;
            if (viewerId === receiver.userId) {
                change = receiverAfter * perShareAfter - receiverBefore * perShareBefore - valueIn;
            } else if (sharesHeld(corp, viewerId) > 0) {
                const held = sharesHeld(corp, viewerId);
                change = held * (perShareAfter - perShareBefore);
            }
            if (change !== null) {
                rows.push(netWorthRow(change));
            }
            if (fairShares !== null && newShares !== fairShares) {
                const shift = Math.abs(newShares - fairShares) * perShareAfter;
                const others = `the other ${corp.ticker} holders`;
                warnings.push(newShares > fairShares
                    ? `That's ${count(newShares - fairShares)} more than fair: ${money(shift)} of value moves from ${others} to ${receiverName === 'You' ? 'you' : receiverName}.`
                    : `That's ${count(fairShares - newShares)} fewer than fair: ${receiverName === 'You' ? "you're" : `${receiverName} is`} underpaid by ${money(shift)}, which goes to ${others}.`);
            }
            if (receiverAfter > totalAfter / 2 && receiverBefore <= total / 2 && receiver.userId !== corp.chairmanId) {
                warnings.push(`${receiverName} will own over half of ${corp.ticker} and become${receiverName === 'You' ? '' : 's'} its chairman.`);
            }
            if (!(receiver.cash > 0) && !receiver.propertyIds.length) {
                warnings.push(`${corp.ticker} can issue new shares only for cash or property it receives.`);
            }
        }
        return {
            corp, receiverId: receiver.userId, newShares, fairShares, valueIn,
            fairReason: fairShares === null ? `${corp.ticker} is worth $0 or less, so new shares can't be priced.` : null,
            sentences, rows, warnings,
        };
    }

    global.ShareDeals = { signedMoney, list, propertyName, summarize, summarizeShareIssue, summarizeContribution, summarizePropertyOffer, contributionQuote, corporationsRunBy, runsCorporation, sharesHeld, isInsolvent, isMerged, isClosed, percent, count, perShare, stakePrice };
})(window);
